import { Injectable, NotFoundException, ForbiddenException, Logger, BadRequestException, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Like, In, Between, Brackets } from 'typeorm';
import { SafetyInspection, SafetyInspectionStatus } from '../entities/safety-inspection.entity';
import { SafetyInspectionItem, SafetyCheckItemStatus } from '../entities/safety-inspection-item.entity';
import { SafetyInspectionActionLog, InspectionActionType } from '../entities/safety-inspection-action-log.entity';
import { Observation } from '../../observations/entities/observation.entity';
import { CreateSafetyInspectionDto } from '../dtos/create-safety-inspection.dto';
import { UpdateSafetyInspectionDto } from '../dtos/update-safety-inspection.dto';
import { saveBase64LocationMap } from '../../incidents/utils/location-map-storage.util';
import { applyDraftVisibilityScope, assertDraftOwnershipAccess } from '../../common/utils/request-user.util';

const STANDARD_CATEGORIES = [
  '1. Access / Exit',
  '2. Barriers / Signage / Shielding',
  '3. Housekeeping / Waste',
  '4. Noise / Dust / Fumes / Health Hazards',
  '5. Storage & Handling',
  '6. Electrical Hazards',
  '7. Working at Heights',
  '8. Lifting / Rigging',
  '9. Hot Works',
  '10. Mobile Elevating Work Equipment',
  '11. Lighting',
  '12. Documentation & Procedures',
  '13. Scaffold / Alloy Towers',
  '14. Slip / Trip Hazards',
  '15. PPE',
  '16. Tools & Machinery',
  '17. Environmental Hazards',
  '18. Emergency Equipment',
  '19. Excavation / Trenches',
  '20. Other',
];

@Injectable()
export class SafetyInspectionsService implements OnModuleInit {
  private readonly logger = new Logger(SafetyInspectionsService.name);

  constructor(
    @InjectRepository(SafetyInspection)
    private readonly inspectionRepo: Repository<SafetyInspection>,
    @InjectRepository(SafetyInspectionItem)
    private readonly itemRepo: Repository<SafetyInspectionItem>,
    @InjectRepository(SafetyInspectionActionLog)
    private readonly actionLogRepo: Repository<SafetyInspectionActionLog>,
    @InjectRepository(Observation)
    private readonly obsRepo: Repository<Observation>,
  ) { }

  /**
   * Auto-creates missing safety inspections tables in MySQL upon NestJS application startup
   */
  async onModuleInit() {
    try {
      await this.inspectionRepo.query(`
        CREATE TABLE IF NOT EXISTS \`safety_inspections\` (
          \`id\` INT AUTO_INCREMENT PRIMARY KEY,
          \`inspection_number\` VARCHAR(100) NOT NULL UNIQUE,
          \`project_name\` VARCHAR(255) NULL,
          \`project_id\` INT NULL,
          \`project_no\` VARCHAR(100) NULL,
          \`building_id\` INT NULL,
          \`building_name\` VARCHAR(255) NULL,
          \`floor_level\` VARCHAR(150) NULL,
          \`specific_location\` TEXT NULL,
          \`selected_rooms\` JSON NULL,
          \`selected_zones\` JSON NULL,
          \`inspection_date\` DATE NULL,
          \`performed_by\` JSON NULL,
          \`participants\` JSON NULL,
          \`status\` ENUM('DRAFT', 'IN_PROGRESS', 'CLOSED', 'COMPLETED', 'FAILED') NOT NULL DEFAULT 'IN_PROGRESS',
          \`is_completed\` TINYINT(1) NOT NULL DEFAULT 0,
          \`score\` INT NULL DEFAULT 100,
          \`summary_counts\` JSON NULL,
          \`created_by_user_id\` INT NULL,
          \`created_by_user_name\` VARCHAR(255) NULL,
          \`created_by_role\` VARCHAR(100) NULL,
          \`modified_by_user_name\` VARCHAR(255) NULL,
          \`created_time\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          \`updated_time\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
      `);

      // Ensure status column enum includes CLOSED
      await this.inspectionRepo.query(`
        ALTER TABLE \`safety_inspections\` 
        MODIFY COLUMN \`status\` ENUM('DRAFT', 'IN_PROGRESS', 'CLOSED', 'COMPLETED', 'FAILED') NOT NULL DEFAULT 'IN_PROGRESS';
      `);

      try {
        await this.inspectionRepo.query(`ALTER TABLE \`safety_inspections\` ADD COLUMN \`location_map_image\` TEXT NULL;`);
      } catch { }
      try {
        await this.inspectionRepo.query(`ALTER TABLE \`safety_inspections\` ADD COLUMN \`client_offline_id\` VARCHAR(100) NULL UNIQUE;`);
      } catch { }
      try {
        await this.inspectionRepo.query(`ALTER TABLE \`safety_inspections\` ADD COLUMN \`synced_from_offline\` TINYINT(1) NOT NULL DEFAULT 0;`);
      } catch { }
      try {
        await this.inspectionRepo.query(`ALTER TABLE \`safety_inspections\` ADD COLUMN \`synced_at\` DATETIME NULL;`);
      } catch { }
      try {
        await this.inspectionRepo.query(`ALTER TABLE \`safety_inspections\` ADD COLUMN \`published_at\` DATETIME NULL;`);
      } catch { }

      await this.itemRepo.query(`
        CREATE TABLE IF NOT EXISTS \`safety_inspection_items\` (
          \`id\` INT AUTO_INCREMENT PRIMARY KEY,
          \`inspection_id\` INT NOT NULL,
          \`item_index\` INT NOT NULL,
          \`category_name\` VARCHAR(255) NOT NULL,
          \`status\` ENUM('na', 'green', 'yellow', 'red') NOT NULL DEFAULT 'na',
          \`comment\` TEXT NULL,
          \`comment_author\` VARCHAR(255) NULL,
          \`comment_date\` DATETIME NULL,
          \`photos\` JSON NULL,
          \`issues\` JSON NULL,
          \`created_time\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          \`updated_time\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          CONSTRAINT \`fk_si_item_inspection\` FOREIGN KEY (\`inspection_id\`) REFERENCES \`safety_inspections\` (\`id\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
      `);

      await this.inspectionRepo.query(`
        CREATE TABLE IF NOT EXISTS \`safety_inspection_action_logs\` (
          \`id\` INT AUTO_INCREMENT PRIMARY KEY,
          \`inspection_id\` INT NOT NULL,
          \`action_type\` VARCHAR(50) NOT NULL,
          \`performed_by_user_id\` INT NULL,
          \`performed_by_user_name\` VARCHAR(255) NOT NULL,
          \`performed_by_user_role\` VARCHAR(100) NULL,
          \`remarks\` TEXT NULL,
          \`timestamp\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT \`fk_si_action_log_inspection\` FOREIGN KEY (\`inspection_id\`) REFERENCES \`safety_inspections\` (\`id\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
      `);

      this.logger.log('✅ Safety Inspections tables auto-initialization check completed successfully.');
      await this.syncAllPendingInspections();
    } catch (err: any) {
      this.logger.warn(`⚠️ Safety Inspections tables auto-initialization note: ${err?.message || err}`);
    }
  }

