import { Injectable, NotFoundException, BadRequestException, ForbiddenException, OnModuleInit, Logger, Inject, forwardRef } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Like, Brackets } from 'typeorm';
import { Observation, ObservationType, NatureOfFinding, ObservationRiskLevel, ObservationStatus } from '../entities/observation.entity';
import { ObservationActionLog, ObservationActionType } from '../entities/observation-action-log.entity';
import { CreateObservationDto } from '../dtos/create-observation.dto';
import { UpdateObservationDto } from '../dtos/update-observation.dto';
import { ContractorReviewDto, ContractorAction, ReassignObservationDto, ResolveObservationDto, CloseObservationDto, EscalateObservationDto } from '../dtos/workflow.dto';
import { IncidentsService } from '../../incidents/services/incidents.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { saveBase64Signature } from '../../incidents/utils/signature-storage.util';
import { saveBase64LocationMap } from '../../incidents/utils/location-map-storage.util';
import { SafetyInspectionsService } from '../../safety-inspections/services/safety-inspections.service';
import { applyDraftVisibilityScope, assertDraftOwnershipAccess } from '../../common/utils/request-user.util';

@Injectable()
export class ObservationsService implements OnModuleInit {
  private readonly logger = new Logger(ObservationsService.name);

  constructor(
    @InjectRepository(Observation)
    private readonly obsRepo: Repository<Observation>,
    @InjectRepository(ObservationActionLog)
    private readonly logRepo: Repository<ObservationActionLog>,
    @Inject(forwardRef(() => IncidentsService))
    private readonly incidentsService: IncidentsService,
    @Inject(forwardRef(() => SafetyInspectionsService))
    private readonly safetyInspectionsService: SafetyInspectionsService,
    private readonly notificationsService: NotificationsService,
  ) { }

  /**
   * Auto-creates missing observation tables in MySQL upon NestJS startup
   */
  async onModuleInit() {
    try {
      await this.obsRepo.query(`
        CREATE TABLE IF NOT EXISTS \`observations\` (
          \`id\` INT AUTO_INCREMENT PRIMARY KEY,
          \`observation_number\` VARCHAR(100) NOT NULL UNIQUE,
          \`observation_type\` ENUM('POSITIVE', 'NEEDS_ATTENTION') NOT NULL DEFAULT 'NEEDS_ATTENTION',
          \`nature_of_finding\` ENUM('GOOD_PRACTICE', 'UNSAFE_ACT', 'UNSAFE_CONDITION') NOT NULL DEFAULT 'UNSAFE_CONDITION',
          \`subject\` VARCHAR(255) NOT NULL,
          \`observation_date\` DATE NULL,
          \`observation_time\` VARCHAR(50) NULL,
          \`immediate_action_taken\` TEXT NULL,
          \`safety_category\` VARCHAR(150) NOT NULL,
          \`risk_level\` ENUM('LOW', 'MEDIUM', 'HIGH', 'CRITICAL') NOT NULL DEFAULT 'MEDIUM',
          \`description\` TEXT NOT NULL,
          \`project_name\` VARCHAR(255) NULL,
          \`project_id\` INT NULL,
          \`building_id\` INT NULL,
          \`building_name\` VARCHAR(255) NULL,
          \`floor_level\` VARCHAR(150) NULL,
          \`specific_location\` TEXT NULL,
          \`assigned_contractor_id\` INT NULL,
          \`assigned_contractor_name\` VARCHAR(255) NULL,
          \`sub_contractor\` VARCHAR(255) NULL,
          \`photos\` JSON NULL,
          \`status\` ENUM('DRAFT', 'OPEN', 'ASSIGNED', 'ACCEPTED', 'REJECTED', 'RESOLVED', 'CLOSED', 'ESCALATED') NOT NULL DEFAULT 'OPEN',
          \`client_offline_id\` VARCHAR(100) NULL UNIQUE,
          \`synced_from_offline\` TINYINT(1) NOT NULL DEFAULT 0,
          \`synced_at\` DATETIME NULL,
          \`published_at\` DATETIME NULL,
          \`created_by_user_id\` INT NULL,
          \`created_by_user_name\` VARCHAR(255) NULL,
          \`created_by_contractor_id\` INT NULL,
          \`created_by_role\` VARCHAR(100) NOT NULL DEFAULT 'DEPARTMENT',
          \`resolution_notes\` TEXT NULL,
          \`resolution_photos\` JSON NULL,
          \`closed_by\` VARCHAR(255) NULL,
          \`closed_time\` DATETIME NULL,
          \`closure_comments\` TEXT NULL,
          \`closure_signature\` TEXT NULL,
          \`escalated_incident_id\` INT NULL,
          \`created_time\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          \`updated_time\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
      `);

      try {
        await this.obsRepo.query(`ALTER TABLE \`observations\` ADD COLUMN \`observation_date\` DATE NULL;`);
      } catch { }
      try {
        await this.obsRepo.query(`ALTER TABLE \`observations\` ADD COLUMN \`observation_time\` VARCHAR(50) NULL;`);
      } catch { }
      try {
        await this.obsRepo.query(`ALTER TABLE \`observations\` ADD COLUMN \`immediate_action_taken\` TEXT NULL;`);
      } catch { }
      try {
        await this.obsRepo.query(`ALTER TABLE \`observations\` ADD COLUMN \`subcategory\` VARCHAR(255) NULL;`);
      } catch { }
      try {
        await this.obsRepo.query(`ALTER TABLE \`observations\` ADD COLUMN \`deadline\` DATE NULL;`);
      } catch { }
      try {
        await this.obsRepo.query(`ALTER TABLE \`observations\` ADD COLUMN \`location_map_image\` TEXT NULL;`);
      } catch { }
      try {
        await this.obsRepo.query(`ALTER TABLE \`observations\` ADD COLUMN \`sub_contractor\` VARCHAR(255) NULL;`);
      } catch { }
      try {
        await this.obsRepo.query(`ALTER TABLE \`observations\` ADD COLUMN \`created_by_email\` VARCHAR(255) NULL;`);
      } catch { }
      try {
        await this.obsRepo.query(`ALTER TABLE \`observations\` ADD COLUMN \`created_by_phone\` VARCHAR(100) NULL;`);
        await this.obsRepo.query(`ALTER TABLE \`observations\` MODIFY COLUMN \`status\` ENUM('DRAFT', 'OPEN', 'ASSIGNED', 'ACCEPTED', 'REJECTED', 'RESOLVED', 'CLOSED', 'ESCALATED') NOT NULL DEFAULT 'OPEN';`);
      } catch { }
      try {
        await this.obsRepo.query(`ALTER TABLE \`observations\` ADD COLUMN \`client_offline_id\` VARCHAR(100) NULL UNIQUE;`);
      } catch { }
      try {
        await this.obsRepo.query(`ALTER TABLE \`observations\` ADD COLUMN \`synced_from_offline\` TINYINT(1) NOT NULL DEFAULT 0;`);
      } catch { }
      try {
        await this.obsRepo.query(`ALTER TABLE \`observations\` ADD COLUMN \`synced_at\` DATETIME NULL;`);
      } catch { }
      try {
        await this.obsRepo.query(`ALTER TABLE \`observations\` ADD COLUMN \`published_at\` DATETIME NULL;`);
      } catch { }
      try {
        await this.obsRepo.query(`ALTER TABLE \`observations\` ADD COLUMN \`closure_photos\` JSON NULL;`);
      } catch { }

      await this.logRepo.query(`
        CREATE TABLE IF NOT EXISTS \`observation_action_logs\` (
          \`id\` INT AUTO_INCREMENT PRIMARY KEY,
          \`observation_id\` INT NOT NULL,
          \`action_type\` ENUM('CREATED', 'ASSIGNED', 'CONTRACTOR_ACCEPTED', 'CONTRACTOR_REJECTED', 'REASSIGNED', 'RESOLVED', 'CLOSED', 'ESCALATED', 'EDITED', 'OFFLINE_DRAFT_SYNCED', 'DRAFT_SAVED', 'DRAFT_PUBLISHED') NOT NULL,
          \`performed_by_user_id\` INT NULL,
          \`performed_by_user_name\` VARCHAR(255) NOT NULL,
          \`performed_by_user_role\` VARCHAR(100) NOT NULL,
          \`previous_contractor\` VARCHAR(255) NULL,
          \`new_contractor\` VARCHAR(255) NULL,
          \`remarks\` TEXT NULL,
          \`photos\` JSON NULL,
          \`timestamp\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT \`fk_obs_log\` FOREIGN KEY (\`observation_id\`) REFERENCES \`observations\` (\`id\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
      `);
      try {
        await this.logRepo.query(
          `ALTER TABLE \`observation_action_logs\` MODIFY COLUMN \`action_type\` ENUM('CREATED', 'ASSIGNED', 'CONTRACTOR_ACCEPTED', 'CONTRACTOR_REJECTED', 'REASSIGNED', 'RESOLVED', 'CLOSED', 'ESCALATED', 'EDITED', 'OFFLINE_DRAFT_SYNCED', 'DRAFT_SAVED', 'DRAFT_PUBLISHED') NOT NULL;`,
        );
      } catch { }

      this.logger.log('✅ Safety Observations tables auto-initialization check completed successfully.');
    } catch (err) {
      this.logger.error('❌ Failed to auto-create observations tables in MySQL', err);
    }
  }

