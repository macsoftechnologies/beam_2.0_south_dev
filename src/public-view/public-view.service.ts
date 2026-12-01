import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { join } from 'path';
import * as fs from 'fs';

import { IncidentsService } from '../incidents/services/incidents.service';
import { IncidentPdfService } from '../incidents/services/incident-pdf.service';
import { ObservationsService } from '../observations/services/observations.service';
import { ObservationPdfService } from '../observations/services/observation-pdf.service';
import { SafetyInspectionsService } from '../safety-inspections/services/safety-inspections.service';
import { SafetyInspectionPdfService } from '../safety-inspections/services/safety-inspection-pdf.service';
import { SpotChecksService } from '../spot-checks/services/spot-checks.service';
import { SpotCheckPdfService } from '../spot-checks/services/spot-check-pdf.service';
import { Building } from '../building/entities/building.entity';
import { Floor } from '../floor/entities/floor.entity';
import { Subcontractor } from '../subcontractor/entities/subcontractor.entity';
import { Room } from '../room/entities/room.entity';
import { SHAREABLE_MODULES, ShareableModule } from './dto/create-share-link.dto';
import { buildReadOnlyUrl, resolveBackendSite, resolveFrontendBaseUrl } from '../common/utils/readonly-url.util';

export interface ShareTokenPayload {
  type: 'readonly_share';
  scope: 'readonly';
  site: string;
  module: ShareableModule;
  recordId: string;
}

@Injectable()
export class PublicViewService {
  constructor(
    private readonly configService: ConfigService,
    private readonly jwtService: JwtService,
    private readonly incidentsService: IncidentsService,
    private readonly incidentPdfService: IncidentPdfService,
    private readonly observationsService: ObservationsService,
    private readonly observationPdfService: ObservationPdfService,
    private readonly safetyInspectionsService: SafetyInspectionsService,
    private readonly safetyInspectionPdfService: SafetyInspectionPdfService,
    private readonly spotChecksService: SpotChecksService,
    private readonly spotCheckPdfService: SpotCheckPdfService,
    @InjectRepository(Building)
    private readonly buildingRepo: Repository<Building>,
    @InjectRepository(Floor)
    private readonly floorRepo: Repository<Floor>,
    @InjectRepository(Subcontractor)
    private readonly subcontractorRepo: Repository<Subcontractor>,
    @InjectRepository(Room)
    private readonly roomRepo: Repository<Room>,
  ) {}

  assertValidModule(mod: string): ShareableModule {
    if (!SHAREABLE_MODULES.includes(mod as ShareableModule)) {
      throw new BadRequestException(`Unsupported module "${mod}"`);
    }
    return mod as ShareableModule;
  }

  resolveSite(): string {
    return resolveBackendSite();
  }

  private resolveFrontendBaseUrl(frontendBaseUrl?: string): string {
    return resolveFrontendBaseUrl(frontendBaseUrl);
  }

  private async resolveCanonicalRecord(
    module: ShareableModule,
    idOrRef: string | number,
  ): Promise<{ id: number; data: any }> {
    const raw = String(idOrRef ?? '').trim();
    if (!raw) {
      throw new BadRequestException('Record ID is required');
    }

    if (module === 'incident-management') {
      let details: any = null;
      const numericId = Number(raw);
      if (!Number.isNaN(numericId) && Number.isInteger(numericId) && numericId > 0) {
        try {
          details = await this.incidentsService.getIncidentDetails(numericId);
        } catch {
          details = null;
        }
      }
      if (!details) {
        const byCase = await this.incidentsService.findByCaseNumber(raw);
        if (byCase) {
          details = await this.incidentsService.getIncidentDetails(byCase.id);
        }
      }
      if (!details?.incident) {
        throw new NotFoundException(`Incident "${raw}" not found`);
      }
      return { id: Number(details.incident.id), data: details };
    }

    if (module === 'safety-observations') {
      const details = await this.observationsService.findOne(raw);
      if (!details?.observation) {
        throw new NotFoundException(`Safety Observation "${raw}" not found`);
      }
      return { id: Number(details.observation.id), data: details };
    }

    if (module === 'safety-inspection') {
      const inspection = await this.safetyInspectionsService.findOne(raw);
      if (!inspection) {
        throw new NotFoundException(`Safety Inspection "${raw}" not found`);
      }
      return { id: Number(inspection.id), data: inspection };
    }

    const numericId = parseInt(raw, 10);
    if (Number.isNaN(numericId) || numericId <= 0) {
      throw new NotFoundException(`Spot Check "${raw}" not found`);
    }
    const spotCheck = await this.spotChecksService.findOne(numericId);
    if (!spotCheck) {
      throw new NotFoundException(`Spot Check "${raw}" not found`);
    }
    return { id: Number(spotCheck.id), data: spotCheck };
  }