  /**
   * Checks attached observations for inspections that are not marked closed.
   * If all linked observations are CLOSED, auto-updates the inspection status to CLOSED in DB and in memory.
   */
  async syncInspectionStatusWithObservations(inspections: SafetyInspection[]): Promise<void> {
    if (!inspections || inspections.length === 0) return;

    const parseIssues = (raw: any): any[] => {
      if (Array.isArray(raw)) return raw;
      if (typeof raw === 'string') {
        try {
          const parsed = JSON.parse(raw);
          return Array.isArray(parsed) ? parsed : [raw];
        } catch {
          return [];
        }
      }
      return [];
    };

    const pendingToCheck: Array<{
      insp: SafetyInspection;
      obsIds: number[];
      obsNumbers: string[];
    }> = [];
    const allObsIds = new Set<number>();
    const allObsNumbers = new Set<string>();
    const toAutoCloseNoObs: SafetyInspection[] = [];

    for (const insp of inspections) {
      if (
        insp.status === SafetyInspectionStatus.DRAFT ||
        insp.status === SafetyInspectionStatus.CLOSED ||
        (insp.status as any) === 'COMPLETED' ||
        insp.isCompleted
      ) {
        continue;
      }

      const allIssues: any[] = [];
      for (const item of (insp.items || [])) {
        allIssues.push(...parseIssues(item.issues));
      }

      if (allIssues.length === 0) {
        toAutoCloseNoObs.push(insp);
        continue;
      }

      const obsIds: number[] = [];
      const obsNumbers: string[] = [];
      for (const iss of allIssues) {
        if (!iss) continue;
        const oId = iss.observationId || (typeof iss.id === 'number' ? iss.id : (!isNaN(Number(iss.id)) ? Number(iss.id) : null));
        if (oId) {
          obsIds.push(Number(oId));
          allObsIds.add(Number(oId));
        }
        const oNum = iss.observationNumber || (typeof iss.id === 'string' && iss.id.startsWith('SO-') ? iss.id : null);
        if (oNum) {
          const trimmed = String(oNum).trim();
          obsNumbers.push(trimmed);
          allObsNumbers.add(trimmed);
        }
      }

      if (obsIds.length > 0 || obsNumbers.length > 0) {
        pendingToCheck.push({ insp, obsIds, obsNumbers });
      }
    }

    const markClosed = async (insp: SafetyInspection, remarks: string, actorName: string, actorRole: string) => {
      insp.status = SafetyInspectionStatus.CLOSED;
      insp.isCompleted = true;
      await this.inspectionRepo.update(insp.id, {
        status: SafetyInspectionStatus.CLOSED,
        isCompleted: true,
      });

      const lastLog = await this.actionLogRepo.findOne({
        where: { inspectionId: insp.id },
        order: { id: 'DESC' },
      });
      if (!lastLog || lastLog.actionType !== InspectionActionType.CLOSED) {
        const closeLog = this.actionLogRepo.create({
          inspectionId: insp.id,
          actionType: InspectionActionType.CLOSED,
          performedByUserId: insp.createdByUserId || undefined,
          performedByUserName: actorName,
          performedByUserRole: actorRole,
          remarks,
        });
        await this.actionLogRepo.save(closeLog);
      }
    };

    for (const insp of toAutoCloseNoObs) {
      await markClosed(
        insp,
        'Inspection automatically closed (no attached observations)',
        insp.createdByUserName || 'Safety Inspector',
        insp.createdByRole || 'DEPARTMENT',
      );
      this.logger.log(`Auto-synced Safety Inspection ${insp.inspectionNumber || insp.id} to CLOSED (no attached observations)`);
    }

    if (pendingToCheck.length === 0) return;

    try {
      const whereConditions: any[] = [];
      if (allObsIds.size > 0) whereConditions.push({ id: In(Array.from(allObsIds)) });
      if (allObsNumbers.size > 0) whereConditions.push({ observationNumber: In(Array.from(allObsNumbers)) });
      if (whereConditions.length === 0) return;

      const foundObs = await this.obsRepo.find({
        where: whereConditions,
        select: { id: true, observationNumber: true, status: true },
      });

      const obsById = new Map<number, string>();
      const obsByNum = new Map<string, string>();
      for (const o of foundObs) {
        const st = String(o.status || '').toUpperCase();
        if (o.id) obsById.set(Number(o.id), st);
        if (o.observationNumber) obsByNum.set(String(o.observationNumber).trim(), st);
      }

      for (const entry of pendingToCheck) {
        const matchedStatuses: string[] = [];
        for (const oid of entry.obsIds) {
          if (obsById.has(oid)) matchedStatuses.push(obsById.get(oid)!);
        }
        for (const onum of entry.obsNumbers) {
          if (obsByNum.has(onum)) matchedStatuses.push(obsByNum.get(onum)!);
        }
        if (matchedStatuses.length > 0 && matchedStatuses.every((st) => st === 'CLOSED')) {
          await markClosed(
            entry.insp,
            'Inspection automatically closed (all attached observations resolved & closed)',
            'System Auto-sync',
            'SYSTEM',
          );
          this.logger.log(`Auto-synced Safety Inspection ${entry.insp.inspectionNumber || entry.insp.id} to CLOSED (all observations closed)`);
        }
      }
    } catch (err: any) {
      this.logger.warn(`Failed to batch-sync observation statuses for inspections: ${err?.message || err}`);
    }
  }

  async syncAllPendingInspections(): Promise<void> {
    try {
      const openInspections = await this.inspectionRepo.find({
        where: [
          { status: SafetyInspectionStatus.IN_PROGRESS },
          { status: SafetyInspectionStatus.DRAFT },
        ],
        select: {
          id: true,
          inspectionNumber: true,
          status: true,
          isCompleted: true,
          createdByUserId: true,
          createdByUserName: true,
          createdByRole: true,
        },
        loadEagerRelations: false,
      });

      if (openInspections.length > 0) {
        const ids = openInspections.map((i) => i.id);
        const lightItems = await this.itemRepo.find({
          where: { inspectionId: In(ids) },
          select: { id: true, inspectionId: true, itemIndex: true, issues: true },
        });
        const itemsByInsp = new Map<number, SafetyInspectionItem[]>();
        for (const itm of lightItems) {
          if (!itemsByInsp.has(itm.inspectionId)) itemsByInsp.set(itm.inspectionId, []);
          itemsByInsp.get(itm.inspectionId)!.push(itm);
        }
        openInspections.forEach((insp) => {
          insp.items = itemsByInsp.get(insp.id) || [];
        });
        await this.syncInspectionStatusWithObservations(openInspections);
      }
    } catch (err: any) {
      this.logger.warn(`syncAllPendingInspections note: ${err?.message || err}`);
    }
  }