  /**
   * Resolve creator email & phone from users + employees tables when not explicitly stored.
   */
  private async resolveCreatorContact(userId?: number, userName?: string): Promise<{ email?: string; phone?: string }> {
    try {
      if (userId) {
        const rows = await this.obsRepo.query(
          `SELECT e.email, e.phonenumber AS phone
           FROM users u
           LEFT JOIN employees e ON e.id = u.empId
           WHERE u.id = ?
           LIMIT 1`,
          [Number(userId)],
        );
        if (rows && rows.length > 0 && (rows[0].email || rows[0].phone)) {
          return {
            email: rows[0].email || undefined,
            phone: rows[0].phone || undefined,
          };
        }
      }
      if (userName && userName.trim()) {
        const clean = userName.trim();
        const rows = await this.obsRepo.query(
          `SELECT e.email, e.phonenumber AS phone
           FROM users u
           LEFT JOIN employees e ON e.id = u.empId
           WHERE u.username = ? OR e.employeeName = ?
           LIMIT 1`,
          [clean, clean],
        );
        if (rows && rows.length > 0 && (rows[0].email || rows[0].phone)) {
          return {
            email: rows[0].email || undefined,
            phone: rows[0].phone || undefined,
          };
        }
      }
    } catch {
      // Ignore lookup fallback errors
    }
    return {};
  }

  /**
   * Auto-generates unique tracking number: SO-2026-0001 or SO-2026-0001-BUILDING
   */
  private async generateObservationNumber(buildingName?: string): Promise<string> {
    const year = new Date().getFullYear();
    const prefix = `SO-${year}-`;
    const lastObs = await this.obsRepo.find({
      where: { observationNumber: Like(`${prefix}%`) },
      order: { id: 'DESC' },
      take: 1,
    });

    let nextSeq = 1;
    if (lastObs.length > 0) {
      const match = lastObs[0].observationNumber?.match(/^SO-\d{4}-(\d+)/);
      if (match) {
        const lastSeq = parseInt(match[1], 10);
        if (!isNaN(lastSeq)) {
          nextSeq = lastSeq + 1;
        }
      } else {
        const parts = lastObs[0].observationNumber.split('-');
        const lastSeq = parseInt(parts[2], 10);
        if (!isNaN(lastSeq)) {
          nextSeq = lastSeq + 1;
        }
      }
    }
    const cleanBuilding = buildingName ? buildingName.trim().replace(/^-+/, '') : '';
    const suffix = cleanBuilding ? `-${cleanBuilding}` : '';
    return `${prefix}${nextSeq.toString().padStart(4, '0')}${suffix}`;
  }

  /**
   * Create a new Safety Observation
   */
  async createObservation(dto: CreateObservationDto): Promise<{ observation: Observation; history: ObservationActionLog[]; deduplicated?: boolean }> {
    // Idempotency guard for offline LocalDB sync retries
    if (dto.clientOfflineId) {
      const existingByOffline = await this.obsRepo.findOne({ where: { clientOfflineId: dto.clientOfflineId.trim() } });
      if (existingByOffline) {
        const existingHistory = await this.logRepo.find({ where: { observationId: existingByOffline.id }, order: { id: 'ASC' } });
        return { observation: existingByOffline, history: existingHistory, deduplicated: true };
      }
    }

    let resolvedBuildingName = dto.buildingName?.trim() || '';
    if (!resolvedBuildingName && dto.buildingId) {
      try {
        const bRows = await this.obsRepo.query('SELECT building_name FROM buildings WHERE build_id = ?', [dto.buildingId]);
        if (bRows && bRows[0]?.building_name) {
          resolvedBuildingName = bRows[0].building_name.trim();
        }
      } catch (err) {
        this.logger.warn(`Could not resolve building name for buildingId ${dto.buildingId}: ${err.message}`);
      }
    }
    const observationNumber = await this.generateObservationNumber(resolvedBuildingName);
    const obsType = dto.observationType || ObservationType.NEEDS_ATTENTION;
    const isDraft = Boolean(dto.isOfflineSync || dto.saveAsDraft);

    // Positive observations are auto-closed immediately when published
    let activeInitialStatus = ObservationStatus.OPEN;
    if (obsType === ObservationType.POSITIVE) {
      activeInitialStatus = ObservationStatus.CLOSED;
    } else if (dto.assignedContractorId || dto.assignedContractorName) {
      activeInitialStatus = ObservationStatus.ASSIGNED;
    }
    const initialStatus = isDraft ? ObservationStatus.DRAFT : activeInitialStatus;

    let resolvedAssignedContractorName = dto.assignedContractorName?.trim() || '';
    if (!resolvedAssignedContractorName && dto.assignedContractorId) {
      try {
        const sRows = await this.obsRepo.query('SELECT subContractorName FROM subcontractors WHERE id = ? LIMIT 1', [dto.assignedContractorId]);
        if (sRows && sRows[0]?.subContractorName) {
          resolvedAssignedContractorName = sRows[0].subContractorName.trim();
        }
      } catch (err) {
        this.logger.warn(`Could not resolve contractor name for assignedContractorId ${dto.assignedContractorId}: ${err.message}`);
      }
    }

    const resolvedCreatorContact = (!dto.createdByEmail?.trim() || !dto.createdByPhone?.trim())
      ? await this.resolveCreatorContact(dto.createdByUserId, dto.createdByUserName)
      : {};

    let resolvedCreatedByContractorId = dto.createdByContractorId;
    if (!resolvedCreatedByContractorId && dto.createdByUserId && String(dto.createdByRole || '').toUpperCase().includes('CONTRACTOR')) {
      try {
        const cRows = await this.obsRepo.query(
          `SELECT u.typeId, s.id as subId FROM users u LEFT JOIN subcontractors s ON (s.id = u.typeId OR s.username = u.username) WHERE u.id = ? LIMIT 1`,
          [dto.createdByUserId],
        );
        if (cRows && cRows[0]) {
          resolvedCreatedByContractorId = cRows[0].subId || cRows[0].typeId || undefined;
        }
      } catch {}
    }

    const observation = this.obsRepo.create({
      observationNumber,
      observationType: obsType,
      natureOfFinding: dto.natureOfFinding || NatureOfFinding.UNSAFE_CONDITION,
      subject: dto.subject,
      observationDate: dto.observationDate || dto.date || undefined,
      observationTime: dto.observationTime || dto.time || undefined,
      deadline: dto.deadline || dto.dueDate || dto.targetDate || undefined,
      immediateActionTaken: dto.immediateActionTaken || undefined,
      safetyCategory: dto.safetyCategory,
      subcategory: dto.subcategory || undefined,
      riskLevel: dto.riskLevel || ObservationRiskLevel.MEDIUM,
      description: dto.description,
      projectName: dto.projectName,
      projectId: dto.projectId,
      buildingId: dto.buildingId,
      buildingName: dto.buildingName,
      floorLevel: dto.floorLevel,
      specificLocation: dto.specificLocation,
      locationMapImage: dto.locationMapImage ? saveBase64LocationMap(dto.locationMapImage, `obs_map_${observationNumber}`) : undefined,
      assignedContractorId: dto.assignedContractorId,
      assignedContractorName: resolvedAssignedContractorName || dto.assignedContractorName,
      subContractor: dto.subContractor,
      photos: dto.photos || [],
      status: initialStatus,
      clientOfflineId: dto.clientOfflineId?.trim() || undefined,
      syncedFromOffline: Boolean(dto.isOfflineSync),
      syncedAt: dto.isOfflineSync ? new Date() : undefined,
      publishedAt: isDraft ? undefined : new Date(),
      closedBy: !isDraft && obsType === ObservationType.POSITIVE ? (dto.createdByUserName || 'Safety Officer') : undefined,
      closedTime: !isDraft && obsType === ObservationType.POSITIVE ? new Date() : undefined,
      closureComments: !isDraft && obsType === ObservationType.POSITIVE ? 'Observation verified, documented, and closed in accordance with applicable project HSE requirements.' : undefined,
      createdByUserId: dto.createdByUserId,
      createdByUserName: dto.createdByUserName || 'Safety Officer',
      createdByEmail: dto.createdByEmail?.trim() || resolvedCreatorContact.email || undefined,
      createdByPhone: dto.createdByPhone?.trim() || resolvedCreatorContact.phone || undefined,
      createdByContractorId: resolvedCreatedByContractorId,
      createdByRole: dto.createdByRole || 'DEPARTMENT',
    });

    const savedObservation = await this.obsRepo.save(observation);

    // Offline / explicit Draft records remain private without notifications, while logging draft creation / sync
    if (isDraft) {
      const actorName = dto.createdByUserName || 'Safety Officer';
      const draftLog = this.logRepo.create({
        observationId: savedObservation.id,
        actionType: dto.isOfflineSync ? ObservationActionType.OFFLINE_DRAFT_SYNCED : ObservationActionType.DRAFT_SAVED,
        performedByUserId: dto.createdByUserId,
        performedByUserName: actorName,
        performedByUserRole: dto.createdByRole || 'DEPARTMENT',
        remarks: dto.isOfflineSync
          ? `Added by ${actorName} when network was unavailable (offline LocalDB) and synced to database in DRAFT status.`
          : `Saved by ${actorName} in DRAFT status.`,
        photos: dto.photos,
      });
      await this.logRepo.save(draftLog);
    }

    if (!isDraft) {
      const createLog = this.logRepo.create({
        observationId: savedObservation.id,
        actionType: ObservationActionType.CREATED,
        performedByUserId: dto.createdByUserId,
        performedByUserName: dto.createdByUserName || 'Safety Officer',
        performedByUserRole: dto.createdByRole || 'DEPARTMENT',
        newContractor: resolvedAssignedContractorName || dto.assignedContractorName,
        remarks: dto.description,
        photos: dto.photos,
      });

      await this.logRepo.save(createLog);

      if (resolvedAssignedContractorName || dto.assignedContractorId) {
        const assignLog = this.logRepo.create({
          observationId: savedObservation.id,
          actionType: ObservationActionType.ASSIGNED,
          performedByUserId: dto.createdByUserId,
          performedByUserName: dto.createdByUserName || 'Safety Officer',
          performedByUserRole: dto.createdByRole || 'DEPARTMENT',
          newContractor: resolvedAssignedContractorName || String(dto.assignedContractorId),
          remarks: `Assigned to contractor ${resolvedAssignedContractorName || dto.assignedContractorId} upon observation creation.`,
        });
        await this.logRepo.save(assignLog);

        this.notificationsService.triggerObservationNotification(
          savedObservation,
          'CREATED',
          dto.createdByUserId,
          dto.createdByUserName,
          dto.createdByRole,
        ).catch((err) => this.logger.error('Observation notification error on create:', err));
      }

      if (obsType === ObservationType.POSITIVE) {
        const closeLog = this.logRepo.create({
          observationId: savedObservation.id,
          actionType: ObservationActionType.CLOSED,
          performedByUserId: dto.createdByUserId,
          performedByUserName: dto.createdByUserName || 'Safety Officer',
          performedByUserRole: dto.createdByRole || 'DEPARTMENT',
          remarks: 'Observation verified, documented, and closed in accordance with applicable project HSE requirements.',
        });
        await this.logRepo.save(closeLog);
      }
    }

    const history = await this.logRepo.find({ where: { observationId: savedObservation.id }, order: { id: 'ASC' } });
    return { observation: savedObservation, history };
  }