  async generateShareLink(
    moduleInput: string,
    recordId: string | number,
    frontendBaseUrl?: string,
  ) {
    const module = this.assertValidModule(moduleInput);
    const { id: canonicalId } = await this.resolveCanonicalRecord(module, recordId);
    const site = this.resolveSite();

    const payload: ShareTokenPayload = {
      type: 'readonly_share',
      scope: 'readonly',
      site,
      module,
      recordId: String(canonicalId),
    };

    // Permanent signed token (kept for optional backward compatibility) and clean direct readonly URL
    const token = this.jwtService.sign(payload);
    const base = this.resolveFrontendBaseUrl(frontendBaseUrl);
    const url = `${base}/readonly/${module}/${canonicalId}`;

    return {
      statusCode: 200,
      module,
      recordId: canonicalId,
      site,
      token,
      url,
      readOnlyUrl: url,
    };
  }

  async verifyShareToken(
    rawToken: string | undefined,
    moduleInput: string,
    idOrRef: string | number,
  ): Promise<{ module: ShareableModule; canonicalId: number; data: any; payload: ShareTokenPayload | null }> {
    const module = this.assertValidModule(moduleInput);
    const token = String(rawToken || '').trim();
    const { id: canonicalId, data } = await this.resolveCanonicalRecord(module, idOrRef);

    // If no token is supplied (direct /readonly/:module/:id access), allow read-only view directly
    if (!token) {
      return { module, canonicalId, data, payload: null };
    }

    let payload: ShareTokenPayload;
    try {
      payload = this.jwtService.verify<ShareTokenPayload>(token);
    } catch {
      throw new UnauthorizedException('Invalid or tampered read-only share link');
    }

    if (
      !payload ||
      payload.type !== 'readonly_share' ||
      payload.scope !== 'readonly' ||
      payload.module !== module
    ) {
      throw new ForbiddenException('Share token is not valid for this module');
    }

    const currentSite = this.resolveSite();
    if (payload.site && payload.site !== currentSite) {
      throw new ForbiddenException('Share token is not valid for this site');
    }

    if (String(payload.recordId) !== String(canonicalId)) {
      throw new ForbiddenException('Share token does not match the requested record');
    }

    return { module, canonicalId, data, payload };
  }

  async getPublicRecord(moduleInput: string, idOrRef: string | number, rawToken?: string) {
    const { module, canonicalId, data } = await this.verifyShareToken(rawToken, moduleInput, idOrRef);

    if (module === 'incident-management') {
      const [buildings, floors, contractors, rooms] = await Promise.all([
        this.buildingRepo.find(),
        this.floorRepo.find(),
        this.subcontractorRepo.find(),
        this.roomRepo.find(),
      ]);

      return {
        statusCode: 200,
        module,
        recordId: canonicalId,
        readOnly: true,
        readOnlyUrl: buildReadOnlyUrl(module, canonicalId),
        data,
        actionItems: Array.isArray(data?.actionItems) ? data.actionItems : [],
        lookups: {
          buildings,
          floors,
          contractors,
          rooms,
        },
      };
    }

    if (module === 'safety-observations') {
      const [contractors, buildings] = await Promise.all([
        this.subcontractorRepo.find(),
        this.buildingRepo.find(),
      ]);
      return {
        statusCode: 200,
        module,
        recordId: canonicalId,
        readOnly: true,
        readOnlyUrl: buildReadOnlyUrl(module, canonicalId),
        data,
        lookups: {
          contractors,
          buildings,
        },
      };
    }

    if (module === 'safety-inspection') {
      const allIssues = (data?.items || []).flatMap((item: any) => {
        if (Array.isArray(item.issues)) return item.issues;
        if (typeof item.issues === 'string') {
          try {
            return JSON.parse(item.issues) || [];
          } catch {
            return [];
          }
        }
        return [];
      });

      const uniqueKeys: string[] = Array.from(
        new Set<string>(
          allIssues
            .map((iss: any) => String(iss.observationId || iss.id || '').trim())
            .filter(Boolean),
        ),
      );

      const linkedObservations: Record<string, any> = {};
      await Promise.all(
        uniqueKeys.map(async (key) => {
          try {
            const obsData = await this.observationsService.findOne(key);
            if (obsData?.observation) {
              linkedObservations[key] = obsData.observation;
            }
          } catch {
            // ignore missing linked observation
          }
        }),
      );

      const buildings = await this.buildingRepo.find();
      return {
        statusCode: 200,
        module,
        recordId: canonicalId,
        readOnly: true,
        readOnlyUrl: buildReadOnlyUrl(module, canonicalId),
        data,
        linkedObservations,
        lookups: {
          buildings,
        },
      };
    }

    const buildings = await this.buildingRepo.find();
    return {
      statusCode: 200,
      module,
      recordId: canonicalId,
      readOnly: true,
      readOnlyUrl: buildReadOnlyUrl(module, canonicalId),
      data,
      lookups: {
        buildings,
      },
    };
  }