  /**
   * Called when an observation is closed in ObservationsService.
   * Finds any open safety inspections that have this observation attached.
   * If all attached observations for that inspection are now closed,
   * marks the inspection as CLOSED and stores a CLOSED audit log.
   */
  async onObservationClosed(
    obsId: number,
    obsNumber?: string,
    user?: { id?: number; name?: string; role?: string; remarks?: string },
  ): Promise<void> {
    try {
      const openInspections = await this.inspectionRepo.find({
        where: [
          { status: SafetyInspectionStatus.IN_PROGRESS },
          { status: SafetyInspectionStatus.DRAFT },
        ],
        relations: { items: true },
      });

      if (!openInspections || openInspections.length === 0) return;

      for (const insp of openInspections) {
        let isLinked = false;
        const allIssues: any[] = [];

        for (const item of (insp.items || [])) {
          let rawIssues: any[] = [];
          if (Array.isArray(item.issues)) {
            rawIssues = item.issues;
          } else if (typeof item.issues === 'string') {
            try {
              const parsed = JSON.parse(item.issues);
              rawIssues = Array.isArray(parsed) ? parsed : [item.issues];
            } catch {
              rawIssues = [];
            }
          }

          for (const iss of rawIssues) {
            if (!iss) continue;
            allIssues.push(iss);
            const issId = iss.observationId || (typeof iss.id === 'number' ? iss.id : (!isNaN(Number(iss.id)) ? Number(iss.id) : null));
            const issNum = iss.observationNumber || (typeof iss.id === 'string' && iss.id.startsWith('SO-') ? iss.id : null);
            if ((issId && Number(issId) === Number(obsId)) || (obsNumber && issNum && String(issNum).trim() === String(obsNumber).trim())) {
              isLinked = true;
            }
          }
        }

        if (!isLinked) continue;

        const obsIds: number[] = [];
        const obsNumbers: string[] = [];
        for (const iss of allIssues) {
          const oId = iss.observationId || (typeof iss.id === 'number' ? iss.id : (!isNaN(Number(iss.id)) ? Number(iss.id) : null));
          if (oId) obsIds.push(Number(oId));
          const oNum = iss.observationNumber || (typeof iss.id === 'string' && iss.id.startsWith('SO-') ? iss.id : null);
          if (oNum) obsNumbers.push(String(oNum).trim());
        }

        if (obsIds.length === 0 && obsNumbers.length === 0) {
          continue;
        }

        const whereConds: any[] = [];
        if (obsIds.length > 0) whereConds.push({ id: In(obsIds) });
        if (obsNumbers.length > 0) whereConds.push({ observationNumber: In(obsNumbers) });

        const foundObs = await this.obsRepo.find({
          where: whereConds,
          select: { id: true, observationNumber: true, status: true },
        });

        // The observation `obsId` was just closed in this operation
        const allClosed = foundObs.length > 0 && foundObs.every((o) => {
          if (Number(o.id) === Number(obsId) || (obsNumber && o.observationNumber === obsNumber)) {
            return true;
          }
          return String(o.status).toUpperCase() === 'CLOSED';
        });

        if (allClosed) {
          insp.status = SafetyInspectionStatus.CLOSED;
          insp.isCompleted = true;
          await this.inspectionRepo.update(insp.id, {
            status: SafetyInspectionStatus.CLOSED,
            isCompleted: true,
          });

          const lastLog = await this.actionLogRepo.findOne({
            where: { inspectionId: insp.id },
            order: { id: 'DESC' },
          });

          if (!lastLog || lastLog.actionType !== InspectionActionType.CLOSED) {
            const closeLog = this.actionLogRepo.create({
              inspectionId: insp.id,
              actionType: InspectionActionType.CLOSED,
              performedByUserId: user?.id || undefined,
              performedByUserName: user?.name || 'Department / HSE',
              performedByUserRole: user?.role || 'DEPARTMENT',
              remarks: user?.remarks
                ? `Inspection closed (Observation ${obsNumber || ('#' + obsId)} closed: ${user.remarks})`
                : `Inspection closed automatically (all attached observations resolved and closed)`,
            });
            await this.actionLogRepo.save(closeLog);
          }

          this.logger.log(`Safety Inspection ${insp.inspectionNumber || insp.id} marked as CLOSED after closing observation ${obsNumber || obsId}`);
        }
      }
    } catch (err: any) {
      this.logger.warn(`Failed in onObservationClosed for obs ${obsId}: ${err?.message || err}`);
    }
  }

  /**
   * Generate next sequential inspection number (e.g. SI-2026-0001 or SI-2026-0001-BUILDING)
   */
  async generateInspectionNumber(buildingName?: string): Promise<string> {
    const year = new Date().getFullYear();
    const prefix = `SI-${year}-`;
    const lastInsp = await this.inspectionRepo.find({
      where: { inspectionNumber: Like(`${prefix}%`) },
      order: { id: 'DESC' },
      take: 1,
    });
    let nextSeq = 1;
    if (lastInsp.length > 0) {
      const match = lastInsp[0].inspectionNumber?.match(/^SI-\d{4}-(\d+)/);
      if (match) {
        const lastSeq = parseInt(match[1], 10);
        if (!isNaN(lastSeq)) {
          nextSeq = lastSeq + 1;
        }
      } else {
        const count = await this.inspectionRepo.count();
        nextSeq = count + 1;
      }
    } else {
      const count = await this.inspectionRepo.count();
      nextSeq = count + 1;
    }
    const cleanBuilding = buildingName ? buildingName.trim().replace(/^-+/, '') : '';
    const suffix = cleanBuilding ? `-${cleanBuilding}` : '';
    return `${prefix}${String(nextSeq).padStart(4, '0')}${suffix}`;
  }

  /**
   * Helper to safely parse JSON or array
   */
  private parseJsonField<T>(value: any, fallback: T): T {
    if (value === undefined || value === null) return fallback;
    if (typeof value === 'string') {
      try {
        return JSON.parse(value);
      } catch {
        return fallback;
      }
    }
    return value as T;
  }