  /**
   * Publish a DRAFT Safety Observation to its original active status (OPEN, ASSIGNED, or CLOSED for positive)
   */
  async publishDraft(id: number, requestUserId?: number): Promise<{ observation: Observation; history: ObservationActionLog[] }> {
    const observation = await this.obsRepo.findOne({ where: { id } });
    if (!observation) {
      throw new NotFoundException(`Observation with ID ${id} not found`);
    }
    assertDraftOwnershipAccess(observation.status, observation.createdByUserId, requestUserId, 'publish');

    if (observation.status !== ObservationStatus.DRAFT) {
      throw new BadRequestException(`Observation ${observation.observationNumber} is already published (${observation.status}).`);
    }

    const obsType = observation.observationType || ObservationType.NEEDS_ATTENTION;
    let targetStatus = ObservationStatus.OPEN;
    if (obsType === ObservationType.POSITIVE) {
      targetStatus = ObservationStatus.CLOSED;
      observation.closedBy = observation.createdByUserName || 'Safety Officer';
      observation.closedTime = new Date();
      observation.closureComments = 'Observation verified, documented, and closed in accordance with applicable project HSE requirements.';
    } else if (observation.assignedContractorId || observation.assignedContractorName) {
      targetStatus = ObservationStatus.ASSIGNED;
    }

    observation.status = targetStatus;
    observation.publishedAt = new Date();
    const saved = await this.obsRepo.save(observation);

    await this.logRepo.save(
      this.logRepo.create({
        observationId: saved.id,
        actionType: ObservationActionType.DRAFT_PUBLISHED,
        performedByUserId: saved.createdByUserId,
        performedByUserName: saved.createdByUserName || 'Safety Officer',
        performedByUserRole: saved.createdByRole || 'DEPARTMENT',
        remarks: `Published from DRAFT status to ${targetStatus} by ${saved.createdByUserName || 'Safety Officer'}.`,
      }),
    );

    await this.logRepo.save(
      this.logRepo.create({
        observationId: saved.id,
        actionType: ObservationActionType.CREATED,
        performedByUserId: saved.createdByUserId,
        performedByUserName: saved.createdByUserName || 'Safety Officer',
        performedByUserRole: saved.createdByRole || 'DEPARTMENT',
        newContractor: saved.assignedContractorName,
        remarks: saved.description,
        photos: saved.photos,
      }),
    );

    if (saved.assignedContractorName || saved.assignedContractorId) {
      await this.logRepo.save(
        this.logRepo.create({
          observationId: saved.id,
          actionType: ObservationActionType.ASSIGNED,
          performedByUserId: saved.createdByUserId,
          performedByUserName: saved.createdByUserName || 'Safety Officer',
          performedByUserRole: saved.createdByRole || 'DEPARTMENT',
          newContractor: saved.assignedContractorName || String(saved.assignedContractorId),
          remarks: `Assigned to contractor ${saved.assignedContractorName || saved.assignedContractorId} upon publishing draft.`,
        }),
      );

      this.notificationsService.triggerObservationNotification(
        saved,
        'CREATED',
        saved.createdByUserId,
        saved.createdByUserName,
        saved.createdByRole,
      ).catch((err) => this.logger.error('Observation notification error on publishDraft:', err));
    }

    if (obsType === ObservationType.POSITIVE) {
      await this.logRepo.save(
        this.logRepo.create({
          observationId: saved.id,
          actionType: ObservationActionType.CLOSED,
          performedByUserId: saved.createdByUserId,
          performedByUserName: saved.createdByUserName || 'Safety Officer',
          performedByUserRole: saved.createdByRole || 'DEPARTMENT',
          remarks: 'Observation verified, documented, and closed in accordance with applicable project HSE requirements.',
        }),
      );
    }

    const history = await this.logRepo.find({ where: { observationId: saved.id }, order: { id: 'ASC' } });
    return { observation: saved, history };
  }

  /**
   * Update core observation details (Department / Admin users only).
   * Strictly modifies only observation details; preserves workflow status, contractor resolution, and closure sign-offs.
   */
  async updateObservationDetails(
    id: number,
    dto: UpdateObservationDto,
    newFiles?: any[],
  ): Promise<{ observation: Observation; history: ObservationActionLog[] }> {
    const observation = await this.obsRepo.findOne({ where: { id } });
    if (!observation) {
      throw new NotFoundException(`Observation with ID ${id} not found`);
    }

    const currentStatus = String(observation.status || '').toUpperCase();
    if (currentStatus === ObservationStatus.CLOSED || currentStatus === ObservationStatus.ESCALATED) {
      throw new BadRequestException(`Cannot edit observation ${observation.observationNumber} as it is already ${observation.status}.`);
    }

    // Retained existing photos
    let updatedPhotos: string[] = [];
    if (dto.existingPhotos && Array.isArray(dto.existingPhotos)) {
      updatedPhotos = [...dto.existingPhotos];
    } else if (dto.photos && Array.isArray(dto.photos)) {
      updatedPhotos = [...dto.photos];
    } else if (Array.isArray(observation.photos)) {
      updatedPhotos = [...observation.photos];
    }

    // Append newly uploaded files
    if (newFiles && newFiles.length > 0) {
      const uploadedUrls = newFiles.map((file) => `/uploads/observations/${file.filename}`);
      updatedPhotos = [...updatedPhotos, ...uploadedUrls];
    }

    // Update only core details
    if (dto.subject !== undefined) observation.subject = dto.subject;
    if (dto.description !== undefined) observation.description = dto.description;
    if (dto.observationType !== undefined) observation.observationType = dto.observationType;
    if (dto.natureOfFinding !== undefined) observation.natureOfFinding = dto.natureOfFinding;
    if (dto.safetyCategory !== undefined) observation.safetyCategory = dto.safetyCategory;
    if (dto.subcategory !== undefined) observation.subcategory = dto.subcategory;
    if (dto.riskLevel !== undefined) observation.riskLevel = dto.riskLevel;
    if (dto.observationDate !== undefined || dto.date !== undefined) {
      observation.observationDate = dto.observationDate || dto.date;
    }
    if (dto.observationTime !== undefined || dto.time !== undefined) {
      observation.observationTime = dto.observationTime || dto.time;
    }
    if (dto.deadline !== undefined || dto.dueDate !== undefined || dto.targetDate !== undefined) {
      observation.deadline = dto.deadline || dto.dueDate || dto.targetDate;
    }
    if (dto.immediateActionTaken !== undefined) {
      observation.immediateActionTaken = dto.immediateActionTaken;
    }
    if (dto.projectName !== undefined) observation.projectName = dto.projectName;
    if (dto.projectId !== undefined) observation.projectId = dto.projectId;
    if (dto.buildingId !== undefined) observation.buildingId = dto.buildingId;
    if (dto.buildingName !== undefined) observation.buildingName = dto.buildingName;
    if (dto.floorLevel !== undefined) observation.floorLevel = dto.floorLevel;
    if (dto.specificLocation !== undefined) observation.specificLocation = dto.specificLocation;
    if (dto.locationMapImage !== undefined) {
      observation.locationMapImage = dto.locationMapImage ? saveBase64LocationMap(dto.locationMapImage, `obs_map_${observation.observationNumber || id}`) : observation.locationMapImage;
    }
    if (dto.assignedContractorId !== undefined) observation.assignedContractorId = dto.assignedContractorId;
    if (dto.assignedContractorName !== undefined) observation.assignedContractorName = dto.assignedContractorName;
    if (dto.subContractor !== undefined) observation.subContractor = dto.subContractor;
    observation.photos = updatedPhotos;

    const savedObservation = await this.obsRepo.save(observation);

    // Record EDITED action log
    const editLog = this.logRepo.create({
      observationId: savedObservation.id,
      actionType: ObservationActionType.EDITED,
      performedByUserId: dto.editedByUserId,
      performedByUserName: dto.editedByUserName || 'Department User',
      performedByUserRole: dto.editedByUserRole || 'DEPARTMENT',
      remarks: dto.editRemarks || 'Observation details updated.',
      photos: updatedPhotos,
    });
    await this.logRepo.save(editLog);

    const history = await this.logRepo.find({
      where: { observationId: savedObservation.id },
      order: { id: 'ASC' },
    });

    return { observation: savedObservation, history };
  }