  async generatePublicPdf(
    moduleInput: string,
    idOrRef: string | number,
    rawToken: string | undefined,
    query: {
      form?: string;
      stage?: string;
      includeWitnesses?: string;
      includeAttachments?: string;
    } = {},
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const { module, canonicalId, data } = await this.verifyShareToken(rawToken, moduleInput, idOrRef);

    if (module === 'incident-management') {
      const requestedForm = query.form || query.stage || 'all';
      const includeWitnesses = query.includeWitnesses === 'true' || query.includeWitnesses === '1';
      const includeAttachments =
        query.includeAttachments === undefined
          ? true
          : query.includeAttachments === 'true' || query.includeAttachments === '1';

      const buffer = await this.incidentPdfService.generate3In1Pdf(data, requestedForm, {
        includeWitnesses,
        includeAttachments,
      });
      const caseName = data.incident?.caseNumber || data.incident?.id || canonicalId;
      const formSuffix =
        requestedForm === 'headsUp' || requestedForm === '1'
          ? '_Form1_HeadsUp'
          : requestedForm === 'initialReport' || requestedForm === '2'
            ? '_Form2_InitialReport'
            : requestedForm === 'investigation' || requestedForm === '3'
              ? '_Form3_Investigation'
              : '_All_Forms_Report';

      return { buffer, fileName: `${caseName}${formSuffix}.pdf` };
    }

    if (module === 'safety-observations') {
      const obs = data.observation;
      const history = data.history || [];
      const buffer = await this.observationPdfService.generateObservationPdf(obs, history);
      const ref = obs.observationNumber || `SO-${obs.id}`;
      return { buffer, fileName: `${ref}_Safety_Observation.pdf` };
    }

    if (module === 'safety-inspection') {
      const buffer = await this.safetyInspectionPdfService.generateInspectionPdf(data);
      const ref = data.inspectionNumber || `SI-${data.id}`;
      return { buffer, fileName: `${ref}_Safety_Inspection.pdf` };
    }

    const includeAttachments =
      query.includeAttachments === undefined
        ? true
        : query.includeAttachments === 'true' || query.includeAttachments === '1';
    const buffer = await this.spotCheckPdfService.generateSpotCheckPdf(data, includeAttachments);
    const ref = data.spotCheckRef || `SC-${data.id}`;
    return { buffer, fileName: `${ref}_HSE_Spot_Check.pdf` };
  }

  findSafetyInspectionPhotoOnDisk(filename: string): string | null {
    if (!filename) return null;
    const cleanFilename = filename.split('/').pop()?.split('\\').pop() || filename;
    const bareFilename = cleanFilename.replace(/\.[^/.]+$/, '');
    const extensions = ['', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'];

    const possibleDirs = [
      join(process.cwd(), 'uploads', 'safety-inspections'),
      join(process.cwd(), 'uploads', 'observations'),
      join(process.cwd(), 'uploads', 'incidents'),
      join(process.cwd(), 'uploads'),
      join(__dirname, '..', '..', 'uploads', 'safety-inspections'),
      join(__dirname, '..', '..', 'uploads', 'observations'),
      join(__dirname, '..', '..', 'uploads'),
      '/www/wwwroot/api.beam.safesiteworks.com/beam_2.0_south_backend/uploads/safety-inspections',
      '/www/wwwroot/api.beam.safesiteworks.com/beam_2.0_north_backend/uploads/safety-inspections',
      '/www/wwwroot/api.beam.safesiteworks.com/development/m3south/observations',
      '/www/wwwroot/api.beam.safesiteworks.com/uploads/safety-inspections',
    ];

    for (const dir of possibleDirs) {
      if (!fs.existsSync(dir)) continue;

      const exact = join(dir, cleanFilename);
      if (fs.existsSync(exact)) return exact;

      for (const ext of extensions) {
        const candidate = join(dir, ext ? `${bareFilename}${ext}` : bareFilename);
        if (fs.existsSync(candidate)) return candidate;
      }
    }

    return null;
  }
}