  /**
   * Create a new Safety Inspection record with all 21 checklist items
   */
  async create(dto: CreateSafetyInspectionDto, user?: any): Promise<SafetyInspection> {
    const roleStr = String(user?.role || dto.createdByRole || '').toUpperCase();
    if (roleStr.includes('CONTRACTOR') || roleStr.includes('SUBCONTRACTOR')) {
      throw new ForbiddenException('Contractors are not permitted to access Safety Inspection');
    }

    if (dto.clientOfflineId) {
      const existingByOffline = await this.inspectionRepo.findOne({
        where: { clientOfflineId: dto.clientOfflineId.trim() },
        relations: { items: true },
      });
      if (existingByOffline) {
        return existingByOffline;
      }
    }

    const isDraft = Boolean(dto.isOfflineSync || dto.saveAsDraft || String(dto.status || '').toUpperCase() === 'DRAFT');

    let resolvedBuildingName = dto.buildingName?.trim() || '';
    if (!resolvedBuildingName && dto.buildingId) {
      try {
        const bRows = await this.inspectionRepo.query('SELECT building_name FROM buildings WHERE build_id = ?', [dto.buildingId]);
        if (bRows && bRows[0]?.building_name) {
          resolvedBuildingName = bRows[0].building_name.trim();
        }
      } catch (err) {
        this.logger.warn(`Could not resolve building name for buildingId ${dto.buildingId}: ${err.message}`);
      }
    }

    const inspectionNumber = await this.generateInspectionNumber(resolvedBuildingName);

    const selectedRooms = this.parseJsonField<string[]>(dto.selectedRooms, []);
    const selectedZones = this.parseJsonField<any>(dto.selectedZones, null);
    const performedBy = this.parseJsonField<any[]>(dto.performedBy, []);
    const rawParticipants = dto.participants !== undefined ? dto.participants : dto.participantsInvolved;
    const participants = this.parseJsonField<any[]>(rawParticipants, []);
    const rawChecklist = this.parseJsonField<any[]>(dto.checklistItems, []);

    // Calculate item counts & score
    let greenCount = 0;
    let yellowCount = 0;
    let redCount = 0;
    let naCount = 0;

    const checklistMap = new Map<number, any>();
    if (Array.isArray(rawChecklist)) {
      rawChecklist.forEach((item, index) => {
        const idx = item.itemIndex !== undefined ? Number(item.itemIndex) : index + 1;
        checklistMap.set(idx, item);
      });
    }

    const itemsToInsert: Partial<SafetyInspectionItem>[] = [];

    for (let i = 1; i <= STANDARD_CATEGORIES.length; i++) {
      const categoryName = STANDARD_CATEGORIES[i - 1] || `Item ${i}`;
      const itemData = checklistMap.get(i) || {};
      const statusStr = (itemData.status || 'na').toLowerCase();
      let status = SafetyCheckItemStatus.NA;
      if (statusStr === 'green') {
        status = SafetyCheckItemStatus.GREEN;
        greenCount++;
      } else if (statusStr === 'yellow') {
        status = SafetyCheckItemStatus.YELLOW;
        yellowCount++;
      } else if (statusStr === 'red') {
        status = SafetyCheckItemStatus.RED;
        redCount++;
      } else {
        naCount++;
      }

      itemsToInsert.push({
        itemIndex: i,
        categoryName: itemData.categoryName || categoryName,
        status,
        comment: itemData.comment || null,
        commentAuthor: itemData.commentAuthor || (user?.name || dto.createdByUserName || 'Inspector'),
        commentDate: itemData.comment ? new Date() : undefined,
        photos: itemData.photos ? (Array.isArray(itemData.photos) ? itemData.photos : [itemData.photos]) : null,
        issues: itemData.issues ? (Array.isArray(itemData.issues) ? itemData.issues : [itemData.issues]) : null,
      });
    }

    const assessedCount = greenCount + yellowCount + redCount;
    let score = 100;
    if (assessedCount > 0) {
      const calculated = Math.max(0, Math.round(((greenCount * 1.0 + yellowCount * 0.5) / assessedCount) * 100));
      score = calculated;
    }

    await this.resolveOfflineObservationRefs(itemsToInsert);

    let totalAttachedSOs = 0;
    for (const item of itemsToInsert) {
      let rawIssues: any[] = [];
      if (Array.isArray(item.issues)) {
        rawIssues = item.issues;
      } else if (typeof item.issues === 'string') {
        try {
          const parsed = JSON.parse(item.issues);
          rawIssues = Array.isArray(parsed) ? parsed : [];
        } catch {
          rawIssues = [];
        }
      }
      const validSOs = rawIssues.filter((iss: any) => iss && (iss.observationId || iss.observationNumber || iss.id));
      totalAttachedSOs += validSOs.length;
    }

    // Rule: if no SO attached to inspection -> CLOSED; if SO attached -> IN_PROGRESS
    const isClosed = totalAttachedSOs === 0;

    const inspection = this.inspectionRepo.create({
      inspectionNumber,
      projectName: dto.projectName || 'M3SOUTH',
      projectId: dto.projectId || 1,
      projectNo: dto.projectNo || '063205-010',
      buildingId: dto.buildingId,
      buildingName: dto.buildingName,
      floorLevel: dto.floorLevel,
      specificLocation: dto.specificLocation,
      selectedRooms,
      selectedZones,
      locationMapImage: dto.locationMapImage ? saveBase64LocationMap(dto.locationMapImage, `si_map_${inspectionNumber}`) : undefined,
      inspectionDate: dto.inspectionDate || new Date().toISOString().split('T')[0],
      performedBy,
      participants,
      status: isDraft
        ? SafetyInspectionStatus.DRAFT
        : (isClosed ? SafetyInspectionStatus.CLOSED : SafetyInspectionStatus.IN_PROGRESS),
      isCompleted: isDraft ? false : isClosed,
      score: dto.score !== undefined ? Number(dto.score) : score,
      summaryCounts: { green: greenCount, yellow: yellowCount, red: redCount, na: naCount },
      clientOfflineId: dto.clientOfflineId?.trim() || undefined,
      syncedFromOffline: Boolean(dto.isOfflineSync),
      syncedAt: dto.isOfflineSync ? new Date() : undefined,
      publishedAt: isDraft ? undefined : new Date(),
      createdByUserId: user?.id ?? dto.createdByUserId,
      createdByUserName: user?.name || dto.createdByUserName || 'Safety Inspector',
      createdByRole: user?.role || dto.createdByRole || 'DEPARTMENT',
      modifiedByUserName: user?.name || dto.createdByUserName || 'Safety Inspector',
    });

    const savedInspection = await this.inspectionRepo.save(inspection);

    // Save checklist items with foreign key
    const itemEntities = itemsToInsert.map((item) =>
      this.itemRepo.create({
        ...item,
        inspectionId: savedInspection.id,
      }),
    );
    savedInspection.items = await this.itemRepo.save(itemEntities);

    if (isDraft) {
      try {
        const actorName = user?.name || dto.createdByUserName || 'Safety Inspector';
        const draftLog = this.actionLogRepo.create({
          inspectionId: savedInspection.id,
          actionType: dto.isOfflineSync ? InspectionActionType.OFFLINE_DRAFT_SYNCED : InspectionActionType.DRAFT_SAVED,
          performedByUserId: user?.id ?? dto.createdByUserId,
          performedByUserName: actorName,
          performedByUserRole: user?.role || dto.createdByRole || 'DEPARTMENT',
          remarks: dto.isOfflineSync
            ? `Added by ${actorName} when network was unavailable (offline LocalDB) and synced to database in DRAFT status.`
            : `Saved by ${actorName} in DRAFT status.`,
        });
        await this.actionLogRepo.save(draftLog);
      } catch (logErr: any) {
        this.logger.warn(`Failed to log draft sync for inspection ${savedInspection.id}: ${logErr?.message}`);
      }
    }

    if (!isDraft) {
      try {
        const actionLog = this.actionLogRepo.create({
          inspectionId: savedInspection.id,
          actionType: InspectionActionType.CREATED,
          performedByUserId: user?.id ?? dto.createdByUserId,
          performedByUserName: user?.name || dto.createdByUserName || 'Safety Inspector',
          performedByUserRole: user?.role || dto.createdByRole || 'DEPARTMENT',
          remarks: dto.remarks || 'Safety inspection record created',
        });
        await this.actionLogRepo.save(actionLog);

        if (isClosed) {
          const closedLog = this.actionLogRepo.create({
            inspectionId: savedInspection.id,
            actionType: InspectionActionType.CLOSED,
            performedByUserId: user?.id ?? dto.createdByUserId,
            performedByUserName: user?.name || dto.createdByUserName || 'Safety Inspector',
            performedByUserRole: user?.role || dto.createdByRole || 'DEPARTMENT',
            remarks: 'Inspection closed upon creation (no observations required)',
          });
          await this.actionLogRepo.save(closedLog);
        }
      } catch (logErr: any) {
        this.logger.warn(`Failed to log creation for inspection ${savedInspection.id}: ${logErr?.message}`);
      }
    }

    this.logger.log(`Created Safety Inspection ${savedInspection.inspectionNumber} (ID: ${savedInspection.id}, status: ${savedInspection.status})`);
    return savedInspection;
  }