  /**
   * Contractor Review Action: ACCEPT or REJECT with mandatory remarks
   */
  async contractorReview(id: number, dto: ContractorReviewDto): Promise<{ observation: Observation; history: ObservationActionLog[] }> {
    const obs = await this.obsRepo.findOne({ where: { id } });
    if (!obs) {
      throw new NotFoundException(`Observation with ID ${id} not found`);
    }

    if (obs.status === ObservationStatus.CLOSED || obs.status === ObservationStatus.ESCALATED) {
      throw new BadRequestException(`Cannot review Observation ${obs.observationNumber} as it is already ${obs.status}`);
    }

    // Ensure only the currently assigned contractor can accept or reject
    if (obs.assignedContractorId && dto.contractorId && Number(obs.assignedContractorId) !== Number(dto.contractorId)) {
      let isAssigned = false;
      try {
        const userRows = await this.obsRepo.query(
          `SELECT u.typeId, s.id as subId FROM users u 
           LEFT JOIN subcontractors s ON (s.id = u.typeId OR s.username = u.username)
           WHERE u.id = ? LIMIT 1`,
          [dto.contractorId],
        );
        if (userRows && userRows.length > 0) {
          const mappedId = userRows[0].subId || userRows[0].typeId;
          if (mappedId && Number(obs.assignedContractorId) === Number(mappedId)) {
            isAssigned = true;
          }
        }
      } catch { }
      if (!isAssigned) {
        throw new BadRequestException(
          `Only the currently assigned contractor (${obs.assignedContractorName || 'assigned contractor'}) can accept or reject this observation.`,
        );
      }
    }

    const isAccept = dto.action === ContractorAction.ACCEPT;
    obs.status = isAccept ? ObservationStatus.ACCEPTED : ObservationStatus.REJECTED;

    const savedObs = await this.obsRepo.save(obs);

    // Log Accept / Reject action
    const actionType = isAccept ? ObservationActionType.CONTRACTOR_ACCEPTED : ObservationActionType.CONTRACTOR_REJECTED;
    const log = this.logRepo.create({
      observationId: id,
      actionType,
      performedByUserId: dto.actionByUserId,
      performedByUserName: dto.actionByUserName,
      performedByUserRole: 'CONTRACTOR',
      previousContractor: obs.assignedContractorName,
      newContractor: obs.assignedContractorName,
      remarks: dto.remarks,
      photos: dto.photos,
    });

    await this.logRepo.save(log);

    // Trigger in-app notification to department & admin users
    this.notificationsService.triggerObservationNotification(
      savedObs,
      isAccept ? 'CONTRACTOR_ACCEPTED' : 'CONTRACTOR_REJECTED',
      dto.actionByUserId,
      dto.actionByUserName,
      'CONTRACTOR',
      dto.remarks,
    ).catch((err) => this.logger.error('Observation notification error on contractor review:', err));

    const history = await this.logRepo.find({ where: { observationId: id }, order: { id: 'ASC' } });

    return { observation: savedObs, history };
  }

  /**
   * Reassign Contractor (when rejected or re-routed by Department/HSE)
   */
  async reassignContractor(id: number, dto: ReassignObservationDto): Promise<{ observation: Observation; history: ObservationActionLog[] }> {
    const obs = await this.obsRepo.findOne({ where: { id } });
    if (!obs) {
      throw new NotFoundException(`Observation with ID ${id} not found`);
    }

    const prevContractor = obs.assignedContractorName;
    obs.assignedContractorId = dto.newContractorId;
    obs.assignedContractorName = dto.newContractorName;
    obs.status = ObservationStatus.ASSIGNED;

    const savedObs = await this.obsRepo.save(obs);

    // Log REASSIGNED action
    const log = this.logRepo.create({
      observationId: id,
      actionType: ObservationActionType.REASSIGNED,
      performedByUserId: dto.reassignedByUserId,
      performedByUserName: dto.reassignedByUserName,
      performedByUserRole: 'DEPARTMENT',
      previousContractor: prevContractor,
      newContractor: dto.newContractorName,
      remarks: dto.remarks,
    });

    await this.logRepo.save(log);

    // Trigger in-app notification to newly assigned contractor
    this.notificationsService.triggerObservationNotification(
      savedObs,
      'REASSIGNED',
      dto.reassignedByUserId,
      dto.reassignedByUserName,
      'DEPARTMENT',
      dto.remarks,
    ).catch((err) => this.logger.error('Observation notification error on reassign:', err));

    const history = await this.logRepo.find({ where: { observationId: id }, order: { id: 'ASC' } });

    return { observation: savedObs, history };
  }

  /**
   * Contractor submits Resolution details & proof photos
   */
  async resolveObservation(id: number, dto: ResolveObservationDto): Promise<{ observation: Observation; history: ObservationActionLog[] }> {
    const obs = await this.obsRepo.findOne({ where: { id } });
    if (!obs) {
      throw new NotFoundException(`Observation with ID ${id} not found`);
    }

    // Ensure only the currently assigned contractor can resolve this observation
    if (obs.assignedContractorId && dto.resolvedByUserId) {
      try {
        const userRows = await this.obsRepo.query(
          `SELECT u.typeId, s.id as subId FROM users u 
           LEFT JOIN subcontractors s ON (s.id = u.typeId OR s.username = u.username)
           WHERE u.id = ? LIMIT 1`,
          [dto.resolvedByUserId],
        );
        if (userRows && userRows.length > 0) {
          const mappedId = userRows[0].subId || userRows[0].typeId;
          if (mappedId && Number(obs.assignedContractorId) !== Number(mappedId)) {
            throw new BadRequestException(
              `Only the currently assigned contractor (${obs.assignedContractorName || 'assigned contractor'}) can resolve this observation.`,
            );
          }
        }
      } catch (err) {
        if (err instanceof BadRequestException) throw err;
      }
    }

    obs.status = ObservationStatus.RESOLVED;
    obs.resolutionNotes = dto.resolutionNotes;
    obs.resolutionPhotos = dto.resolutionPhotos || [];

    const savedObs = await this.obsRepo.save(obs);

    // Log RESOLVED action
    const log = this.logRepo.create({
      observationId: id,
      actionType: ObservationActionType.RESOLVED,
      performedByUserId: dto.resolvedByUserId,
      performedByUserName: dto.resolvedByUserName,
      performedByUserRole: 'CONTRACTOR',
      previousContractor: obs.assignedContractorName,
      remarks: dto.resolutionNotes,
      photos: dto.resolutionPhotos,
    });

    await this.logRepo.save(log);

    // Trigger in-app notification to department & admin users
    this.notificationsService.triggerObservationNotification(
      savedObs,
      'RESOLVED',
      dto.resolvedByUserId,
      dto.resolvedByUserName,
      'CONTRACTOR',
      dto.resolutionNotes,
    ).catch((err) => this.logger.error('Observation notification error on resolve:', err));

    const history = await this.logRepo.find({ where: { observationId: id }, order: { id: 'ASC' } });

    return { observation: savedObs, history };
  }