  /**
   * Publish a DRAFT Safety Inspection to its normal active status (CLOSED if no SOs attached, else IN_PROGRESS)
   */
  async publishDraft(id: number, requestUserId?: number): Promise<SafetyInspection> {
    const inspection = await this.findOne(id);
    assertDraftOwnershipAccess(inspection.status, inspection.createdByUserId, requestUserId, 'publish');

    if (inspection.status !== SafetyInspectionStatus.DRAFT) {
      throw new BadRequestException(`Safety Inspection ${inspection.inspectionNumber} is already published (${inspection.status}).`);
    }

    let totalAttachedSOs = 0;
    for (const item of inspection.items || []) {
      const rawIssues = this.parseJsonField<any[]>(item.issues, []);
      if (Array.isArray(rawIssues)) {
        totalAttachedSOs += rawIssues.filter((iss: any) => iss && (iss.observationId || iss.observationNumber || iss.id)).length;
      }
    }
    const isClosed = totalAttachedSOs === 0;
    inspection.status = isClosed ? SafetyInspectionStatus.CLOSED : SafetyInspectionStatus.IN_PROGRESS;
    inspection.isCompleted = isClosed;
    inspection.publishedAt = new Date();

    const saved = await this.inspectionRepo.save(inspection);

    try {
      await this.actionLogRepo.save(
        this.actionLogRepo.create({
          inspectionId: saved.id,
          actionType: InspectionActionType.DRAFT_PUBLISHED,
          performedByUserId: saved.createdByUserId,
          performedByUserName: saved.createdByUserName || 'Safety Inspector',
          performedByUserRole: saved.createdByRole || 'DEPARTMENT',
          remarks: `Published from DRAFT status to ${saved.status} by ${saved.createdByUserName || 'Safety Inspector'}.`,
        }),
      );
      await this.actionLogRepo.save(
        this.actionLogRepo.create({
          inspectionId: saved.id,
          actionType: InspectionActionType.CREATED,
          performedByUserId: saved.createdByUserId,
          performedByUserName: saved.createdByUserName || 'Safety Inspector',
          performedByUserRole: saved.createdByRole || 'DEPARTMENT',
          remarks: 'Safety inspection published from draft',
        }),
      );
      if (isClosed) {
        await this.actionLogRepo.save(
          this.actionLogRepo.create({
            inspectionId: saved.id,
            actionType: InspectionActionType.CLOSED,
            performedByUserId: saved.createdByUserId,
            performedByUserName: saved.createdByUserName || 'Safety Inspector',
            performedByUserRole: saved.createdByRole || 'DEPARTMENT',
            remarks: 'Inspection closed upon publishing (no observations required)',
          }),
        );
      }
    } catch (logErr: any) {
      this.logger.warn(`Failed to log publish for inspection ${saved.id}: ${logErr?.message}`);
    }

    return await this.findOne(saved.id);
  }

  /**
   * List safety inspections with search, filtering, and full pagination
   */
  async findAll(query: {
    page?: number;
    limit?: number;
    status?: string;
    search?: string;
    building?: string;
    floor?: string;
    room?: string;
    contractor?: string;
    dateFrom?: string;
    dateTo?: string;
    userId?: number;
  }) {
    const page = Math.max(1, query.page || 1);
    const limit = Math.max(1, Math.min(100, query.limit || 10));
    const skip = (page - 1) * limit;

    const qb = this.inspectionRepo.createQueryBuilder('si')
      .select([
        'si.id',
        'si.inspectionNumber',
        'si.projectName',
        'si.projectId',
        'si.projectNo',
        'si.buildingId',
        'si.buildingName',
        'si.floorLevel',
        'si.specificLocation',
        'si.selectedRooms',
        'si.inspectionDate',
        'si.performedBy',
        'si.participants',
        'si.status',
        'si.isCompleted',
        'si.score',
        'si.summaryCounts',
        'si.createdByUserId',
        'si.createdByUserName',
        'si.createdByRole',
        'si.modifiedByUserName',
        'si.createdTime',
        'si.updatedTime',
      ])
      .orderBy('si.createdTime', 'DESC');

    applyDraftVisibilityScope(qb, 'si', 'status', 'createdByUserId', query.userId);

    if (query.status && query.status.trim() !== '') {
      const sList = query.status.split(',').map((s: string) => s.trim().toUpperCase()).filter(Boolean);
      if (sList.length === 1) {
        qb.andWhere('si.status = :status', { status: sList[0] });
      } else if (sList.length > 1) {
        qb.andWhere('si.status IN (:...statuses)', { statuses: sList });
      }
    }

    if (query.building && query.building.trim() !== '') {
      const bList = query.building.split(',').map((b: string) => b.trim()).filter(Boolean);
      if (bList.length === 1) {
        const bTerm = `%${bList[0]}%`;
        const bId = isNaN(Number(bList[0])) ? -1 : Number(bList[0]);
        qb.andWhere('(si.buildingName LIKE :bTerm OR si.buildingId = :bId)', {
          bTerm,
          bId,
        });
      } else if (bList.length > 1) {
        qb.andWhere(
          new Brackets((subQb) => {
            bList.forEach((b: string, i: number) => {
              const bTerm = `%${b}%`;
              const bId = isNaN(Number(b)) ? -1 : Number(b);
              if (i === 0) subQb.where(`(si.buildingName LIKE :bTerm_${i} OR si.buildingId = :bId_${i})`, { [`bTerm_${i}`]: bTerm, [`bId_${i}`]: bId });
              else subQb.orWhere(`(si.buildingName LIKE :bTerm_${i} OR si.buildingId = :bId_${i})`, { [`bTerm_${i}`]: bTerm, [`bId_${i}`]: bId });
            });
          }),
        );
      }
    }

    if (query.floor && query.floor.trim() !== '') {
      const fList = query.floor.split(',').map((f: string) => f.trim()).filter(Boolean);
      if (fList.length === 1) {
        qb.andWhere('si.floorLevel LIKE :floor', {
          floor: `%${fList[0]}%`,
        });
      } else if (fList.length > 1) {
        qb.andWhere(
          new Brackets((subQb) => {
            fList.forEach((f: string, i: number) => {
              if (i === 0) subQb.where(`si.floorLevel LIKE :f_${i}`, { [`f_${i}`]: `%${f}%` });
              else subQb.orWhere(`si.floorLevel LIKE :f_${i}`, { [`f_${i}`]: `%${f}%` });
            });
          }),
        );
      }
    }

    if (query.room && query.room.trim() !== '') {
      const rList = query.room.split(',').map((r: string) => r.trim()).filter(Boolean);
      if (rList.length === 1) {
        const roomTerm = `%${rList[0]}%`;
        qb.andWhere('(CAST(si.selectedRooms AS CHAR) LIKE :roomTerm OR si.specificLocation LIKE :roomTerm)', {
          roomTerm,
        });
      } else if (rList.length > 1) {
        qb.andWhere(
          new Brackets((subQb) => {
            rList.forEach((r: string, i: number) => {
              const roomTerm = `%${r}%`;
              if (i === 0) subQb.where(`(CAST(si.selectedRooms AS CHAR) LIKE :rTerm_${i} OR si.specificLocation LIKE :rTerm_${i})`, { [`rTerm_${i}`]: roomTerm });
              else subQb.orWhere(`(CAST(si.selectedRooms AS CHAR) LIKE :rTerm_${i} OR si.specificLocation LIKE :rTerm_${i})`, { [`rTerm_${i}`]: roomTerm });
            });
          }),
        );
      }
    }

    if (query.search && query.search.trim() !== '') {
      const term = `%${query.search.trim()}%`;
      qb.andWhere(
        '(si.inspectionNumber LIKE :term OR si.buildingName LIKE :term OR si.floorLevel LIKE :term OR si.specificLocation LIKE :term OR si.projectName LIKE :term OR si.createdByUserName LIKE :term)',
        { term },
      );
    }

    if (query.contractor && query.contractor.trim() !== '') {
      const contractorTerm = `%${query.contractor.trim()}%`;
      qb.andWhere('(si.participants LIKE :cTerm OR si.performedBy LIKE :cTerm)', { cTerm: contractorTerm });
    }

    if (query.dateFrom) {
      qb.andWhere('si.inspectionDate >= :dateFrom', { dateFrom: query.dateFrom });
    }

    if (query.dateTo) {
      qb.andWhere('si.inspectionDate <= :dateTo', { dateTo: query.dateTo });
    }

    if (query.status) {
      await this.syncAllPendingInspections();
    }

    const [inspections, total] = await qb.skip(skip).take(limit).getManyAndCount();

    // Load only lightweight item metadata/issues for the paginated page (exclude base64/photo blobs)
    if (inspections.length > 0) {
      const inspIds = inspections.map((i) => i.id);
      const lightItems = await this.itemRepo.find({
        where: { inspectionId: In(inspIds) },
        select: { id: true, inspectionId: true, itemIndex: true, categoryName: true, status: true, issues: true },
        order: { itemIndex: 'ASC' },
      });
      const itemsMap = new Map<number, SafetyInspectionItem[]>();
      for (const itm of lightItems) {
        if (!itemsMap.has(itm.inspectionId)) itemsMap.set(itm.inspectionId, []);
        itemsMap.get(itm.inspectionId)!.push(itm);
      }
      inspections.forEach((insp) => {
        insp.items = (itemsMap.get(insp.id) || []).sort((a, b) => a.itemIndex - b.itemIndex);
      });
    }

    // Auto-sync inspection statuses based on linked observation statuses (batched)
    await this.syncInspectionStatusWithObservations(inspections);

    const totalPages = Math.ceil(total / limit);

    return {
      inspections,
      total,
      page,
      limit,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,
    };
  }

  /**
   * Get single inspection details by ID or inspectionNumber
   */
  /**
   * Resolve any OFFLINE-<hex6> / clientOfflineId observation references on checklist item issues
   * against synced observations in MySQL. Returns items whose issues array was updated.
   */
  private async resolveOfflineObservationRefs(items: Partial<SafetyInspectionItem>[]): Promise<SafetyInspectionItem[]> {
    const changed: SafetyInspectionItem[] = [];
    if (!Array.isArray(items) || items.length === 0) return changed;

    for (const item of items) {
      let rawIssues: any[] = [];
      if (Array.isArray(item.issues)) {
        rawIssues = item.issues;
      } else if (typeof item.issues === 'string') {
        try {
          const parsed = JSON.parse(item.issues);
          rawIssues = Array.isArray(parsed) ? parsed : [];
        } catch {
          rawIssues = [];
        }
      }
      if (rawIssues.length === 0) continue;

      let itemModified = false;
      const updatedIssues = await Promise.all(
        rawIssues.map(async (iss: any) => {
          if (!iss || typeof iss !== 'object') return iss;
          const ref = String(iss.observationNumber || iss.id || '').trim();
          const offMatch = ref.match(/^OFFLINE-([A-F0-9]{6})$/i);
          const clientOfflineId = typeof iss.clientOfflineId === 'string' ? iss.clientOfflineId.trim() : '';
          if (!clientOfflineId && !offMatch) return iss;
          if (iss.observationId && !offMatch) return iss;

          try {
            let rows: any[] = [];
            if (clientOfflineId) {
              rows = await this.inspectionRepo.query(
                `SELECT id, observation_number AS observationNumber FROM observations WHERE client_offline_id = ? LIMIT 1`,
                [clientOfflineId],
              );
            }
            if ((!rows || rows.length === 0) && offMatch) {
              rows = await this.inspectionRepo.query(
                `SELECT id, observation_number AS observationNumber FROM observations WHERE UPPER(RIGHT(client_offline_id, 6)) = ? ORDER BY id DESC LIMIT 1`,
                [offMatch[1].toUpperCase()],
              );
            }
            if (rows && rows[0]) {
              const realId = Number(rows[0].id);
              const realNum = rows[0].observationNumber || `SO-${realId}`;
              const updatedText =
                ref && typeof iss.text === 'string' && iss.text.startsWith(`${ref}:`)
                  ? `${realNum}:${iss.text.slice(ref.length + 1)}`
                  : iss.text;
              itemModified = true;
              return {
                ...iss,
                id: realNum,
                observationNumber: realNum,
                observationId: realId,
                text: updatedText,
              };
            }
          } catch (err) {
            this.logger.warn(`Could not resolve offline observation ref ${ref}: ${err.message}`);
          }
          return iss;
        }),
      );

      if (itemModified) {
        item.issues = updatedIssues;
        if ((item as SafetyInspectionItem).id) {
          changed.push(item as SafetyInspectionItem);
        }
      }
    }
    return changed;
  }

  async findOne(idOrNumber: string | number, requestUserId?: number, enforceDraftAccess: boolean = false): Promise<SafetyInspection> {
    const isNum = !isNaN(Number(idOrNumber));
    let inspection: SafetyInspection | null = null;

    if (isNum) {
      inspection = await this.inspectionRepo.findOne({
        where: { id: Number(idOrNumber) },
        relations: { items: true },
      });
    }

    if (!inspection) {
      inspection = await this.inspectionRepo.findOne({
        where: { inspectionNumber: String(idOrNumber) },
        relations: { items: true },
      });
    }

    if (!inspection) {
      throw new NotFoundException(`Safety Inspection "${idOrNumber}" not found`);
    }

    if (enforceDraftAccess) {
      assertDraftOwnershipAccess(inspection.status, inspection.createdByUserId, requestUserId, 'view');
    }

    if (inspection.items) {
      inspection.items.sort((a, b) => a.itemIndex - b.itemIndex);
      const changedItems = await this.resolveOfflineObservationRefs(inspection.items);
      if (changedItems.length > 0) {
        try {
          await this.itemRepo.save(changedItems);
        } catch (err) {
          this.logger.warn(`Failed to persist resolved offline observation refs for inspection ${inspection.id}: ${err.message}`);
        }
      }
    }

    await this.syncInspectionStatusWithObservations([inspection]);

    let history = await this.actionLogRepo.find({
      where: { inspectionId: inspection.id },
      order: { id: 'ASC' },
    });

    if (history.length === 0 && inspection.createdTime) {
      const initialLog = this.actionLogRepo.create({
        inspectionId: inspection.id,
        actionType: InspectionActionType.CREATED,
        performedByUserId: inspection.createdByUserId,
        performedByUserName: inspection.createdByUserName || 'Safety Inspector',
        performedByUserRole: inspection.createdByRole || 'DEPARTMENT',
        remarks: 'Safety inspection record created',
        timestamp: inspection.createdTime,
      });
      await this.actionLogRepo.save(initialLog);
      history.push(initialLog);
    }

    const isCurrentlyClosed = inspection.status === SafetyInspectionStatus.CLOSED || (inspection.status as any) === 'COMPLETED' || inspection.isCompleted;
    const hasClosedLog = history.some((l) => l.actionType === InspectionActionType.CLOSED);
    if (isCurrentlyClosed && !hasClosedLog) {
      const closeLog = this.actionLogRepo.create({
        inspectionId: inspection.id,
        actionType: InspectionActionType.CLOSED,
        performedByUserId: inspection.createdByUserId || undefined,
        performedByUserName: inspection.modifiedByUserName || inspection.createdByUserName || 'Safety Inspector',
        performedByUserRole: inspection.createdByRole || 'DEPARTMENT',
        remarks: 'Safety inspection closed',
        timestamp: inspection.updatedTime || new Date(),
      });
      await this.actionLogRepo.save(closeLog);
      history.push(closeLog);
    }

    inspection.history = history;

    return inspection;
  }