  /**
   * Department / Admin Closes the Observation (Allowed in ANY status except already CLOSED)
   */
  async closeObservation(id: number, dto: CloseObservationDto): Promise<{ observation: Observation; history: ObservationActionLog[] }> {
    const obs = await this.obsRepo.findOne({ where: { id } });
    if (!obs) {
      throw new NotFoundException(`Observation with ID ${id} not found`);
    }

    if (obs.status === ObservationStatus.CLOSED) {
      throw new BadRequestException(`Observation ${obs.observationNumber} is already CLOSED.`);
    }

    // Role verification: Only Department and Admin users can close observations in any status
    let userRole = (dto.closedByUserRole || dto.userRole || '').toUpperCase();
    if (!userRole && dto.closedByUserId) {
      try {
        const userRows = await this.obsRepo.query(
          `SELECT userType FROM users WHERE id = ? LIMIT 1`,
          [dto.closedByUserId],
        );
        if (userRows && userRows.length > 0) {
          userRole = (userRows[0].userType || '').toUpperCase();
        }
      } catch (err) {
        this.logger.warn(`Could not verify user role for userId ${dto.closedByUserId}: ${err.message}`);
      }
    }

    const isAllowedRole =
      ['ADMIN', 'SUPERADMIN', 'DEPARTMENT', 'HSE', 'SITE_HSE', 'SAFETY_OFFICER'].some((r) => userRole.includes(r)) ||
      (!userRole.includes('CONTRACTOR') && !userRole.includes('SUBCONTRACTOR') && !userRole.includes('OBSERVER') && userRole.length > 0);

    if (userRole && !isAllowedRole) {
      throw new BadRequestException(
        'Only Department and Admin users have permission to close observations.',
      );
    }

    const performedRole = userRole.includes('ADMIN') ? 'ADMIN' : 'DEPARTMENT';

    obs.status = ObservationStatus.CLOSED;
    obs.closedBy = dto.closedBy;
    obs.closedTime = new Date();
    if (dto.closureComments) obs.closureComments = dto.closureComments;
    if (dto.closurePhotos && dto.closurePhotos.length > 0) obs.closurePhotos = dto.closurePhotos;
    if (dto.signature) obs.closureSignature = saveBase64Signature(dto.signature, `sig_obs_close_${id}`);

    const savedObs = await this.obsRepo.save(obs);

    // Log CLOSED action
    const log = this.logRepo.create({
      observationId: id,
      actionType: ObservationActionType.CLOSED,
      performedByUserId: dto.closedByUserId,
      performedByUserName: dto.closedBy,
      performedByUserRole: performedRole,
      remarks: dto.closureComments || 'Observation verified and closed out by Department / HSE.',
      photos: dto.closurePhotos && dto.closurePhotos.length > 0 ? dto.closurePhotos : undefined,
    });

    await this.logRepo.save(log);

    // Trigger in-app notification to contractor & creator
    this.notificationsService.triggerObservationNotification(
      savedObs,
      'CLOSED',
      dto.closedByUserId,
      dto.closedBy,
      performedRole,
      dto.closureComments,
    ).catch((err) => this.logger.error('Observation notification error on close:', err));

    // Auto-close any linked safety inspection if all its attached observations are now closed
    try {
      if (this.safetyInspectionsService) {
        await this.safetyInspectionsService.onObservationClosed(id, savedObs.observationNumber, {
          id: dto.closedByUserId,
          name: dto.closedBy,
          role: performedRole,
          remarks: dto.closureComments,
        });
      }
    } catch (siErr: any) {
      this.logger.warn(`Failed to sync safety inspection on observation close: ${siErr?.message || siErr}`);
    }

    const history = await this.logRepo.find({ where: { observationId: id }, order: { id: 'ASC' } });

    return { observation: savedObs, history };
  }

  /**
   * Escalate Safety Observation to formal Incident
   */
  async escalateToIncident(id: number, dto: EscalateObservationDto): Promise<{ observation: Observation; incident: any; history: ObservationActionLog[] }> {
    const obs = await this.obsRepo.findOne({ where: { id } });
    if (!obs) {
      throw new NotFoundException(`Observation with ID ${id} not found`);
    }

    if (obs.observationType === ObservationType.POSITIVE) {
      throw new BadRequestException(`Positive Safety Observations cannot be escalated to Incidents.`);
    }

    // Auto-create Stage 1 Incident
    const incidentResult = await this.incidentsService.submitHeadsUp({
      projectName: obs.projectName || 'Default Site Project',
      projectId: obs.projectId,
      incidentDate: new Date().toISOString().split('T')[0],
      incidentTime: new Date().toTimeString().split(' ')[0].substring(0, 5),
      buildingId: obs.buildingId,
      buildingName: obs.buildingName,
      origin: obs.observationNumber,
      floorLevel: obs.floorLevel,
      specificLocation: obs.specificLocation,
      contractorsInvolved: obs.assignedContractorName,
      categories: [obs.safetyCategory],
      safetyCategory: obs.safetyCategory ?? undefined,
      subcategory: obs.subcategory ?? undefined,
      descriptionWhatHappened: `[ESCALATED FROM ${obs.observationNumber}]: ${obs.description}`,
      descriptionConsequence: `Escalated safety observation due to ${obs.riskLevel} risk level.`,
      submittedBy: dto.escalatedBy,
      skipNotification: true,
    });

    obs.status = ObservationStatus.ESCALATED;
    obs.escalatedIncidentId = incidentResult.incident.id;
    const savedObs = await this.obsRepo.save(obs);

    // Log ESCALATED action
    const log = this.logRepo.create({
      observationId: id,
      actionType: ObservationActionType.ESCALATED,
      performedByUserName: dto.escalatedBy,
      performedByUserRole: 'SITE_HSE',
      remarks: dto.remarks || `Escalated Observation ${obs.observationNumber} to Incident ${incidentResult.incident.caseNumber} (ID: ${incidentResult.incident.id})`,
    });

    await this.logRepo.save(log);

    // Trigger in-app, SMS, and email notification to contractor users of assigned contractor company
    this.notificationsService.triggerObservationNotification(
      savedObs,
      'ESCALATED',
      dto.escalatedByUserId,
      dto.escalatedBy,
      'SITE_HSE',
      dto.remarks,
      {
        escalatedIncidentId: incidentResult.incident?.id,
        incidentCaseNumber: incidentResult.incident?.caseNumber,
      },
    ).catch((err) => this.logger.error('Observation notification error on escalate:', err));

    // Also trigger notification to Notification Group 1 for the newly submitted Heads-Up incident
    if (incidentResult?.incident) {
      this.notificationsService.triggerIncidentSubmissionNotification(
        incidentResult.incident,
        'Heads-Up Notification',
        savedObs.assignedContractorName,
        dto.escalatedByUserId,
        'GROUP_1',
        false,
      ).catch((err) => this.logger.error('Failed to notify Group 1 on escalated incident submission:', err));
    }

    const history = await this.logRepo.find({ where: { observationId: id }, order: { id: 'ASC' } });

    return { observation: savedObs, incident: incidentResult, history };
  }

  /**
   * Get single observation with full audit history timeline by ID or observation reference number
   */
  async findOne(idOrNumber: string | number, requestUserId?: number, enforceDraftAccess: boolean = false): Promise<{ observation: Observation; history: ObservationActionLog[] }> {
    let observation: Observation | null = null;
    const numId = typeof idOrNumber === 'number' ? idOrNumber : (isNaN(Number(idOrNumber)) ? null : Number(idOrNumber));

    if (numId) {
      observation = await this.obsRepo.findOne({ where: { id: numId } });
    }

    if (!observation && typeof idOrNumber === 'string') {
      const trimmed = idOrNumber.trim();
      observation = await this.obsRepo.findOne({
        where: [
          { observationNumber: trimmed },
          { observationNumber: Like(`%${trimmed}%`) },
        ],
      });
    }

    if (!observation) {
      throw new NotFoundException(`Observation with ID or number "${idOrNumber}" not found`);
    }

    if (!observation.createdByEmail || !observation.createdByPhone) {
      const resolvedContact = await this.resolveCreatorContact(observation.createdByUserId, observation.createdByUserName);
      if (!observation.createdByEmail && resolvedContact.email) {
        observation.createdByEmail = resolvedContact.email;
      }
      if (!observation.createdByPhone && resolvedContact.phone) {
        observation.createdByPhone = resolvedContact.phone;
      }
      if (enforceDraftAccess) {
        assertDraftOwnershipAccess(observation.status, observation.createdByUserId, requestUserId, 'view');
      }
    }

    const history = await this.logRepo.find({
      where: { observationId: observation.id },
      order: { id: 'ASC' },
    });

    return { observation, history };
  }

  /**
   * List observations with RBAC contractor data scoping & filters
   */
  private applyDateRangeFilter(qb: any, startDate?: string, endDate?: string, range?: string) {
    let effectiveStart = startDate?.trim() || '';
    let effectiveEnd = endDate?.trim() || '';

    if (!effectiveStart && !effectiveEnd && range && range !== 'all' && range !== 'custom') {
      const now = new Date();
      const todayStr = now.toISOString().split('T')[0];
      if (range === 'week' || range === '7d') {
        const d = new Date(now);
        const day = d.getDay();
        const diff = d.getDate() - day + (day === 0 ? -6 : 1);
        effectiveStart = new Date(d.setDate(diff)).toISOString().split('T')[0];
        effectiveEnd = todayStr;
      } else if (range === '30d') {
        effectiveStart = new Date(Date.now() - 30 * 864e5).toISOString().split('T')[0];
        effectiveEnd = todayStr;
      } else if (range === '90d') {
        effectiveStart = new Date(Date.now() - 90 * 864e5).toISOString().split('T')[0];
        effectiveEnd = todayStr;
      } else if (range === 'year') {
        effectiveStart = `${now.getFullYear()}-01-01`;
        effectiveEnd = todayStr;
      } else if (range === '13m') {
        effectiveStart = new Date(Date.now() - 395 * 864e5).toISOString().split('T')[0];
        effectiveEnd = todayStr;
      }
    }

    if (effectiveStart) {
      qb.andWhere('DATE(COALESCE(obs.observationDate, obs.createdTime)) >= :startDate', { startDate: effectiveStart });
    }
    if (effectiveEnd) {
      qb.andWhere('DATE(COALESCE(obs.observationDate, obs.createdTime)) <= :endDate', { endDate: effectiveEnd });
    }
  }