  /**
   * Update an existing safety inspection
   */
  async update(id: number, dto: UpdateSafetyInspectionDto, user?: any): Promise<SafetyInspection> {
    const inspection = await this.findOne(id);
    const wasClosed = inspection.isCompleted || inspection.status === SafetyInspectionStatus.CLOSED;

    if (dto.projectName !== undefined) inspection.projectName = dto.projectName;
    if (dto.projectNo !== undefined) inspection.projectNo = dto.projectNo;
    if (dto.buildingId !== undefined) inspection.buildingId = dto.buildingId;
    if (dto.buildingName !== undefined) inspection.buildingName = dto.buildingName;
    if (dto.floorLevel !== undefined) inspection.floorLevel = dto.floorLevel;
    if (dto.specificLocation !== undefined) inspection.specificLocation = dto.specificLocation;
    if (dto.locationMapImage !== undefined) {
      inspection.locationMapImage = dto.locationMapImage ? saveBase64LocationMap(dto.locationMapImage, `si_map_${inspection.inspectionNumber || id}`) : inspection.locationMapImage;
    }
    if (dto.inspectionDate !== undefined) inspection.inspectionDate = dto.inspectionDate;
    if (dto.score !== undefined) inspection.score = dto.score;

    if (dto.selectedRooms !== undefined) inspection.selectedRooms = this.parseJsonField(dto.selectedRooms, inspection.selectedRooms);
    if (dto.selectedZones !== undefined) inspection.selectedZones = this.parseJsonField(dto.selectedZones, inspection.selectedZones);
    if (dto.performedBy !== undefined) inspection.performedBy = this.parseJsonField(dto.performedBy, inspection.performedBy);
    const rawUpdatedParticipants = dto.participants !== undefined ? dto.participants : dto.participantsInvolved;
    if (rawUpdatedParticipants !== undefined) inspection.participants = this.parseJsonField(rawUpdatedParticipants, inspection.participants);

    if (dto.isCompleted !== undefined) {
      inspection.isCompleted = dto.isCompleted === true || dto.isCompleted === 'true' || dto.isCompleted === 1;
      inspection.status = inspection.isCompleted ? SafetyInspectionStatus.CLOSED : SafetyInspectionStatus.IN_PROGRESS;
    } else if (dto.status !== undefined) {
      const s = String(dto.status).toUpperCase();
      if (s === 'COMPLETED' || s === 'CLOSED') {
        inspection.status = SafetyInspectionStatus.CLOSED;
        inspection.isCompleted = true;
      } else {
        inspection.status = s as SafetyInspectionStatus;
        inspection.isCompleted = false;
      }
    }

    if (user?.name) {
      inspection.modifiedByUserName = user.name;
    }

    if (dto.checklistItems) {
      const rawChecklist = this.parseJsonField<any[]>(dto.checklistItems, []);
      let greenCount = 0;
      let yellowCount = 0;
      let redCount = 0;
      let naCount = 0;

      for (const itemData of rawChecklist) {
        const itemIdx = Number(itemData.itemIndex);
        let existingItem = inspection.items.find((i) => i.itemIndex === itemIdx);
        const statusStr = (itemData.status || 'na').toLowerCase();
        let status = SafetyCheckItemStatus.NA;
        if (statusStr === 'green') {
          status = SafetyCheckItemStatus.GREEN;
          greenCount++;
        } else if (statusStr === 'yellow') {
          status = SafetyCheckItemStatus.YELLOW;
          yellowCount++;
        } else if (statusStr === 'red') {
          status = SafetyCheckItemStatus.RED;
          redCount++;
        } else {
          naCount++;
        }

        if (existingItem) {
          existingItem.status = status;
          if (itemData.comment !== undefined) {
            existingItem.comment = itemData.comment;
            existingItem.commentAuthor = itemData.commentAuthor || user?.name || existingItem.commentAuthor;
            existingItem.commentDate = new Date();
          }
          if (itemData.photos !== undefined) existingItem.photos = itemData.photos;
          if (itemData.issues !== undefined) existingItem.issues = itemData.issues;
          await this.itemRepo.save(existingItem);
        } else {
          const newItem = this.itemRepo.create({
            inspectionId: inspection.id,
            itemIndex: itemIdx,
            categoryName: itemData.categoryName || STANDARD_CATEGORIES[itemIdx - 1] || `Item ${itemIdx}`,
            status,
            comment: itemData.comment,
            commentAuthor: itemData.commentAuthor || user?.name,
            commentDate: itemData.comment ? new Date() : undefined,
            photos: itemData.photos,
            issues: itemData.issues,
          });
          await this.itemRepo.save(newItem);
        }
      }

      inspection.summaryCounts = { green: greenCount, yellow: yellowCount, red: redCount, na: naCount };
      const assessedCount = greenCount + yellowCount + redCount;
      if (assessedCount > 0) {
        inspection.score = Math.max(0, Math.round(((greenCount * 1.0 + yellowCount * 0.5) / assessedCount) * 100));
      }
    }

    const reqStatusUpper = String(dto.status || '').toUpperCase();
    const isExplicitClose =
      dto.actionType === InspectionActionType.CLOSED ||
      reqStatusUpper === 'CLOSED' ||
      reqStatusUpper === 'COMPLETED' ||
      dto.isCompleted === true ||
      dto.isCompleted === 'true' ||
      dto.isCompleted === 1;

    const isExplicitReopen =
      dto.actionType === InspectionActionType.REOPENED ||
      reqStatusUpper === 'IN_PROGRESS' ||
      dto.isCompleted === false ||
      dto.isCompleted === 'false' ||
      dto.isCompleted === 0;

    if (isExplicitClose) {
      inspection.status = SafetyInspectionStatus.CLOSED;
      inspection.isCompleted = true;
    } else if (isExplicitReopen) {
      inspection.status = SafetyInspectionStatus.IN_PROGRESS;
      inspection.isCompleted = false;
    } else if (dto.checklistItems !== undefined) {
      let totalAttachedSOs = 0;
      const allItems = await this.itemRepo.find({ where: { inspectionId: inspection.id } });
      const obsIds: number[] = [];
      const obsNumbers: string[] = [];

      for (const itm of allItems) {
        let rawIssues: any[] = [];
        if (Array.isArray(itm.issues)) {
          rawIssues = itm.issues;
        } else if (typeof itm.issues === 'string') {
          try {
            const parsed = JSON.parse(itm.issues);
            rawIssues = Array.isArray(parsed) ? parsed : [];
          } catch {
            rawIssues = [];
          }
        }
        const validSOs = rawIssues.filter((iss: any) => iss && (iss.observationId || iss.observationNumber || iss.id));
        totalAttachedSOs += validSOs.length;
        for (const iss of validSOs) {
          const oId = iss.observationId || (typeof iss.id === 'number' ? iss.id : (!isNaN(Number(iss.id)) ? Number(iss.id) : null));
          if (oId) obsIds.push(Number(oId));
          const oNum = iss.observationNumber || (typeof iss.id === 'string' && iss.id.startsWith('SO-') ? iss.id : null);
          if (oNum) obsNumbers.push(String(oNum).trim());
        }
      }

      if (totalAttachedSOs === 0) {
        inspection.status = SafetyInspectionStatus.CLOSED;
        inspection.isCompleted = true;
      } else {
        let hasOpenSO = true;
        try {
          const whereConds: any[] = [];
          if (obsIds.length > 0) whereConds.push({ id: In(obsIds) });
          if (obsNumbers.length > 0) whereConds.push({ observationNumber: In(obsNumbers) });
          if (whereConds.length > 0) {
            const foundObs = await this.obsRepo.find({
              where: whereConds,
              select: { id: true, observationNumber: true, status: true },
            });
            if (foundObs.length > 0 && foundObs.every((o) => String(o.status).toUpperCase() === 'CLOSED')) {
              hasOpenSO = false;
            }
          }
        } catch { }

        if (hasOpenSO) {
          inspection.status = SafetyInspectionStatus.IN_PROGRESS;
          inspection.isCompleted = false;
        } else {
          inspection.status = SafetyInspectionStatus.CLOSED;
          inspection.isCompleted = true;
        }
      }
    }

    await this.inspectionRepo.save(inspection);

    try {
      let actionType = dto.actionType;
      const lastLog = await this.actionLogRepo.findOne({
        where: { inspectionId: inspection.id },
        order: { id: 'DESC' },
      });
      const lastAction = lastLog?.actionType;

      if (!actionType) {
        if (inspection.status === SafetyInspectionStatus.CLOSED || inspection.isCompleted) {
          if (lastAction !== InspectionActionType.CLOSED) {
            actionType = InspectionActionType.CLOSED;
          } else {
            actionType = InspectionActionType.UPDATED;
          }
        } else if (inspection.status === SafetyInspectionStatus.IN_PROGRESS || !inspection.isCompleted) {
          if (lastAction === InspectionActionType.CLOSED) {
            actionType = InspectionActionType.REOPENED;
          } else {
            actionType = InspectionActionType.UPDATED;
          }
        } else {
          actionType = InspectionActionType.UPDATED;
        }
      }

      const shouldLog =
        actionType === InspectionActionType.CLOSED
          ? (lastAction !== InspectionActionType.CLOSED || dto.actionType === InspectionActionType.CLOSED)
          : true;

      if (shouldLog) {
        const log = this.actionLogRepo.create({
          inspectionId: inspection.id,
          actionType: actionType as any,
          performedByUserId: user?.id || dto.modifiedByUserId || dto.createdByUserId,
          performedByUserName: user?.name || dto.modifiedByUserName || dto.createdByUserName || 'Safety Inspector',
          performedByUserRole: user?.role || dto.modifiedByUserRole || dto.createdByRole || 'DEPARTMENT',
          remarks: dto.remarks || (
            actionType === InspectionActionType.REOPENED
              ? 'Safety inspection reopened'
              : actionType === InspectionActionType.CLOSED
                ? 'Safety inspection marked as closed'
                : 'Safety inspection details updated'
          ),
        });
        await this.actionLogRepo.save(log);
      }
    } catch (logErr: any) {
      this.logger.warn(`Failed to log action for inspection ${inspection.id}: ${logErr?.message}`);
    }

    return await this.findOne(id);
  }