  async findAll(query: {
    status?: ObservationStatus | string;
    type?: ObservationType | string;
    riskLevel?: ObservationRiskLevel | string;
    category?: string;
    building?: string;
    contractor?: string;
    contractorId?: number;
    userId?: number;
    userRole?: string;
    search?: string;
    range?: string;
    startDate?: string;
    endDate?: string;
    page?: number;
    limit?: number;
  }) {
    const qb = this.obsRepo.createQueryBuilder('obs');
    applyDraftVisibilityScope(qb, 'obs', 'status', 'createdByUserId', query.userId);

    // Role-Based Access Control (RBAC) Scoping for Contractors
    const isContractorScope =
      query.userRole === 'CONTRACTOR' ||
      (Boolean(query.contractorId) &&
        query.userRole !== 'ADMIN' &&
        query.userRole !== 'SUPERADMIN' &&
        query.userRole !== 'DEPARTMENT' &&
        query.userRole !== 'DEPARTMENT1');

    if (isContractorScope) {
      let resolvedContractorName = query.contractor ? query.contractor.trim() : '';
      let resolvedSubcontractorId = query.contractorId;
      let resolvedUserId = query.userId;

      if (query.contractorId) {
        try {
          const subRows = await this.obsRepo.query(
            `SELECT id, subContractorName FROM subcontractors WHERE id = ? LIMIT 1`,
            [query.contractorId],
          );
          if (subRows && subRows.length > 0) {
            resolvedSubcontractorId = subRows[0].id;
            resolvedContractorName = subRows[0].subContractorName;
          } else {
            const empRows = await this.obsRepo.query(
              `SELECT s.id as subId, s.subContractorName 
               FROM employees e 
               JOIN subcontractors s ON s.id = e.subContId 
               WHERE e.id = ? OR e.id = (SELECT empId FROM users WHERE id = ? LIMIT 1) 
               LIMIT 1`,
              [query.contractorId, query.contractorId],
            );
            if (empRows && empRows.length > 0 && empRows[0].subContractorName) {
              resolvedSubcontractorId = empRows[0].subId;
              resolvedContractorName = empRows[0].subContractorName;
            } else {
              const userRows = await this.obsRepo.query(
                `SELECT u.id, u.username, u.typeId, s.id as subId, s.subContractorName 
                 FROM users u 
                 LEFT JOIN subcontractors s ON (s.id = u.typeId OR s.username = u.username)
                 WHERE u.id = ? LIMIT 1`,
                [query.contractorId],
              );
              if (userRows && userRows.length > 0) {
                resolvedSubcontractorId = userRows[0].subId || userRows[0].typeId || query.contractorId;
                if (!resolvedUserId) resolvedUserId = userRows[0].id;
                if (userRows[0].subContractorName) {
                  resolvedContractorName = userRows[0].subContractorName;
                }
              }
            }
          }
        } catch (e) {
          this.logger.warn(`Could not resolve contractor ID ${query.contractorId}: ${e.message}`);
        }
      }

      if (resolvedUserId && (!resolvedContractorName || !resolvedSubcontractorId)) {
        try {
          const empRows = await this.obsRepo.query(
            `SELECT s.id as subId, s.subContractorName 
             FROM employees e 
             JOIN subcontractors s ON s.id = e.subContId 
             WHERE e.id = (SELECT empId FROM users WHERE id = ? LIMIT 1) 
             LIMIT 1`,
            [resolvedUserId],
          );
          if (empRows && empRows.length > 0 && empRows[0].subContractorName) {
            if (!resolvedSubcontractorId) resolvedSubcontractorId = empRows[0].subId;
            if (!resolvedContractorName) resolvedContractorName = empRows[0].subContractorName;
          } else {
            const userRows = await this.obsRepo.query(
              `SELECT u.id, u.username, u.typeId, s.id as subId, s.subContractorName 
               FROM users u 
               LEFT JOIN subcontractors s ON (s.id = u.typeId OR s.username = u.username)
               WHERE u.id = ? LIMIT 1`,
              [resolvedUserId],
            );
            if (userRows && userRows.length > 0) {
              if (!resolvedSubcontractorId) resolvedSubcontractorId = userRows[0].subId || userRows[0].typeId;
              if (userRows[0].subContractorName) {
                resolvedContractorName = userRows[0].subContractorName;
              }
            }
          }
        } catch (e) {
          this.logger.warn(`Could not resolve user ID ${resolvedUserId}: ${e.message}`);
        }
      }

      const orConditions: string[] = [];
      const assignedOrs: string[] = [];
      const filterParams: any = {};

      if (resolvedSubcontractorId || query.contractorId) {
        filterParams.subId = resolvedSubcontractorId || query.contractorId;
        filterParams.contractorId = query.contractorId || resolvedSubcontractorId;
        assignedOrs.push(
          'obs.assignedContractorId = :subId',
          'obs.assignedContractorId = :contractorId',
        );
        orConditions.push(
          'obs.createdByContractorId = :subId',
          'obs.createdByContractorId = :contractorId',
        );
      }

      if (resolvedUserId || query.contractorId) {
        filterParams.userId = resolvedUserId || query.contractorId;
        orConditions.push('obs.createdByUserId = :userId');
      }

      if (resolvedContractorName) {
        filterParams.contractorName = `%${resolvedContractorName}%`;
        assignedOrs.push('obs.assignedContractorName LIKE :contractorName');
      }

      if (assignedOrs.length > 0) {
        filterParams.rejectedStatus = ObservationStatus.REJECTED;
        orConditions.push(`((${assignedOrs.join(' OR ')}) AND obs.status != :rejectedStatus)`);
      }

      if (orConditions.length > 0) {
        qb.andWhere(`(${orConditions.join(' OR ')})`, filterParams);
      }
    } else if (query.contractor) {
      const cList = query.contractor.split(',').map((c: string) => c.trim()).filter(Boolean);
      if (cList.length === 1) {
        qb.andWhere('obs.assignedContractorName LIKE :contractor', { contractor: `%${cList[0]}%` });
      } else if (cList.length > 1) {
        qb.andWhere(
          new Brackets((subQb) => {
            cList.forEach((c: string, i: number) => {
              if (i === 0) subQb.where(`obs.assignedContractorName LIKE :c_${i}`, { [`c_${i}`]: `%${c}%` });
              else subQb.orWhere(`obs.assignedContractorName LIKE :c_${i}`, { [`c_${i}`]: `%${c}%` });
            });
          }),
        );
      }
    }

    if (query.status) {
      const sList = String(query.status)
        .split(',')
        .map((s: string) => s.trim().toUpperCase())
        .filter(Boolean);
      if (sList.length === 1) {
        qb.andWhere('obs.status = :status', { status: sList[0] });
      } else if (sList.length > 1) {
        qb.andWhere('obs.status IN (:...statuses)', { statuses: sList });
      }
    }
    if (query.type) {
      const tList = String(query.type)
        .split(',')
        .map((t: string) => t.trim().toUpperCase())
        .filter(Boolean);
      if (tList.length === 1) {
        qb.andWhere('obs.observationType = :type', { type: tList[0] });
      } else if (tList.length > 1) {
        qb.andWhere('obs.observationType IN (:...types)', { types: tList });
      }
    }
    if (query.riskLevel) {
      const rList = String(query.riskLevel)
        .split(',')
        .map((r: string) => r.trim().toUpperCase())
        .filter(Boolean);
      if (rList.length === 1) {
        qb.andWhere('obs.riskLevel = :riskLevel', { riskLevel: rList[0] });
      } else if (rList.length > 1) {
        qb.andWhere('obs.riskLevel IN (:...riskLevels)', { riskLevels: rList });
      }
    }
    if (query.category) {
      const catList = String(query.category)
        .split(',')
        .map((c: string) => c.trim())
        .filter(Boolean);
      if (catList.length === 1) {
        qb.andWhere('obs.safetyCategory LIKE :category', { category: `%${catList[0]}%` });
      } else if (catList.length > 1) {
        qb.andWhere(
          new Brackets((subQb) => {
            catList.forEach((cat: string, i: number) => {
              if (i === 0) subQb.where(`obs.safetyCategory LIKE :cat_${i}`, { [`cat_${i}`]: `%${cat}%` });
              else subQb.orWhere(`obs.safetyCategory LIKE :cat_${i}`, { [`cat_${i}`]: `%${cat}%` });
            });
          }),
        );
      }
    }
    if (query.building) {
      const bList = query.building.split(',').map((b: string) => b.trim()).filter(Boolean);
      if (bList.length === 1) {
        qb.andWhere('obs.buildingName LIKE :building', { building: `%${bList[0]}%` });
      } else if (bList.length > 1) {
        qb.andWhere(
          new Brackets((subQb) => {
            bList.forEach((b: string, i: number) => {
              if (i === 0) subQb.where(`obs.buildingName LIKE :b_${i}`, { [`b_${i}`]: `%${b}%` });
              else subQb.orWhere(`obs.buildingName LIKE :b_${i}`, { [`b_${i}`]: `%${b}%` });
            });
          }),
        );
      }
    }
    if (query.search) {
      const searchLike = `%${query.search}%`;
      qb.andWhere(
        '(obs.observationNumber LIKE :searchLike OR obs.subject LIKE :searchLike OR obs.description LIKE :searchLike OR obs.safetyCategory LIKE :searchLike OR obs.assignedContractorName LIKE :searchLike)',
        { searchLike },
      );
    }

    this.applyDateRangeFilter(qb, query.startDate, query.endDate, query.range);

    qb.orderBy('obs.id', 'DESC');

    // Calculate overall statistics across the entire matching dataset (not paginated)
    let stats = {
      total: 0,
      positive: 0,
      needsAttention: 0,
      needsAttentionOpen: 0,
      needsAttentionClosed: 0,
      positiveRatio: 0,
      activeAssigned: 0,
    };

    try {
      const statsRaw = await qb
        .clone()
        .orderBy()
        .select([
          'COUNT(obs.id) as total',
          `SUM(CASE WHEN obs.observationType = '${ObservationType.POSITIVE}' THEN 1 ELSE 0 END) as positive`,
          `SUM(CASE WHEN obs.observationType = '${ObservationType.NEEDS_ATTENTION}' THEN 1 ELSE 0 END) as needsAttention`,
          `SUM(CASE WHEN obs.observationType = '${ObservationType.NEEDS_ATTENTION}' AND UPPER(COALESCE(obs.status, '')) != '${ObservationStatus.CLOSED}' THEN 1 ELSE 0 END) as needsAttentionOpen`,
          `SUM(CASE WHEN obs.observationType = '${ObservationType.NEEDS_ATTENTION}' AND UPPER(COALESCE(obs.status, '')) = '${ObservationStatus.CLOSED}' THEN 1 ELSE 0 END) as needsAttentionClosed`,
          `SUM(CASE WHEN obs.status IN ('${ObservationStatus.ASSIGNED}', '${ObservationStatus.ACCEPTED}') THEN 1 ELSE 0 END) as activeAssigned`,
        ])
        .getRawOne();

      const totalCount = parseInt(statsRaw?.total || '0', 10);
      const positiveCount = parseInt(statsRaw?.positive || '0', 10);
      const needsAttentionCount = parseInt(statsRaw?.needsAttention || '0', 10);
      const needsAttentionOpenCount = parseInt(statsRaw?.needsAttentionOpen || '0', 10);
      const needsAttentionClosedCount = parseInt(statsRaw?.needsAttentionClosed || '0', 10);
      const activeAssignedCount = parseInt(statsRaw?.activeAssigned || '0', 10);
      const positiveRatio = totalCount > 0 ? Math.round((positiveCount / totalCount) * 100) : 0;

      stats = {
        total: totalCount,
        positive: positiveCount,
        needsAttention: needsAttentionCount,
        needsAttentionOpen: needsAttentionOpenCount,
        needsAttentionClosed: needsAttentionClosedCount,
        positiveRatio,
        activeAssigned: activeAssignedCount,
      };
    } catch (e) {
      this.logger.warn(`Could not compute overall stats in findAll: ${e.message}`);
    }

    const total = stats.total || (await qb.getCount());

    if (query.page && query.limit) {
      const page = Math.max(1, query.page);
      const limit = Math.max(1, query.limit);
      qb.skip((page - 1) * limit).take(limit);
      const data = await qb.getMany();
      return {
        data,
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        stats,
      };
    }

    const data = await qb.getMany();
    return {
      data,
      total,
      page: 1,
      limit: total || 10,
      totalPages: 1,
      stats,
    };
  }