  /**
   * Delete a safety inspection (Strictly Admin / Superadmin only!)
   */
  async deleteInspection(id: number, requestingUserId?: number, requestingUserRole?: string) {
    const inspection = await this.inspectionRepo.findOne({ where: { id } });
    if (!inspection) {
      throw new NotFoundException(`Safety Inspection with ID ${id} not found`);
    }

    const roleUpper = (requestingUserRole || '').toUpperCase();
    const isAdmin = roleUpper.includes('ADMIN') || roleUpper.includes('SUPERADMIN');
    const isOwnDraft =
      inspection.status === SafetyInspectionStatus.DRAFT &&
      Boolean(requestingUserId && inspection.createdByUserId && Number(inspection.createdByUserId) === Number(requestingUserId));

    if (!isAdmin && !isOwnDraft) {
      throw new ForbiddenException('Access denied: Only Admins/Superadmins (or the owner of a Draft) have permission to delete safety inspection records.');
    }

    // Delete items first
    await this.itemRepo.delete({ inspectionId: id });
    // Delete inspection
    await this.inspectionRepo.delete(id);

    this.logger.log(`Safety Inspection ${inspection.inspectionNumber} (ID: ${id}) deleted by user ${requestingUserId || 'unknown'} (${requestingUserRole})`);

    return {
      statusCode: 200,
      message: `Safety inspection ${inspection.inspectionNumber || id} deleted successfully`,
      id,
    };
  }

  /**
   * Aggregated Dashboard Statistics
   */
  async getStats() {
    const totalInspections = await this.inspectionRepo
      .createQueryBuilder('si')
      .where('si.status != :draftStatus', { draftStatus: SafetyInspectionStatus.DRAFT })
      .getCount();

    const now = new Date();
    const startOfWeek = new Date(now);
    startOfWeek.setDate(now.getDate() - now.getDay());
    startOfWeek.setHours(0, 0, 0, 0);

    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const thisWeekCount = await this.inspectionRepo
      .createQueryBuilder('si')
      .where('si.status != :draftStatus AND si.createdTime >= :startOfWeek', { draftStatus: SafetyInspectionStatus.DRAFT, startOfWeek })
      .getCount();

    const thisMonthCount = await this.inspectionRepo
      .createQueryBuilder('si')
      .where('si.status != :draftStatus AND si.createdTime >= :startOfMonth', { draftStatus: SafetyInspectionStatus.DRAFT, startOfMonth })
      .getCount();

    const lastWeekStart = new Date(startOfWeek);
    lastWeekStart.setDate(lastWeekStart.getDate() - 7);
    const lastWeekCount = await this.inspectionRepo
      .createQueryBuilder('si')
      .where('si.status != :draftStatus AND si.createdTime >= :lastWeekStart AND si.createdTime < :startOfWeek', { draftStatus: SafetyInspectionStatus.DRAFT, lastWeekStart, startOfWeek })
      .getCount();

    // Average Score & Compliance
    const closedInspections = await this.inspectionRepo.find({
      where: [{ status: SafetyInspectionStatus.CLOSED }, { status: 'COMPLETED' as any }],
      select: { score: true },
      loadEagerRelations: false,
    });

    let averageScore = 85;
    let complianceRate = 92;

    if (closedInspections.length > 0) {
      const sum = closedInspections.reduce((acc, curr) => acc + (curr.score || 0), 0);
      averageScore = Math.round(sum / closedInspections.length);
      const passed = closedInspections.filter((c) => (c.score || 0) >= 75).length;
      complianceRate = Math.round((passed / closedInspections.length) * 100);
    }

    // Weekly Trend (last 8 weeks)
    const weeklyTrend: { label: string; count: number }[] = [];
    for (let w = 7; w >= 0; w--) {
      const wStart = new Date(startOfWeek);
      wStart.setDate(wStart.getDate() - w * 7);
      const wEnd = new Date(wStart);
      wEnd.setDate(wEnd.getDate() + 7);

      const count = await this.inspectionRepo
        .createQueryBuilder('si')
        .where('si.status != :draftStatus AND si.createdTime >= :wStart AND si.createdTime < :wEnd', { draftStatus: SafetyInspectionStatus.DRAFT, wStart, wEnd })
        .getCount();

      weeklyTrend.push({
        label: w === 0 ? 'This wk' : `Wk ${8 - w}`,
        count,
      });
    }

    // Recent 5 inspections (exclude drafts + heavy items/locationMapImage/selectedZones for fast dashboard load)
    const recentInspections = await this.inspectionRepo
      .createQueryBuilder('si')
      .select([
        'si.id',
        'si.inspectionNumber',
        'si.buildingId',
        'si.buildingName',
        'si.floorLevel',
        'si.specificLocation',
        'si.selectedRooms',
        'si.inspectionDate',
        'si.performedBy',
        'si.status',
        'si.isCompleted',
        'si.score',
        'si.summaryCounts',
        'si.createdByUserName',
        'si.modifiedByUserName',
        'si.createdTime',
        'si.updatedTime',
      ])
      .where('si.status != :draftStatus', { draftStatus: SafetyInspectionStatus.DRAFT })
      .orderBy('si.createdTime', 'DESC')
      .take(5)
      .getMany();

    return {
      totalInspections,
      thisWeek: thisWeekCount,
      thisMonth: thisMonthCount,
      lastWeek: lastWeekCount,
      averageScore,
      complianceRate,
      weeklyTrend,
      recentInspections,
    };
  }
}