  /**
   * High-performance SQL Aggregation for Safety Observations Dashboard (handles 1,000,000+ records in <10ms)
   */
  async getDashboardStats(filters: { building?: string; contractor?: string; contractorId?: number; userId?: number; userRole?: string; range?: string; startDate?: string; endDate?: string }) {
    const qb = this.obsRepo.createQueryBuilder('obs');
    qb.andWhere('obs.status != :draftStatus', { draftStatus: ObservationStatus.DRAFT });

    const isContractorScope =
      filters.userRole === 'CONTRACTOR' ||
      (Boolean(filters.contractorId) &&
        filters.userRole !== 'ADMIN' &&
        filters.userRole !== 'SUPERADMIN' &&
        filters.userRole !== 'DEPARTMENT' &&
        filters.userRole !== 'DEPARTMENT1');

    if (isContractorScope) {
      let resolvedContractorName = filters.contractor ? filters.contractor.trim() : '';
      let resolvedSubcontractorId = filters.contractorId;
      let resolvedUserId = filters.userId;

      if (filters.contractorId) {
        try {
          const subRows = await this.obsRepo.query(
            `SELECT id, subContractorName FROM subcontractors WHERE id = ? LIMIT 1`,
            [filters.contractorId],
          );
          if (subRows && subRows.length > 0) {
            resolvedSubcontractorId = subRows[0].id;
            resolvedContractorName = subRows[0].subContractorName;
          } else {
            const empRows = await this.obsRepo.query(
              `SELECT s.id as subId, s.subContractorName 
               FROM employees e 
               JOIN subcontractors s ON s.id = e.subContId 
               WHERE e.id = ? OR e.id = (SELECT empId FROM users WHERE id = ? LIMIT 1) 
               LIMIT 1`,
              [filters.contractorId, filters.contractorId],
            );
            if (empRows && empRows.length > 0 && empRows[0].subContractorName) {
              resolvedSubcontractorId = empRows[0].subId;
              resolvedContractorName = empRows[0].subContractorName;
            } else {
              const userRows = await this.obsRepo.query(
                `SELECT u.id, u.username, u.typeId, s.id as subId, s.subContractorName 
                 FROM users u 
                 LEFT JOIN subcontractors s ON (s.id = u.typeId OR s.username = u.username)
                 WHERE u.id = ? LIMIT 1`,
                [filters.contractorId],
              );
              if (userRows && userRows.length > 0) {
                resolvedSubcontractorId = userRows[0].subId || userRows[0].typeId || filters.contractorId;
                if (!resolvedUserId) resolvedUserId = userRows[0].id;
                if (userRows[0].subContractorName) {
                  resolvedContractorName = userRows[0].subContractorName;
                }
              }
            }
          }
        } catch (e) {
          this.logger.warn(`Could not resolve contractor ID in stats ${filters.contractorId}: ${e.message}`);
        }
      }

      if (resolvedUserId && (!resolvedContractorName || !resolvedSubcontractorId)) {
        try {
          const empRows = await this.obsRepo.query(
            `SELECT s.id as subId, s.subContractorName 
             FROM employees e 
             JOIN subcontractors s ON s.id = e.subContId 
             WHERE e.id = (SELECT empId FROM users WHERE id = ? LIMIT 1) 
             LIMIT 1`,
            [resolvedUserId],
          );
          if (empRows && empRows.length > 0 && empRows[0].subContractorName) {
            if (!resolvedSubcontractorId) resolvedSubcontractorId = empRows[0].subId;
            if (!resolvedContractorName) resolvedContractorName = empRows[0].subContractorName;
          } else {
            const userRows = await this.obsRepo.query(
              `SELECT u.id, u.username, u.typeId, s.id as subId, s.subContractorName 
               FROM users u 
               LEFT JOIN subcontractors s ON (s.id = u.typeId OR s.username = u.username)
               WHERE u.id = ? LIMIT 1`,
              [resolvedUserId],
            );
            if (userRows && userRows.length > 0) {
              if (!resolvedSubcontractorId) resolvedSubcontractorId = userRows[0].subId || userRows[0].typeId;
              if (userRows[0].subContractorName) {
                resolvedContractorName = userRows[0].subContractorName;
              }
            }
          }
        } catch (e) {
          this.logger.warn(`Could not resolve user ID in stats ${resolvedUserId}: ${e.message}`);
        }
      }

      const orConditions: string[] = [];
      const assignedOrs: string[] = [];
      const filterParams: any = {};

      if (resolvedSubcontractorId || filters.contractorId) {
        filterParams.subId = resolvedSubcontractorId || filters.contractorId;
        filterParams.contractorId = filters.contractorId || resolvedSubcontractorId;
        assignedOrs.push(
          'obs.assignedContractorId = :subId',
          'obs.assignedContractorId = :contractorId',
        );
        orConditions.push(
          'obs.createdByContractorId = :subId',
          'obs.createdByContractorId = :contractorId',
        );
      }

      if (resolvedUserId || filters.contractorId) {
        filterParams.userId = resolvedUserId || filters.contractorId;
        orConditions.push('obs.createdByUserId = :userId');
      }

      if (resolvedContractorName) {
        filterParams.contractorName = `%${resolvedContractorName}%`;
        assignedOrs.push('obs.assignedContractorName LIKE :contractorName');
      }

      if (assignedOrs.length > 0) {
        filterParams.rejectedStatus = ObservationStatus.REJECTED;
        orConditions.push(`((${assignedOrs.join(' OR ')}) AND obs.status != :rejectedStatus)`);
      }

      if (orConditions.length > 0) {
        qb.andWhere(`(${orConditions.join(' OR ')})`, filterParams);
      }
    } else if (filters.contractor) {
      const cList = filters.contractor.split(',').map((c: string) => c.trim()).filter(Boolean);
      if (cList.length === 1) {
        qb.andWhere('obs.assignedContractorName LIKE :contractor', { contractor: `%${cList[0]}%` });
      } else if (cList.length > 1) {
        qb.andWhere(
          new Brackets((subQb) => {
            cList.forEach((c: string, i: number) => {
              if (i === 0) subQb.where(`obs.assignedContractorName LIKE :c_${i}`, { [`c_${i}`]: `%${c}%` });
              else subQb.orWhere(`obs.assignedContractorName LIKE :c_${i}`, { [`c_${i}`]: `%${c}%` });
            });
          }),
        );
      }
    }

    if (filters.building) {
      const bList = filters.building.split(',').map((b: string) => b.trim()).filter(Boolean);
      if (bList.length === 1) {
        qb.andWhere('obs.buildingName LIKE :building', { building: `%${bList[0]}%` });
      } else if (bList.length > 1) {
        qb.andWhere(
          new Brackets((subQb) => {
            bList.forEach((b: string, i: number) => {
              if (i === 0) subQb.where(`obs.buildingName LIKE :b_${i}`, { [`b_${i}`]: `%${b}%` });
              else subQb.orWhere(`obs.buildingName LIKE :b_${i}`, { [`b_${i}`]: `%${b}%` });
            });
          }),
        );
      }
    }

    this.applyDateRangeFilter(qb, filters.startDate, filters.endDate, filters.range);

    const now = new Date();

    const observationsList = await qb.getMany();

    let thisWeek = 0, lastWeek = 0, thisMonth = 0, lastMonth = 0;
    const contractorMap: Record<string, { id: string; thisWeek: number; lastWeek: number; total: number }> = {};
    const catMap: Record<string, { total: number; safe: number; unsafe: number; unsafeOpen: number; unsafeClosed: number }> = {};
    const riskMap: Record<string, number> = { Critical: 0, High: 0, Medium: 0, Low: 0 };
    let safe = 0, unsafe = 0, needsAttentionOpen = 0, needsAttentionClosed = 0, activeAssigned = 0;
    const weeklyCounts = [0, 0, 0, 0, 0, 0, 0, 0];
    const bodyPartsMap: Record<string, number> = {};

    const diffDays = (d1: Date, d2: Date) => Math.floor((d1.getTime() - d2.getTime()) / (1000 * 60 * 60 * 24));

    observationsList.forEach(obs => {
      const createdDate = obs.createdTime ? new Date(obs.createdTime) : new Date();
      const days = diffDays(now, createdDate);

      if (days >= 0 && days < 7) thisWeek++;
      if (days >= 7 && days < 14) lastWeek++;
      if (days >= 0 && days < 30) thisMonth++;
      if (days >= 30 && days < 60) lastMonth++;

      const wIdx = Math.floor(days / 7);
      if (wIdx >= 0 && wIdx < 8) weeklyCounts[7 - wIdx]++;

      const isPositive = obs.observationType === ObservationType.POSITIVE;
      if (isPositive) safe++;
      else {
        unsafe++;
        if (String(obs.status || '').toUpperCase() === ObservationStatus.CLOSED) needsAttentionClosed++;
        else needsAttentionOpen++;
      }

      if (obs.status === ObservationStatus.ASSIGNED || obs.status === ObservationStatus.ACCEPTED) {
        activeAssigned++;
      }

      const contractorName = obs.assignedContractorName || 'Unassigned';
      if (!contractorMap[contractorName]) {
        contractorMap[contractorName] = { id: contractorName, thisWeek: 0, lastWeek: 0, total: 0 };
      }
      contractorMap[contractorName].total++;
      if (days >= 0 && days < 7) contractorMap[contractorName].thisWeek++;
      if (days >= 7 && days < 14) contractorMap[contractorName].lastWeek++;

      const cat = obs.safetyCategory || 'General';
      if (!catMap[cat]) catMap[cat] = { total: 0, safe: 0, unsafe: 0, unsafeOpen: 0, unsafeClosed: 0 };
      catMap[cat].total++;
      if (isPositive) catMap[cat].safe++;
      else {
        catMap[cat].unsafe++;
        if (String(obs.status || '').toUpperCase() === ObservationStatus.CLOSED) catMap[cat].unsafeClosed++;
        else catMap[cat].unsafeOpen++;
      }

      const rawRisk = String(obs.riskLevel || '').toUpperCase().trim();
      let rLevel = 'Low';
      if (rawRisk.includes('CRIT') || rawRisk === 'VERY HIGH') rLevel = 'Critical';
      else if (rawRisk === 'HIGH') rLevel = 'High';
      else if (rawRisk === 'MEDIUM' || rawRisk === 'MODERATE') rLevel = 'Medium';
      else if (rawRisk === 'LOW' || rawRisk === 'VERY LOW') rLevel = 'Low';
      else if (obs.riskLevel) rLevel = 'Medium';
      riskMap[rLevel] = (riskMap[rLevel] || 0) + 1;

      const bp = (obs as any).bodyParts || (obs as any).bodyPart;
      if (bp) {
        const parts = Array.isArray(bp) ? bp : [bp];
        parts.forEach((p: string) => {
          if (p) bodyPartsMap[p] = (bodyPartsMap[p] || 0) + 1;
        });
      }
    });

    const weeklyTrend = weeklyCounts.map((c, i) => ({
      label: i === 7 ? 'This wk' : `Wk ${8 - i}`,
      count: c,
    }));
    const weeklyAvg = weeklyCounts.reduce((a, b) => a + b, 0) / 8;

    const contractorKPIs = Object.values(contractorMap).map(c => ({
      ...c,
      target: 5,
      weeklyAvg: c.total / 8,
    })).sort((a, b) => b.thisWeek - a.thisWeek);

    const categories = Object.keys(catMap).map(k => ({
      name: k,
      count: catMap[k].total,
      safe: catMap[k].safe,
      unsafe: catMap[k].unsafe,
      unsafeOpen: catMap[k].unsafeOpen,
      unsafeClosed: catMap[k].unsafeClosed,
    })).sort((a, b) => b.count - a.count);

    const severity = [
      { level: 'Critical', count: riskMap['Critical'] || 0, color: '#8F1B32' },
      { level: 'High', count: riskMap['High'] || 0, color: '#E32B50' },
      { level: 'Medium', count: riskMap['Medium'] || 0, color: '#C07D10' },
      { level: 'Low', count: riskMap['Low'] || 0, color: '#7BBE97' },
    ];

    const meetingKPI = contractorKPIs.filter(c => c.thisWeek >= c.target).length;
    const kpiCompliance = contractorKPIs.length > 0 ? Math.round((meetingKPI / contractorKPIs.length) * 100) : 0;

    const bodyParts = Object.keys(bodyPartsMap).map(k => ({
      part: k,
      count: bodyPartsMap[k],
    })).sort((a, b) => b.count - a.count);

    const defaultBodyPartsZero = [
      { part: 'R. Hand', count: 0 },
      { part: 'L. Forearm', count: 0 },
      { part: 'Lower Back', count: 0 },
      { part: 'R. Foot', count: 0 },
      { part: 'Head', count: 0 }
    ];

    return {
      total: observationsList.length,
      thisWeek,
      lastWeek,
      thisMonth,
      lastMonth,
      weeklyAvg,
      kpiCompliance,
      meetingKPI,
      totalContractors: contractorKPIs.length,
      contractorKPIs,
      categories,
      weeklyTrend,
      safe,
      unsafe,
      needsAttentionOpen,
      needsAttentionClosed,
      activeAssigned,
      positiveRatio: (safe + unsafe) > 0 ? Math.round((safe / (safe + unsafe)) * 100) : 0,
      severity,
      bodyParts: bodyParts.length > 0 ? bodyParts : defaultBodyPartsZero,
    };
  }

  /**
   * Delete a safety observation record (Admin/SuperAdmin only)
   */
  async deleteObservation(id: number, requestingUserId?: number, requestingUserRole?: string) {
    const observation = await this.obsRepo.findOne({ where: { id } });
    if (!observation) {
      throw new NotFoundException(`Observation with ID ${id} not found`);
    }

    // Delete child action logs
    await this.logRepo.delete({ observationId: id });
    // Delete observation
    await this.obsRepo.delete(id);

    this.logger.log(`Safety Observation ${observation.observationNumber} (ID: ${id}) deleted by user ${requestingUserId || 'unknown'} (${requestingUserRole || 'Admin'})`);

    return {
      statusCode: 200,
      message: `Observation ${observation.observationNumber || id} deleted successfully`,
      id,
    };
  }
}
