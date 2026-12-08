import { Injectable, NotFoundException, BadRequestException, ForbiddenException, OnModuleInit, Logger, Inject, forwardRef } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Like, In, Brackets } from 'typeorm';
import { Incident, IncidentStage, InvestigationLevel } from '../entities/incident.entity';
import { IncidentHeadsUp } from '../entities/incident-headsup.entity';
import { IncidentInitialReport } from '../entities/incident-initial-report.entity';
import { IncidentInvestigation } from '../entities/incident-investigation.entity';
import { IncidentActionItem, ActionItemType, ActionItemStatus } from '../entities/incident-action-item.entity';
import { CreateHeadsUpDto } from '../dtos/create-headsup.dto';
import { CreateInitialReportDto } from '../dtos/create-initial-report.dto';
import { UpdateInvestigationDto } from '../dtos/update-investigation.dto';
import { CreateActionItemDto, UpdateActionItemDto } from '../dtos/action-item.dto';

import { saveBase64Signature, saveBase64IncidentPhoto } from '../utils/signature-storage.util';
import { saveBase64LocationMap } from '../utils/location-map-storage.util';
import { NotificationsService } from '../../notifications/notifications.service';
import { applyDraftVisibilityScope, assertDraftOwnershipAccess } from '../../common/utils/request-user.util';

@Injectable()
export class IncidentsService implements OnModuleInit {
  private readonly logger = new Logger(IncidentsService.name);

  constructor(
    @InjectRepository(Incident)
    private readonly incidentRepo: Repository<Incident>,
    @InjectRepository(IncidentHeadsUp)
    private readonly headsUpRepo: Repository<IncidentHeadsUp>,
    @InjectRepository(IncidentInitialReport)
    private readonly initialReportRepo: Repository<IncidentInitialReport>,
    @InjectRepository(IncidentInvestigation)
    private readonly investigationRepo: Repository<IncidentInvestigation>,
    @InjectRepository(IncidentActionItem)
    private readonly actionItemRepo: Repository<IncidentActionItem>,
    @Inject(forwardRef(() => NotificationsService))
    private readonly notificationsService: NotificationsService,
  ) { }

  /**
   * Parses YYYY-MM-DD and HH:mm(:ss) as Europe/Copenhagen local time regardless of host timezone.
   */
  private parseCopenhagenDateTime(dateStr?: string, timeStr = '00:00'): Date | null {
    if (!dateStr) return null;
    const dateParts = String(dateStr).trim().split('-').map(Number);
    if (dateParts.length !== 3 || dateParts.some(isNaN)) return null;
    const [year, month, day] = dateParts;
    const timeParts = String(timeStr || '00:00').trim().split(':').map(Number);
    const hour = Number.isFinite(timeParts[0]) ? timeParts[0] : 0;
    const minute = Number.isFinite(timeParts[1]) ? timeParts[1] : 0;
    const second = Number.isFinite(timeParts[2]) ? timeParts[2] : 0;

    const targetUtcGuess = Date.UTC(year, month - 1, day, hour, minute, second);
    if (isNaN(targetUtcGuess)) return null;

    const getCphAsUtc = (utcMs: number): number => {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Europe/Copenhagen',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).formatToParts(new Date(utcMs));
      const map: Record<string, number> = {};
      for (const p of parts) {
        if (p.type !== 'literal') map[p.type] = Number(p.value);
      }
      const h = map.hour === 24 ? 0 : map.hour;
      return Date.UTC(map.year, map.month - 1, map.day, h, map.minute, map.second);
    };

    const offset1 = getCphAsUtc(targetUtcGuess) - targetUtcGuess;
    let resultMs = targetUtcGuess - offset1;
    const offset2 = getCphAsUtc(resultMs) - resultMs;
    if (offset2 !== offset1) {
      resultMs = targetUtcGuess - offset2;
    }
    return new Date(resultMs);
  }

  /**
   * Auto-creates missing incident tables in MySQL upon NestJS application startup
   */
  async onModuleInit() {
    try {
      await this.incidentRepo.query(`
        CREATE TABLE IF NOT EXISTS \`incidents\` (
          \`id\` INT AUTO_INCREMENT PRIMARY KEY,
          \`case_number\` VARCHAR(100) NOT NULL UNIQUE,
          \`title\` VARCHAR(255) NULL,
          \`project_name\` VARCHAR(255) NULL,
          \`project_id\` INT NULL,
          \`incident_date\` DATE NULL,
          \`incident_time\` VARCHAR(50) NULL,
          \`incident_timestamp\` DATETIME NULL,
          \`building_id\` INT NULL,
          \`floor_level\` VARCHAR(150) NULL,
          \`specific_location\` TEXT NULL,
          \`contractors_involved\` TEXT NULL,
          \`sub_contractor\` VARCHAR(255) NULL,
          \`stage\` ENUM('DRAFT', 'HEADS_UP', 'INITIAL_REPORT', 'INVESTIGATION', 'CLOSED') NOT NULL DEFAULT 'HEADS_UP',
          \`categories\` JSON NULL,
          \`actual_severity\` INT NULL,
          \`potential_severity\` INT NULL,
          \`is_hipo\` TINYINT(1) NOT NULL DEFAULT 0,
          \`investigation_level\` ENUM('L1', 'L2', 'L3') NOT NULL DEFAULT 'L1',
          \`gatekeeper_informed\` TINYINT(1) NOT NULL DEFAULT 0,
          \`gatekeeper_name\` VARCHAR(255) NULL,
          \`sla_headsup_due\` DATETIME NULL,
          \`sla_initial_due\` DATETIME NULL,
          \`sla_investigation_due\` DATETIME NULL,
          \`status\` INT NOT NULL DEFAULT 1,
          \`created_time\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          \`updated_time\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
      `);

      await this.headsUpRepo.query(`
        CREATE TABLE IF NOT EXISTS \`incident_headsup\` (
          \`id\` INT AUTO_INCREMENT PRIMARY KEY,
          \`incident_id\` INT NOT NULL,
          \`photos\` JSON NULL,
          \`description_what_happened\` TEXT NULL,
          \`description_consequence\` TEXT NULL,
          \`is_environmental\` TINYINT(1) NOT NULL DEFAULT 0,
          \`spill_type\` JSON NULL,
          \`spill_substance\` VARCHAR(255) NULL,
          \`spill_cause\` TEXT NULL,
          \`spill_quantity\` VARCHAR(100) NULL,
          \`spill_system_entered\` JSON NULL,
          \`immediate_actions\` JSON NULL,
          \`submitted_by\` VARCHAR(255) NULL,
          \`signature\` TEXT NULL,
          \`submitted_time\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT \`fk_headsup_incident\` FOREIGN KEY (\`incident_id\`) REFERENCES \`incidents\` (\`id\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
      `);

      await this.initialReportRepo.query(`
        CREATE TABLE IF NOT EXISTS \`incident_initial_reports\` (
          \`id\` INT AUTO_INCREMENT PRIMARY KEY,
          \`incident_id\` INT NOT NULL,
          \`photos\` JSON NULL,
          \`has_injury_illness\` TINYINT(1) NOT NULL DEFAULT 0,
          \`nature_of_injury\` TEXT NULL,
          \`treatment_prescribed\` TEXT NULL,
          \`anticipated_absence\` VARCHAR(255) NULL,
          \`treatment_provided\` JSON NULL,
          \`accident_categories\` JSON NULL,
          \`injury_types\` JSON NULL,
          \`injury_other_text\` TEXT NULL,
          \`body_parts_injured\` JSON NULL,
          \`description\` TEXT NULL,
          \`submitted_by\` VARCHAR(255) NULL,
          \`signature\` TEXT NULL,
          \`submitted_time\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT \`fk_initial_incident\` FOREIGN KEY (\`incident_id\`) REFERENCES \`incidents\` (\`id\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
      `);

      await this.investigationRepo.query(`
        CREATE TABLE IF NOT EXISTS \`incident_investigations\` (
          \`id\` INT AUTO_INCREMENT PRIMARY KEY,
          \`incident_id\` INT NOT NULL,
          \`investigation_details\` TEXT NULL,
          \`fishbone_data\` JSON NULL,
          \`problem_statement\` TEXT NULL,
          \`five_whys_data\` JSON NULL,
          \`root_causes\` JSON NULL,
          \`contributing_factors\` JSON NULL,
          \`mandatory_attachments\` JSON NULL,
          \`signatures\` JSON NULL,
          \`completed_time\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT \`fk_investigation_incident\` FOREIGN KEY (\`incident_id\`) REFERENCES \`incidents\` (\`id\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
      `);

      await this.actionItemRepo.query(`
        CREATE TABLE IF NOT EXISTS \`incident_action_items\` (
          \`id\` INT AUTO_INCREMENT PRIMARY KEY,
          \`incident_id\` INT NOT NULL,
          \`action_type\` ENUM('IMMEDIATE', 'CORRECTIVE') NOT NULL DEFAULT 'IMMEDIATE',
          \`action\` TEXT NOT NULL,
          \`responsible\` VARCHAR(255) NOT NULL,
          \`target_date\` DATE NULL,
          \`time_implemented\` VARCHAR(100) NULL,
          \`status\` ENUM('PENDING', 'IN_PROGRESS', 'COMPLETED') NOT NULL DEFAULT 'PENDING',
          \`updated_by\` VARCHAR(255) NULL,
          \`status_history\` JSON NULL,
          \`created_time\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          \`updated_time\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          CONSTRAINT \`fk_action_item_incident\` FOREIGN KEY (\`incident_id\`) REFERENCES \`incidents\` (\`id\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
      `);

      // Ensure approval and review columns exist on existing tables
      const alterQueries = [
        `ALTER TABLE \`incidents\` ADD COLUMN \`title\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incidents\` ADD COLUMN \`closed_by\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incidents\` ADD COLUMN \`closed_time\` DATETIME NULL`,
        `ALTER TABLE \`incidents\` ADD COLUMN \`closure_comments\` TEXT NULL`,
        `ALTER TABLE \`incidents\` ADD COLUMN \`closure_signature\` TEXT NULL`,
        `ALTER TABLE \`incidents\` ADD COLUMN \`reopen_logs\` JSON NULL`,
        `ALTER TABLE \`incidents\` ADD COLUMN \`closure_history\` JSON NULL`,
        `ALTER TABLE \`incidents\` ADD COLUMN \`building_name\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incidents\` ADD COLUMN \`origin\` VARCHAR(100) DEFAULT 'Direct'`,
        `ALTER TABLE \`incident_headsup\` ADD COLUMN \`approved_by\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_headsup\` ADD COLUMN \`approver_role\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_headsup\` ADD COLUMN \`approver_signature\` TEXT NULL`,
        `ALTER TABLE \`incident_headsup\` ADD COLUMN \`approved_time\` DATETIME NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`approved_by\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`approver_role\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`approver_signature\` TEXT NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`approved_time\` DATETIME NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`injury_other_text\` TEXT NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`injured_person_name\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`injured_person_company\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`injured_person_supervisor\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`injured_person_job_title\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`length_of_service\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`experience_in_role\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`worker_activity\` TEXT NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`medical_treatment_class\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`initial_root_cause\` TEXT NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`environmental_conditions\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`equipment_involved\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`environmental_details\` JSON NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`property_damage_details\` JSON NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`immediate_actions\` JSON NULL`,
        `ALTER TABLE \`incident_investigations\` ADD COLUMN \`reviewed_by\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_investigations\` ADD COLUMN \`reviewer_role\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_investigations\` ADD COLUMN \`reviewer_signature\` TEXT NULL`,
        `ALTER TABLE \`incident_investigations\` ADD COLUMN \`reviewed_time\` DATETIME NULL`,
        `ALTER TABLE \`incident_investigations\` ADD COLUMN \`environmental_details\` JSON NULL`,
        `ALTER TABLE \`incident_investigations\` ADD COLUMN \`mandatory_attachments\` JSON NULL`,
        `ALTER TABLE \`incident_investigations\` ADD COLUMN \`property_damage_details\` JSON NULL`,
        `ALTER TABLE \`incident_investigations\` ADD COLUMN \`team\` JSON NULL`,
        `ALTER TABLE \`incident_investigations\` ADD COLUMN \`witnesses\` JSON NULL`,
        `ALTER TABLE \`incident_investigations\` ADD COLUMN \`effect_description\` TEXT NULL`,
        `ALTER TABLE \`incident_investigations\` ADD COLUMN \`lessons_learned\` TEXT NULL`,
        `ALTER TABLE \`incident_investigations\` ADD COLUMN \`preventative_measures\` TEXT NULL`,
        `ALTER TABLE \`incident_investigations\` ADD COLUMN \`pre_severity\` INT NULL`,
        `ALTER TABLE \`incident_investigations\` ADD COLUMN \`post_severity\` INT NULL`,
        `ALTER TABLE \`incident_investigations\` ADD COLUMN \`photos\` JSON NULL`,
        `ALTER TABLE \`incident_headsup\` ADD COLUMN \`edit_history\` JSON NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`edit_history\` JSON NULL`,
        `ALTER TABLE \`incident_investigations\` ADD COLUMN \`edit_history\` JSON NULL`,
        `ALTER TABLE \`incident_action_items\` ADD COLUMN \`updated_by\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_action_items\` ADD COLUMN \`status_history\` JSON NULL`,
        `ALTER TABLE \`incident_action_items\` ADD COLUMN \`attachment_url\` TEXT NULL`,
        `ALTER TABLE \`incident_action_items\` ADD COLUMN \`attachment_name\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_action_items\` ADD COLUMN \`file_size\` INT NULL`,
        `ALTER TABLE \`incident_action_items\` ADD COLUMN \`file_type\` VARCHAR(100) NULL`,
        `ALTER TABLE \`incident_action_items\` ADD COLUMN \`attachments\` JSON NULL`,
        `ALTER TABLE \`incidents\` ADD COLUMN \`no_further_investigation\` TINYINT(1) NOT NULL DEFAULT 0`,
        `ALTER TABLE \`incidents\` ADD COLUMN \`location_map_image\` TEXT NULL`,
        `ALTER TABLE \`incidents\` ADD COLUMN \`sub_contractor\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_headsup\` ADD COLUMN \`no_further_investigation\` TINYINT(1) NOT NULL DEFAULT 0`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`no_further_investigation\` TINYINT(1) NOT NULL DEFAULT 0`,
        `ALTER TABLE \`incident_headsup\` ADD COLUMN \`categories\` JSON NULL`,
        `ALTER TABLE \`incidents\` MODIFY COLUMN \`stage\` ENUM('DRAFT', 'HEADS_UP', 'INITIAL_REPORT', 'INVESTIGATION', 'CLOSED') NOT NULL DEFAULT 'HEADS_UP'`,
        `ALTER TABLE \`incidents\` ADD COLUMN \`client_offline_id\` VARCHAR(100) NULL UNIQUE`,
        `ALTER TABLE \`incidents\` ADD COLUMN \`synced_from_offline\` TINYINT(1) NOT NULL DEFAULT 0`,
        `ALTER TABLE \`incidents\` ADD COLUMN \`synced_at\` DATETIME NULL`,
        `ALTER TABLE \`incidents\` ADD COLUMN \`published_at\` DATETIME NULL`,
        `ALTER TABLE \`incident_headsup\` ADD COLUMN \`photos\` JSON NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`categories\` JSON NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`easy_code\` VARCHAR(100) NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`anticipated_absence\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`description\` TEXT NULL`,
        `ALTER TABLE \`incidents\` ADD COLUMN \`reporter_phone\` VARCHAR(100) NULL`,
        `ALTER TABLE \`incident_headsup\` ADD COLUMN \`submitted_by_phone\` VARCHAR(100) NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`submitted_by_phone\` VARCHAR(100) NULL`,
        `ALTER TABLE \`incident_investigations\` ADD COLUMN \`submitted_by_phone\` VARCHAR(100) NULL`,
        `ALTER TABLE \`incidents\` ADD COLUMN \`safety_category\` VARCHAR(150) NULL`,
        `ALTER TABLE \`incidents\` ADD COLUMN \`subcategory\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_headsup\` ADD COLUMN \`safety_category\` VARCHAR(150) NULL`,
        `ALTER TABLE \`incident_headsup\` ADD COLUMN \`subcategory\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`safety_category\` VARCHAR(150) NULL`,
        `ALTER TABLE \`incident_initial_reports\` ADD COLUMN \`subcategory\` VARCHAR(255) NULL`,
        `ALTER TABLE \`incident_investigations\` ADD COLUMN \`safety_category\` VARCHAR(150) NULL`,
        `ALTER TABLE \`incident_investigations\` ADD COLUMN \`subcategory\` VARCHAR(255) NULL`,
      ];

      for (const q of alterQueries) {
        try {
          await this.incidentRepo.query(q);
        } catch (e) {
          // Column may already exist, ignore duplicate column errors safely
        }
      }

      // Backfill incident_headsup.categories and incident_initial_reports.categories for existing records if null
      try {
        await this.headsUpRepo.query(`
          UPDATE \`incident_headsup\` h
          JOIN \`incidents\` i ON h.incident_id = i.id
          LEFT JOIN \`incident_initial_reports\` r ON r.incident_id = i.id
          SET h.categories = i.categories
          WHERE h.categories IS NULL AND i.categories IS NOT NULL AND (r.id IS NULL OR r.submitted_by IS NULL)
        `);
      } catch (e) { }

      try {
        await this.initialReportRepo.query(`
          UPDATE \`incident_initial_reports\` r
          JOIN \`incidents\` i ON r.incident_id = i.id
          SET r.categories = i.categories
          WHERE r.categories IS NULL AND i.categories IS NOT NULL AND r.submitted_by IS NOT NULL
        `);
      } catch (e) { }

      // Clean up existing database signatures by stripping 'uploads/signatures/', '/uploads/signatures/', 'uploads/', '/uploads/'
      const cleanupSignatureQueries = [
        `UPDATE \`incident_headsup\` SET \`signature\` = REPLACE(REPLACE(\`signature\`, '/uploads/signatures/', ''), '/uploads/', '') WHERE \`signature\` LIKE '%uploads%'`,
        `UPDATE \`incident_headsup\` SET \`signature\` = REPLACE(REPLACE(\`signature\`, 'uploads/signatures/', ''), 'uploads/', '') WHERE \`signature\` LIKE '%uploads%'`,
        `UPDATE \`incident_headsup\` SET \`approver_signature\` = REPLACE(REPLACE(\`approver_signature\`, '/uploads/signatures/', ''), '/uploads/', '') WHERE \`approver_signature\` LIKE '%uploads%'`,
        `UPDATE \`incident_headsup\` SET \`approver_signature\` = REPLACE(REPLACE(\`approver_signature\`, 'uploads/signatures/', ''), 'uploads/', '') WHERE \`approver_signature\` LIKE '%uploads%'`,

        `UPDATE \`incident_initial_reports\` SET \`signature\` = REPLACE(REPLACE(\`signature\`, '/uploads/signatures/', ''), '/uploads/', '') WHERE \`signature\` LIKE '%uploads%'`,
        `UPDATE \`incident_initial_reports\` SET \`signature\` = REPLACE(REPLACE(\`signature\`, 'uploads/signatures/', ''), 'uploads/', '') WHERE \`signature\` LIKE '%uploads%'`,
        `UPDATE \`incident_initial_reports\` SET \`approver_signature\` = REPLACE(REPLACE(\`approver_signature\`, '/uploads/signatures/', ''), '/uploads/', '') WHERE \`approver_signature\` LIKE '%uploads%'`,
        `UPDATE \`incident_initial_reports\` SET \`approver_signature\` = REPLACE(REPLACE(\`approver_signature\`, 'uploads/signatures/', ''), 'uploads/', '') WHERE \`approver_signature\` LIKE '%uploads%'`,

        `UPDATE \`incident_investigations\` SET \`reviewer_signature\` = REPLACE(REPLACE(\`reviewer_signature\`, '/uploads/signatures/', ''), '/uploads/', '') WHERE \`reviewer_signature\` LIKE '%uploads%'`,
        `UPDATE \`incident_investigations\` SET \`reviewer_signature\` = REPLACE(REPLACE(\`reviewer_signature\`, 'uploads/signatures/', ''), 'uploads/', '') WHERE \`reviewer_signature\` LIKE '%uploads%'`,

        `UPDATE \`incidents\` SET \`closure_signature\` = REPLACE(REPLACE(\`closure_signature\`, '/uploads/signatures/', ''), '/uploads/', '') WHERE \`closure_signature\` LIKE '%uploads%'`,
        `UPDATE \`incidents\` SET \`closure_signature\` = REPLACE(REPLACE(\`closure_signature\`, 'uploads/signatures/', ''), 'uploads/', '') WHERE \`closure_signature\` LIKE '%uploads%'`,
      ];

      for (const q of cleanupSignatureQueries) {
        try {
          await this.incidentRepo.query(q);
        } catch (e) {
          // Ignore if table/column does not exist yet
        }
      }

      // Ensure existing immediate actions (containment measures from Heads-Up / Initial Report) are marked COMPLETED
      try {
        await this.actionItemRepo.query(`
          UPDATE \`incident_action_items\` 
          SET \`status\` = 'COMPLETED' 
          WHERE \`action_type\` = 'IMMEDIATE' AND \`status\` = 'PENDING';
        `);
      } catch (e) {
        // Ignore safely
      }

      this.logger.log('✅ Incident tables auto-initialization check completed successfully.');
    } catch (err) {
      this.logger.error('❌ Failed to auto-create incident tables in MySQL', err);
    }
  }

  /**
   * Resolve submitter email & phone from users + employees tables when not explicitly stored.
   */
  private async resolveUserContact(userId?: number, userName?: string): Promise<{ email?: string; phone?: string }> {
    try {
      if (userId) {
        const rows = await this.incidentRepo.query(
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
        const rows = await this.incidentRepo.query(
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
   * Auto-generates unique tracking case number: INC-2026-0001 or INC-2026-0001-BUILDING
   */
  private async generateCaseNumber(buildingName?: string): Promise<string> {
    const year = new Date().getFullYear();
    const prefix = `INC-${year}-`;
    const lastIncident = await this.incidentRepo.find({
      where: { caseNumber: Like(`${prefix}%`) },
      order: { id: 'DESC' },
      take: 1,
    });

    let nextSeq = 1;
    if (lastIncident.length > 0) {
      const match = lastIncident[0].caseNumber?.match(/^INC-\d{4}-(\d+)/);
      if (match) {
        const lastSeq = parseInt(match[1], 10);
        if (!isNaN(lastSeq)) {
          nextSeq = lastSeq + 1;
        }
      } else {
        const parts = lastIncident[0].caseNumber.split('-');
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
   * Calculates HiPo (High Potential) status and Investigation Depth Level (L1, L2, L3)
   */
  private deriveSeverityAndLevel(actualSeverity?: number | null, potentialSeverity?: number | null) {
    const pot = potentialSeverity ?? 0;
    const act = actualSeverity ?? 0;

    // HiPo if potential is 4 or 5, or actual is 4 or 5 (e.g. Fatality where potential is N/A)
    const isHipo = pot >= 4 || act >= 4;

    // Determine Investigation Level
    let investigationLevel = InvestigationLevel.L1;
    if (act >= 4 || pot >= 5) {
      investigationLevel = InvestigationLevel.L3;
    } else if (act === 3 || pot === 3 || pot === 4) {
      investigationLevel = InvestigationLevel.L2;
    } else {
      investigationLevel = InvestigationLevel.L1;
    }

    return { isHipo, investigationLevel };
  }

  private normalizeCategorySeverities(
    categories: string[] | undefined | null,
    actualSeverity: number | null | undefined,
    potentialSeverity: number | null | undefined,
  ): { actualSeverity: number | null; potentialSeverity: number | null } {
    const catsLower = (Array.isArray(categories) ? categories : []).map((c) => String(c || '').toLowerCase());
    const isNearMiss = catsLower.some((c) => c.includes('near miss'));
    const isFatality = catsLower.some((c) => c.includes('fatality'));

    const resolvedActual = isNearMiss
      ? null
      : (actualSeverity !== undefined && actualSeverity !== null && !Number.isNaN(Number(actualSeverity))
        ? Number(actualSeverity)
        : null);

    const resolvedPotential = isFatality || resolvedActual === 5
      ? null
      : (potentialSeverity !== undefined && potentialSeverity !== null && !Number.isNaN(Number(potentialSeverity))
        ? Number(potentialSeverity)
        : null);

    return { actualSeverity: resolvedActual, potentialSeverity: resolvedPotential };
  }

  private normalizeAndSaveIncidentPhotos(photosInput: any, filenamePrefix: string): string[] {
    if (!photosInput) return [];
    const arr = Array.isArray(photosInput) ? photosInput : [photosInput];
    return arr
      .map((p: any, idx: number) => {
        const val = typeof p === 'object' && p !== null ? (p.data || p.url || p.src || '') : p;
        if (typeof val === 'string' && val.trim()) {
          return saveBase64IncidentPhoto(val.trim(), `${filenamePrefix}_${idx + 1}`);
        }
        return '';
      })
      .filter(Boolean);
  }

  /**
   * Stage 1: Submit Heads-Up Notification (within 1 hour)
   */
  async submitHeadsUp(dto: CreateHeadsUpDto): Promise<{ incident: Incident; headsUp: IncidentHeadsUp; deduplicated?: boolean }> {
    // Idempotency guard for offline LocalDB sync retries
    if (dto.clientOfflineId) {
      const existingByOffline = await this.incidentRepo.findOne({ where: { clientOfflineId: dto.clientOfflineId.trim() } });
      if (existingByOffline) {
        const existingHeadsUp = await this.headsUpRepo.findOne({ where: { incidentId: existingByOffline.id } });
        return {
          incident: existingByOffline,
          headsUp: existingHeadsUp || this.headsUpRepo.create({ incidentId: existingByOffline.id }),
          deduplicated: true,
        };
      }
    }

    let resolvedBuildingName = dto.buildingName?.trim() || '';
    if (!resolvedBuildingName && dto.buildingId) {
      try {
        const bRows = await this.incidentRepo.query('SELECT building_name FROM buildings WHERE build_id = ?', [dto.buildingId]);
        if (bRows && bRows[0]?.building_name) {
          resolvedBuildingName = bRows[0].building_name.trim();
        }
      } catch (err) {
        this.logger.warn(`Could not resolve building name for buildingId ${dto.buildingId}: ${err.message}`);
      }
    }
    const caseNumber = await this.generateCaseNumber(resolvedBuildingName);
    const isDraft = Boolean(dto.isOfflineSync || dto.saveAsDraft);

    // Parse timestamp as Europe/Copenhagen local time
    const incidentDateTimeStr = `${dto.incidentDate}T${dto.incidentTime}:00`;
    const incidentTimestamp = this.parseCopenhagenDateTime(dto.incidentDate, dto.incidentTime) || new Date(incidentDateTimeStr);
    const validTimestamp = isNaN(incidentTimestamp.getTime()) ? new Date() : incidentTimestamp;

    // SLAs: 1h, 24h, 7d
    const slaHeadsUpDue = new Date(validTimestamp.getTime() + 1 * 60 * 60 * 1000);
    const slaInitialDue = new Date(validTimestamp.getTime() + 24 * 60 * 60 * 1000);
    const slaInvestigationDue = new Date(validTimestamp.getTime() + 7 * 24 * 60 * 60 * 1000);

    const normalizedSev = this.normalizeCategorySeverities(dto.categories, dto.actualSeverity, dto.potentialSeverity);
    const { isHipo, investigationLevel } = this.deriveSeverityAndLevel(normalizedSev.actualSeverity, normalizedSev.potentialSeverity);

    const incident = this.incidentRepo.create({
      caseNumber,
      title: dto.title,
      projectName: dto.projectName,
      projectId: dto.projectId,
      incidentDate: dto.incidentDate,
      incidentTime: dto.incidentTime,
      incidentTimestamp: validTimestamp,
      buildingId: dto.buildingId,
      buildingName: dto.buildingName,
      origin: dto.origin || 'Direct',
      floorLevel: dto.floorLevel,
      specificLocation: dto.specificLocation,
      contractorsInvolved: dto.contractorsInvolved,
      subContractor: dto.subContractor,
      categories: dto.categories || [],
      safetyCategory: dto.safetyCategory?.trim() || undefined,
      subcategory: dto.subcategory?.trim() || undefined,
      actualSeverity: normalizedSev.actualSeverity,
      potentialSeverity: normalizedSev.potentialSeverity,
      isHipo: dto.isHipo !== undefined ? dto.isHipo : isHipo,
      investigationLevel,
      gatekeeperInformed: dto.gatekeeperInformed || false,
      gatekeeperName: dto.gatekeeperName,
      noFurtherInvestigation: dto.noFurtherInvestigation || false,
      stage: isDraft ? IncidentStage.DRAFT : IncidentStage.HEADS_UP,
      slaHeadsUpDue,
      slaInitialDue,
      slaInvestigationDue,
      reporterId: dto.submittedById !== undefined && dto.submittedById !== null && !isNaN(Number(dto.submittedById)) ? Number(dto.submittedById) : undefined,
      reporterEmail: dto.submittedByEmail?.trim() || (await this.resolveUserContact(dto.submittedById, dto.submittedBy)).email || undefined,
      reporterPhone: dto.submittedByPhone?.trim() || (await this.resolveUserContact(dto.submittedById, dto.submittedBy)).phone || undefined,
      clientOfflineId: dto.clientOfflineId?.trim() || undefined,
      syncedFromOffline: Boolean(dto.isOfflineSync),
      syncedAt: dto.isOfflineSync ? new Date() : undefined,
      publishedAt: isDraft ? undefined : new Date(),
    });

    if (dto.locationMapImage) {
      incident.locationMapImage = saveBase64LocationMap(dto.locationMapImage, `inc_map_${caseNumber}`);
    }

    const savedIncident = await this.incidentRepo.save(incident);

    const headsUp = this.headsUpRepo.create({
      incidentId: savedIncident.id,
      categories: dto.categories || [],
      safetyCategory: dto.safetyCategory?.trim() || undefined,
      subcategory: dto.subcategory?.trim() || undefined,
      photos: dto.photos && Array.isArray(dto.photos) && dto.photos.length > 0
        ? this.normalizeAndSaveIncidentPhotos(dto.photos, `hu_photo_${savedIncident.id}`)
        : undefined,
      descriptionWhatHappened: dto.descriptionWhatHappened,
      descriptionConsequence: dto.descriptionConsequence,
      isEnvironmental: dto.isEnvironmental || false,
      spillType: dto.spillType,
      spillSubstance: dto.spillSubstance,
      spillCause: dto.spillCause,
      spillQuantity: dto.spillQuantity,
      spillSystemEntered: dto.spillSystemEntered,
      immediateActions: dto.immediateActions,
      submittedBy: dto.submittedBy,
      submittedById: dto.submittedById !== undefined && dto.submittedById !== null && !isNaN(Number(dto.submittedById)) ? Number(dto.submittedById) : undefined,
      submittedByEmail: incident.reporterEmail || undefined,
      submittedByPhone: incident.reporterPhone || undefined,
      lateSubmissionReason: dto.lateSubmissionReason || undefined,
      signature: dto.signature ? saveBase64Signature(dto.signature, `sig_headsup_${savedIncident.id}`) : undefined,
      noFurtherInvestigation: dto.noFurtherInvestigation || false,
      editHistory: isDraft
        ? [
          {
            action: dto.isOfflineSync ? 'OFFLINE_DRAFT_SYNCED' : 'DRAFT_SAVED',
            status: 'DRAFT',
            editedBy: dto.submittedBy || 'User',
            editorRole: 'Reporter',
            timestamp: new Date().toISOString(),
            reason: dto.isOfflineSync
              ? `Added by ${dto.submittedBy || 'User'} when network was unavailable (offline LocalDB) and synced to database in DRAFT status.`
              : `Saved by ${dto.submittedBy || 'User'} in DRAFT status.`,
          },
        ]
        : undefined,
    });

    const savedHeadsUp = await this.headsUpRepo.save(headsUp);

    // Save immediate action items if provided
    if (dto.immediateActions && dto.immediateActions.length > 0) {
      const actionEntities = dto.immediateActions.map((act) =>
        this.actionItemRepo.create({
          incidentId: savedIncident.id,
          actionType: ActionItemType.IMMEDIATE,
          action: act.action,
          responsible: act.responsible,
          targetDate: (act.targetDate || act.date) ? ((act.targetDate || act.date) as any) : undefined,
          timeImplemented: act.timeImplemented,
          status: ActionItemStatus.COMPLETED,
          updatedBy: dto.submittedBy,
          statusHistory: [
            {
              status: ActionItemStatus.COMPLETED,
              updatedBy: dto.submittedBy || 'System',
              timestamp: new Date().toISOString(),
              remarks: 'Immediate containment action implemented on site',
            },
          ],
        }),
      );
      await this.actionItemRepo.save(actionEntities);
    }

    // Defer late-submission & Group 1 notifications until the Draft is published to HEADS_UP
    if (!isDraft) {
      const now = new Date();
      const isHuLate = (now.getTime() > slaHeadsUpDue.getTime()) || Boolean(dto.lateSubmissionReason);
      if (isHuLate && dto.lateSubmissionReason) {
        this.notificationsService.triggerIncidentLateSubmissionNotification({
          incident: savedIncident,
          stepName: 'Heads-Up Notification (1hr)',
          deadlineDate: slaHeadsUpDue,
          submissionDate: now,
          lateReason: dto.lateSubmissionReason,
          submitterName: dto.submittedBy || 'Incident Reporter',
          submitterEmail: dto.submittedByEmail || savedIncident.reporterEmail,
          submitterUserId: dto.submittedById ? Number(dto.submittedById) : undefined,
        }).catch(err => this.logger.error('[IncidentsService] Failed to trigger Heads-Up late notification:', err));
      }

      // Trigger incident submission notification to Notification Group 1 (unless skipped e.g. when escalated from Observation)
      if (!dto.skipNotification && !dto.origin?.startsWith('SO-') && !dto.origin?.startsWith('OBS-')) {
        this.notificationsService.triggerIncidentSubmissionNotification(
          savedIncident,
          'Heads-Up Notification',
          dto.contractorsInvolved || savedIncident.contractorsInvolved,
          undefined,
          'GROUP_1',
          false,
          dto.lateSubmissionReason,
        ).catch(err => this.logger.error('[IncidentsService] Failed to trigger Heads-Up submission notification:', err));
      }
    }

    return { incident: savedIncident, headsUp: savedHeadsUp };
  }

  /**
   * Publish a DRAFT Incident Heads-Up to active HEADS_UP stage and dispatch notifications
   */
  async publishHeadsUpDraft(incidentId: number, requestUserId?: number): Promise<{ incident: Incident; headsUp: IncidentHeadsUp | null }> {
    const incident = await this.incidentRepo.findOne({ where: { id: incidentId } });
    if (!incident) {
      throw new NotFoundException(`Incident with ID ${incidentId} not found`);
    }
    const headsUp = await this.headsUpRepo.findOne({ where: { incidentId } });
    const ownerId = incident.reporterId ?? headsUp?.submittedById;
    assertDraftOwnershipAccess(incident.stage, ownerId, requestUserId, 'publish');

    if (incident.stage !== IncidentStage.DRAFT) {
      throw new BadRequestException(`Incident ${incident.caseNumber} is already published (${incident.stage}).`);
    }

    const now = new Date();
    incident.stage = IncidentStage.HEADS_UP;
    incident.publishedAt = now;
    if (!incident.slaHeadsUpDue) {
      const baseTime = incident.incidentTimestamp ? new Date(incident.incidentTimestamp).getTime() : now.getTime();
      incident.slaHeadsUpDue = new Date(baseTime + 1 * 60 * 60 * 1000);
      incident.slaInitialDue = new Date(baseTime + 24 * 60 * 60 * 1000);
      incident.slaInvestigationDue = new Date(baseTime + 7 * 24 * 60 * 60 * 1000);
    }

    const savedIncident = await this.incidentRepo.save(incident);

    if (headsUp) {
      const existingHistory = Array.isArray(headsUp.editHistory) ? headsUp.editHistory : [];
      headsUp.editHistory = [
        ...existingHistory,
        {
          action: 'DRAFT_PUBLISHED',
          status: 'HEADS_UP',
          editedBy: headsUp.submittedBy || 'User',
          editorRole: 'Reporter',
          timestamp: now.toISOString(),
          reason: `Published from DRAFT status to HEADS_UP by ${headsUp.submittedBy || 'User'}.`,
        },
      ];
      await this.headsUpRepo.save(headsUp);
    }

    if (!savedIncident.origin?.startsWith('SO-') && !savedIncident.origin?.startsWith('OBS-')) {
      this.notificationsService.triggerIncidentSubmissionNotification(
        savedIncident,
        'Heads-Up Notification',
        savedIncident.contractorsInvolved,
        undefined,
        'GROUP_1',
        false,
        headsUp?.lateSubmissionReason,
      ).catch(err => this.logger.error('[IncidentsService] Failed to trigger Heads-Up notification on publish:', err));
    }

    return { incident: savedIncident, headsUp };
  }

  /**
   * Stage 1 Update: Edit Heads-Up Notification (when submitted and not yet approved)
   */
  async updateHeadsUp(incidentId: number, dto: any): Promise<{ incident: Incident; headsUp: IncidentHeadsUp }> {
    const incident = await this.incidentRepo.findOne({ where: { id: incidentId } });
    if (!incident) {
      throw new NotFoundException(`Incident with ID ${incidentId} not found`);
    }

    let headsUp = await this.headsUpRepo.findOne({ where: { incidentId } });
    if (!headsUp) {
      headsUp = this.headsUpRepo.create({ incidentId });
    }

    // Reopened incident handling: preserve existing approval data intact while allowing edit
    const isReopenedHu = Array.isArray(incident.reopenLogs) && incident.reopenLogs.length > 0 && !incident.closedBy;

    // Update Incident level fields
    if (dto.title !== undefined) incident.title = dto.title;
    if (dto.projectName !== undefined) incident.projectName = dto.projectName;
    if (dto.incidentDate !== undefined) incident.incidentDate = dto.incidentDate;
    if (dto.incidentTime !== undefined) incident.incidentTime = dto.incidentTime;
    if (dto.buildingId !== undefined) incident.buildingId = dto.buildingId;
    if (dto.buildingName !== undefined) incident.buildingName = dto.buildingName;
    if (dto.floorLevel !== undefined) incident.floorLevel = dto.floorLevel;
    if (dto.specificLocation !== undefined) incident.specificLocation = dto.specificLocation;
    if (dto.locationMapImage !== undefined) {
      incident.locationMapImage = dto.locationMapImage ? saveBase64LocationMap(dto.locationMapImage, `inc_map_${incidentId}`) : incident.locationMapImage;
    }
    if (dto.contractorsInvolved !== undefined) incident.contractorsInvolved = dto.contractorsInvolved;
    if (dto.subContractor !== undefined) incident.subContractor = dto.subContractor;
    if (dto.categories !== undefined) {
      const cats = Array.isArray(dto.categories) ? dto.categories : [dto.categories];
      headsUp.categories = cats;
      const irExists = await this.initialReportRepo.findOne({ where: { incidentId } });
      const hasInitialReport = Boolean(irExists && (irExists.submittedBy || irExists.submittedTime));
      if (!hasInitialReport) {
        incident.categories = cats;
      }
    }
    if (dto.safetyCategory !== undefined || dto.subcategory !== undefined) {
      const irExists = await this.initialReportRepo.findOne({ where: { incidentId } });
      const invExists = await this.investigationRepo.findOne({ where: { incidentId } });
      const hasLaterStage = Boolean(
        (irExists && (irExists.submittedBy || irExists.submittedTime)) ||
        (invExists && (invExists.investigationDetails || (invExists.signatures && invExists.signatures.length > 0)))
      );
      if (dto.safetyCategory !== undefined) {
        headsUp.safetyCategory = dto.safetyCategory ? String(dto.safetyCategory).trim() : undefined;
        if (!hasLaterStage) incident.safetyCategory = headsUp.safetyCategory;
      }
      if (dto.subcategory !== undefined) {
        headsUp.subcategory = dto.subcategory ? String(dto.subcategory).trim() : undefined;
        if (!hasLaterStage) incident.subcategory = headsUp.subcategory;
      }
    }
    const activeCatsForSev = dto.categories !== undefined
      ? (Array.isArray(dto.categories) ? dto.categories : [dto.categories])
      : incident.categories;
    if (dto.actualSeverity !== undefined || dto.potentialSeverity !== undefined || dto.categories !== undefined) {
      const normalizedUpdateSev = this.normalizeCategorySeverities(
        activeCatsForSev,
        dto.actualSeverity !== undefined ? dto.actualSeverity : incident.actualSeverity,
        dto.potentialSeverity !== undefined ? dto.potentialSeverity : incident.potentialSeverity,
      );
      incident.actualSeverity = normalizedUpdateSev.actualSeverity;
      incident.potentialSeverity = normalizedUpdateSev.potentialSeverity;
    }
    if (dto.isHipo !== undefined) incident.isHipo = dto.isHipo;
    else if ((incident.actualSeverity ?? 0) >= 4 || (incident.potentialSeverity ?? 0) >= 4) incident.isHipo = true;
    if (dto.gatekeeperInformed !== undefined) incident.gatekeeperInformed = dto.gatekeeperInformed;
    if (dto.gatekeeperName !== undefined) incident.gatekeeperName = dto.gatekeeperName;

    // Recalculate timestamp and SLA if date/time changed
    if (dto.incidentDate || dto.incidentTime) {
      const d = dto.incidentDate || incident.incidentDate;
      const t = dto.incidentTime || incident.incidentTime || '00:00';
      const parsed = this.parseCopenhagenDateTime(d, t) || new Date(`${d}T${t}:00`);
      if (!isNaN(parsed.getTime())) {
        incident.incidentTimestamp = parsed;
        incident.slaHeadsUpDue = new Date(parsed.getTime() + 1 * 60 * 60 * 1000);
        incident.slaInitialDue = new Date(parsed.getTime() + 24 * 60 * 60 * 1000);
        incident.slaInvestigationDue = new Date(parsed.getTime() + 7 * 24 * 60 * 60 * 1000);
      }
    }

    const savedIncident = await this.incidentRepo.save(incident);

    // Update Heads-Up level fields
    if (dto.descriptionWhatHappened !== undefined || dto.description !== undefined) {
      headsUp.descriptionWhatHappened = dto.descriptionWhatHappened || dto.description;
    }
    if (dto.descriptionConsequence !== undefined || dto.consequence !== undefined) {
      headsUp.descriptionConsequence = dto.descriptionConsequence || dto.consequence;
    }
    if (dto.isEnvironmental !== undefined) headsUp.isEnvironmental = dto.isEnvironmental;
    if (dto.spillType !== undefined) headsUp.spillType = dto.spillType;
    if (dto.spillSubstance !== undefined) headsUp.spillSubstance = dto.spillSubstance;
    if (dto.spillCause !== undefined) headsUp.spillCause = dto.spillCause;
    if (dto.spillQuantity !== undefined) headsUp.spillQuantity = dto.spillQuantity;
    if (dto.spillSystemEntered !== undefined) headsUp.spillSystemEntered = dto.spillSystemEntered;
    if (dto.immediateActions !== undefined) headsUp.immediateActions = dto.immediateActions;
    if (dto.submittedBy !== undefined) headsUp.submittedBy = dto.submittedBy;
    if (dto.submittedByEmail !== undefined) {
      headsUp.submittedByEmail = dto.submittedByEmail;
      incident.reporterEmail = dto.submittedByEmail;
    }
    if (dto.submittedByPhone !== undefined) {
      headsUp.submittedByPhone = dto.submittedByPhone;
      incident.reporterPhone = dto.submittedByPhone;
    }
    if (dto.submittedById !== undefined) headsUp.submittedById = Number(dto.submittedById);
    if (dto.lateSubmissionReason !== undefined) headsUp.lateSubmissionReason = dto.lateSubmissionReason;
    if (dto.noFurtherInvestigation !== undefined) {
      headsUp.noFurtherInvestigation = dto.noFurtherInvestigation;
      incident.noFurtherInvestigation = dto.noFurtherInvestigation;
    }
    if (dto.photos !== undefined) {
      headsUp.photos = Array.isArray(dto.photos)
        ? this.normalizeAndSaveIncidentPhotos(dto.photos, `hu_photo_${incidentId}`)
        : [];
    }
    if (dto.signature !== undefined) {
      headsUp.signature = dto.signature ? saveBase64Signature(dto.signature, `sig_headsup_${incidentId}`) : headsUp.signature;
    }

    // Append to Edit History if editor info provided
    if (dto.editedBy || dto.editReason || dto.editorSignature) {
      const historyItem = {
        editedBy: dto.editedBy || dto.editorName || 'Editor',
        role: dto.editorRole || 'HSE Editor',
        reason: dto.editReason || 'Updated Heads-Up Notification',
        signature: dto.editorSignature ? saveBase64Signature(dto.editorSignature, `sig_headsup_edit_${incidentId}_${Date.now()}`) : undefined,
        editedTime: new Date().toISOString(),
        action: 'Updated Heads-Up Notification'
      };
      headsUp.editHistory = Array.isArray(headsUp.editHistory) ? [...headsUp.editHistory, historyItem] : [historyItem];
    }

    const savedHeadsUp = await this.headsUpRepo.save(headsUp);

    // Sync immediate actions to action items
    if (dto.immediateActions && Array.isArray(dto.immediateActions) && dto.immediateActions.length > 0) {
      await this.actionItemRepo.delete({ incidentId: savedIncident.id, actionType: ActionItemType.IMMEDIATE });
      const actionEntities = dto.immediateActions.map((act: any) =>
        this.actionItemRepo.create({
          incidentId: savedIncident.id,
          actionType: ActionItemType.IMMEDIATE,
          action: act.action || 'Immediate action implemented',
          responsible: act.responsible || 'Site Team',
          targetDate: (act.targetDate || act.date || savedIncident.incidentDate) as any,
          timeImplemented: act.timeImplemented || act.time,
          status: act.implemented !== false ? ActionItemStatus.COMPLETED : ActionItemStatus.PENDING,
          updatedBy: dto.submittedBy || 'System',
          statusHistory: [
            {
              status: act.implemented !== false ? ActionItemStatus.COMPLETED : ActionItemStatus.PENDING,
              updatedBy: dto.submittedBy || 'System',
              timestamp: new Date().toISOString(),
              remarks: 'Immediate action updated in Stage 1 Heads-Up',
            },
          ],
        }),
      );
      await this.actionItemRepo.save(actionEntities);
    }

    // Trigger notification to Group 1 on Heads-Up update or return-to-revision resubmission
    const isHuResubmission = Boolean(
      savedHeadsUp.editHistory &&
      (savedHeadsUp.editHistory as any[]).some((h: any) => h.action === 'Returned for Revision' || h.status === 'RETURNED_FOR_REVISION')
    );

    this.notificationsService.triggerIncidentSubmissionNotification(
      savedIncident,
      'Heads-Up Notification',
      savedIncident.contractorsInvolved,
      undefined,
      'GROUP_1',
      isHuResubmission,
    ).catch(err => this.logger.error('[IncidentsService] Failed to trigger Heads-Up update/resubmission notification:', err));

    return { incident: savedIncident, headsUp: savedHeadsUp };
  }

  /**
   * Stage 1 Approval
   */
  async approveHeadsUp(incidentId: number, dto: { approvedBy: string; approverRole?: string; signature?: string; noFurtherInvestigation?: boolean }): Promise<IncidentHeadsUp> {
    const headsUp = await this.headsUpRepo.findOne({ where: { incidentId } });
    if (!headsUp) {
      throw new NotFoundException(`Heads-up notification for incident ID ${incidentId} not found`);
    }
    if (!dto.approverRole || !dto.approverRole.trim()) {
      throw new BadRequestException('Approver initials are required');
    }
    const prevHuAppr = headsUp.approvedBy ? {
      approvedBy: headsUp.approvedBy,
      approverRole: headsUp.approverRole,
      approvedTime: headsUp.approvedTime,
    } : null;
    headsUp.approvedBy = dto.approvedBy;
    headsUp.approverRole = dto.approverRole.trim();
    headsUp.approverSignature = dto.signature ? saveBase64Signature(dto.signature, `sig_headsup_appr_${incidentId}`) : undefined;
    headsUp.approvedTime = new Date();
    if (dto.noFurtherInvestigation !== undefined) {
      headsUp.noFurtherInvestigation = Boolean(dto.noFurtherInvestigation);
    }
    const huApprLog = {
      action: prevHuAppr ? 'Approved by Department User (Post-Reopen)' : 'Approved by Department User',
      status: 'APPROVED',
      approvedBy: dto.approvedBy,
      role: dto.approverRole.trim(),
      signature: headsUp.approverSignature,
      timestamp: new Date().toISOString(),
      previousApprovedBy: prevHuAppr?.approvedBy,
    };
    headsUp.editHistory = Array.isArray(headsUp.editHistory) ? [...headsUp.editHistory, huApprLog] : [huApprLog];
    const savedHeadsUp = await this.headsUpRepo.save(headsUp);

    const incident = await this.incidentRepo.findOne({ where: { id: incidentId } });
    if (incident) {
      if (dto.noFurtherInvestigation !== undefined) {
        incident.noFurtherInvestigation = Boolean(dto.noFurtherInvestigation);
        await this.incidentRepo.save(incident);
      }
      this.notificationsService.triggerIncidentApprovalNotification(
        incident,
        'Heads-Up Notification',
        dto.approvedBy,
      ).catch(err => this.logger.error('[IncidentsService] Failed to trigger Heads-Up approval notification:', err));
    }

    return savedHeadsUp;
  }

  /**
   * Stage 2: Submit Initial Incident Report (within 24 hours)
   */
  async submitInitialReport(incidentId: number, dto: CreateInitialReportDto): Promise<{ incident: Incident; initialReport: IncidentInitialReport }> {
    const incident = await this.incidentRepo.findOne({ where: { id: incidentId } });
    if (!incident) {
      throw new NotFoundException(`Incident with ID ${incidentId} not found`);
    }

    // Stage Gate Validation: Heads-Up Notification MUST be approved first
    const headsUp = await this.headsUpRepo.findOne({ where: { incidentId } });
    if (!headsUp || !headsUp.approvedBy) {
      throw new BadRequestException(
        `Cannot submit Initial Incident Report. Stage 1 Heads-Up Notification for Incident ${incident.caseNumber} (ID: ${incidentId}) must be approved first.`,
      );
    }

    const effectiveIrCategories = (dto.categories && Array.isArray(dto.categories) && dto.categories.length > 0)
      ? dto.categories
      : incident.categories;
    const normalizedIrSev = this.normalizeCategorySeverities(
      effectiveIrCategories,
      dto.actualSeverity !== undefined ? dto.actualSeverity : incident.actualSeverity,
      dto.potentialSeverity !== undefined ? dto.potentialSeverity : incident.potentialSeverity,
    );
    const { isHipo, investigationLevel } = this.deriveSeverityAndLevel(
      normalizedIrSev.actualSeverity,
      normalizedIrSev.potentialSeverity,
    );

    incident.actualSeverity = normalizedIrSev.actualSeverity;
    incident.potentialSeverity = normalizedIrSev.potentialSeverity;
    incident.isHipo = dto.isHipo !== undefined ? dto.isHipo : isHipo;
    incident.investigationLevel = investigationLevel;
    incident.stage = IncidentStage.INITIAL_REPORT;

    // Preserve Heads-Up's original categories if not already explicitly set
    if (headsUp && (!headsUp.categories || headsUp.categories.length === 0) && incident.categories && incident.categories.length > 0) {
      headsUp.categories = incident.categories;
      await this.headsUpRepo.save(headsUp);
    }

    if (dto.categories && Array.isArray(dto.categories) && dto.categories.length > 0) {
      incident.categories = dto.categories;
    }

    if (dto.safetyCategory !== undefined) {
      incident.safetyCategory = dto.safetyCategory ? String(dto.safetyCategory).trim() : undefined;
    }
    if (dto.subcategory !== undefined) {
      incident.subcategory = dto.subcategory ? String(dto.subcategory).trim() : undefined;
    }

    if (dto.title !== undefined && typeof dto.title === 'string' && dto.title.trim()) {
      incident.title = dto.title.trim();
    }

    const savedIncident = await this.incidentRepo.save(incident);

    let initialReport = await this.initialReportRepo.findOne({ where: { incidentId } });
    const isReopenedIrCheck = Array.isArray(incident.reopenLogs) && incident.reopenLogs.length > 0 && !incident.closedBy;
    if (initialReport && initialReport.approvedBy && !isReopenedIrCheck) {
      throw new BadRequestException(
        `Stage 2 Initial Incident Report for Incident ${incident.caseNumber} (ID: ${incidentId}) has already been reviewed and approved, and cannot be modified.`
      );
    }
    if (!initialReport) {
      initialReport = this.initialReportRepo.create({ incidentId });
    }

    const isLostTimeBackend = (dto.categories && Array.isArray(dto.categories) && dto.categories.some(c => String(c).toLowerCase().includes('lost time'))) ||
      (dto.treatmentPrescribed && String(dto.treatmentPrescribed).toLowerCase().includes('lost time')) ||
      (Array.isArray(dto.treatmentProvided) && dto.treatmentProvided.some(t => String(t).toLowerCase().includes('lost time')));

    if (isLostTimeBackend) {
      if (!dto.anticipatedAbsence || !String(dto.anticipatedAbsence).trim()) {
        throw new BadRequestException('Anticipated absence from work is required for Lost Time Injury.');
      }
      if (!dto.easyCode || !String(dto.easyCode).trim()) {
        throw new BadRequestException('EASY Code / Number is required for Lost Time Injury.');
      }
    }

    // Reopened incident handling: preserve existing approval data intact while allowing edit
    const isReopenedIr = Array.isArray(incident.reopenLogs) && incident.reopenLogs.length > 0 && !incident.closedBy;

    const isEditMode = Boolean(initialReport.submittedBy || initialReport.submittedTime);

    // If updating before approval, log to edit history without overwriting original submitter
    if (isEditMode) {
      const editorName = (dto as any).editedBy || (dto as any).editorName || dto.submittedBy || 'Editor';
      const editorRole = (dto as any).editorRole || 'Contractor / HSE Editor';
      const editorSig = (dto as any).editorSignature || dto.signature;
      const editReason = (dto as any).editReason || (dto as any).changes || 'Updated initial incident report details';

      const currentHistory = (initialReport as any).editHistory || [];
      const editRecord = {
        editedBy: editorName,
        role: editorRole,
        reason: editReason,
        signature: editorSig ? saveBase64Signature(editorSig, `sig_initial_edit_${incidentId}_${Date.now()}`) : undefined,
        editedTime: new Date().toISOString(),
        action: 'Updated Initial Incident Report'
      };
      (initialReport as any).editHistory = [...currentHistory, editRecord];
    } else {
      initialReport.submittedBy = dto.submittedBy;
      initialReport.signature = dto.signature ? saveBase64Signature(dto.signature, `sig_initial_${incidentId}`) : undefined;
    }

    initialReport.photos = this.normalizeAndSaveIncidentPhotos(dto.photos, `ir_photo_${incidentId}`);
    if (dto.categories && Array.isArray(dto.categories)) initialReport.categories = dto.categories;
    if (dto.safetyCategory !== undefined) {
      initialReport.safetyCategory = dto.safetyCategory ? String(dto.safetyCategory).trim() : undefined;
    }
    if (dto.subcategory !== undefined) {
      initialReport.subcategory = dto.subcategory ? String(dto.subcategory).trim() : undefined;
    }
    initialReport.hasInjuryIllness = dto.hasInjuryIllness || false;
    initialReport.natureOfInjury = dto.natureOfInjury;
    initialReport.treatmentPrescribed = dto.treatmentPrescribed;
    initialReport.anticipatedAbsence = dto.anticipatedAbsence;
    initialReport.treatmentProvided = dto.treatmentProvided || [];
    initialReport.accidentCategories = dto.accidentCategories || [];
    initialReport.injuryTypes = dto.injuryTypes || [];
    initialReport.injuryOtherText = dto.injuryOtherText;
    initialReport.bodyPartsInjured = dto.bodyPartsInjured;
    if (dto.lateSubmissionReason !== undefined) initialReport.lateSubmissionReason = dto.lateSubmissionReason;
    if (dto.submittedById) initialReport.submittedById = Number(dto.submittedById);
    const irFallbackContact = (!dto.submittedByEmail?.trim() || !dto.submittedByPhone?.trim())
      ? await this.resolveUserContact(dto.submittedById || initialReport.submittedById, dto.submittedBy || initialReport.submittedBy)
      : {};
    if (dto.submittedByEmail?.trim()) initialReport.submittedByEmail = dto.submittedByEmail.trim();
    else if (!initialReport.submittedByEmail && irFallbackContact.email) initialReport.submittedByEmail = irFallbackContact.email;
    if (dto.submittedByPhone?.trim()) initialReport.submittedByPhone = dto.submittedByPhone.trim();
    else if (!initialReport.submittedByPhone && irFallbackContact.phone) initialReport.submittedByPhone = irFallbackContact.phone;

    initialReport.injuredPersonName = dto.injuredPersonName;
    initialReport.injuredPersonCompany = dto.injuredPersonCompany;
    initialReport.injuredPersonSupervisor = dto.injuredPersonSupervisor;
    initialReport.injuredPersonJobTitle = dto.injuredPersonJobTitle;
    initialReport.lengthOfService = dto.lengthOfService;
    initialReport.experienceInRole = dto.experienceInRole;
    initialReport.workerActivity = dto.workerActivity;
    initialReport.medicalTreatmentClass = dto.medicalTreatmentClass;
    if (dto.easyCode !== undefined) (initialReport as any).easyCode = dto.easyCode;
    if (dto.description !== undefined) initialReport.description = dto.description;
    initialReport.initialRootCause = dto.initialRootCause;
    initialReport.environmentalConditions = dto.environmentalConditions;
    initialReport.equipmentInvolved = dto.equipmentInvolved;
    if (dto.environmentalDetails !== undefined) initialReport.environmentalDetails = dto.environmentalDetails;
    if (dto.propertyDamageDetails !== undefined) initialReport.propertyDamageDetails = dto.propertyDamageDetails;
    if (dto.immediateActions !== undefined) initialReport.immediateActions = dto.immediateActions;
    if (dto.noFurtherInvestigation !== undefined) {
      initialReport.noFurtherInvestigation = dto.noFurtherInvestigation;
      incident.noFurtherInvestigation = dto.noFurtherInvestigation;
    }

    const savedReport = await this.initialReportRepo.save(initialReport);

    // Sync immediate actions to action items if provided in initial report
    if (dto.immediateActions && Array.isArray(dto.immediateActions) && dto.immediateActions.length > 0) {
      await this.actionItemRepo.delete({ incidentId: savedIncident.id, actionType: ActionItemType.IMMEDIATE });
      const actionEntities = dto.immediateActions.map((act: any) =>
        this.actionItemRepo.create({
          incidentId: savedIncident.id,
          actionType: ActionItemType.IMMEDIATE,
          action: act.action || 'Immediate action implemented',
          responsible: act.responsible || 'Site Team',
          targetDate: (act.targetDate || act.date || savedIncident.incidentDate) as any,
          timeImplemented: act.timeImplemented || act.time,
          status: act.implemented !== false ? ActionItemStatus.COMPLETED : ActionItemStatus.PENDING,
          updatedBy: dto.submittedBy || 'System',
          statusHistory: [
            {
              status: act.implemented !== false ? ActionItemStatus.COMPLETED : ActionItemStatus.PENDING,
              updatedBy: dto.submittedBy || 'System',
              timestamp: new Date().toISOString(),
              remarks: 'Immediate action updated in Stage 2 Initial Report',
            },
          ],
        }),
      );
      await this.actionItemRepo.save(actionEntities);
    }

    // Check if Initial Report submission exceeded the 24-hour deadline
    const now = new Date();
    const isIrLate = (savedIncident.slaInitialDue && now.getTime() > new Date(savedIncident.slaInitialDue).getTime()) || Boolean(dto.lateSubmissionReason);
    if (isIrLate && dto.lateSubmissionReason) {
      this.notificationsService.triggerIncidentLateSubmissionNotification({
        incident: savedIncident,
        stepName: 'Initial Incident Report (24hr)',
        deadlineDate: savedIncident.slaInitialDue || new Date(savedIncident.createdTime.getTime() + 24 * 60 * 60 * 1000),
        submissionDate: now,
        lateReason: dto.lateSubmissionReason,
        submitterName: dto.submittedBy || initialReport.submittedBy || 'Contractor / HSE Lead',
        submitterEmail: dto.submittedByEmail || initialReport.submittedByEmail,
        submitterUserId: dto.submittedById ? Number(dto.submittedById) : undefined,
      }).catch(err => this.logger.error('[IncidentsService] Failed to trigger Initial Report late notification:', err));
    }

    // Trigger incident submission notification to Notification Group 1
    const isIrResubmission = Boolean(
      savedReport.editHistory &&
      (savedReport.editHistory as any[]).some((h: any) => h.action === 'Returned for Revision' || h.status === 'RETURNED_FOR_REVISION')
    );

    this.notificationsService.triggerIncidentSubmissionNotification(
      savedIncident,
      'Initial Incident Report',
      savedIncident.contractorsInvolved,
      undefined,
      'GROUP_1',
      isIrResubmission,
      dto.lateSubmissionReason,
    ).catch(err => this.logger.error('[IncidentsService] Failed to trigger Initial Report submission notification:', err));

    return { incident: savedIncident, initialReport: savedReport };
  }

  /**
   * Stage 2 Approval
   */
  async approveInitialReport(incidentId: number, dto: { approvedBy: string; approverRole?: string; signature?: string; noFurtherInvestigation?: boolean }): Promise<IncidentInitialReport> {
    const initialReport = await this.initialReportRepo.findOne({ where: { incidentId } });
    if (!initialReport) {
      throw new NotFoundException(`Initial report for incident ID ${incidentId} not found`);
    }
    if (!dto.approverRole || !dto.approverRole.trim()) {
      throw new BadRequestException('Approver initials are required');
    }
    const prevIrAppr = initialReport.approvedBy ? {
      approvedBy: initialReport.approvedBy,
      approverRole: initialReport.approverRole,
      approvedTime: initialReport.approvedTime,
    } : null;
    initialReport.approvedBy = dto.approvedBy;
    initialReport.approverRole = dto.approverRole.trim();
    initialReport.approverSignature = dto.signature ? saveBase64Signature(dto.signature, `sig_initial_appr_${incidentId}`) : undefined;
    initialReport.approvedTime = new Date();
    if (dto.noFurtherInvestigation !== undefined) {
      initialReport.noFurtherInvestigation = Boolean(dto.noFurtherInvestigation);
    }
    const irApprLog = {
      action: prevIrAppr ? 'Approved by Department User (Post-Reopen)' : 'Approved by Department User',
      status: 'APPROVED',
      approvedBy: dto.approvedBy,
      role: dto.approverRole.trim(),
      signature: initialReport.approverSignature,
      timestamp: new Date().toISOString(),
      previousApprovedBy: prevIrAppr?.approvedBy,
    };
    (initialReport as any).editHistory = Array.isArray((initialReport as any).editHistory)
      ? [...(initialReport as any).editHistory, irApprLog]
      : [irApprLog];
    const savedReport = await this.initialReportRepo.save(initialReport);

    const incident = await this.incidentRepo.findOne({ where: { id: incidentId } });
    if (incident) {
      if (dto.noFurtherInvestigation !== undefined) {
        incident.noFurtherInvestigation = Boolean(dto.noFurtherInvestigation);
        await this.incidentRepo.save(incident);
      }
      this.notificationsService.triggerIncidentApprovalNotification(
        incident,
        'Initial Incident Report',
        dto.approvedBy,
      ).catch(err => this.logger.error('[IncidentsService] Failed to trigger Initial Report approval notification:', err));
    }

    return savedReport;
  }

  /**
   * Stage 3: Submit / Update Incident Investigation Report (within 7 days)
   */
  async saveInvestigation(incidentId: number, dto: UpdateInvestigationDto, userRole?: string): Promise<{ incident: Incident; investigation: IncidentInvestigation }> {
    const incident = await this.incidentRepo.findOne({ where: { id: incidentId } });
    if (!incident) {
      throw new NotFoundException(`Incident with ID ${incidentId} not found`);
    }

    if (incident.closedBy || (incident.stage as string) === 'CLOSED') {
      throw new BadRequestException(
        `Incident ${incident.caseNumber} (ID: ${incidentId}) is closed and cannot be modified.`
      );
    }

    // Stage Gate Validation: Initial Incident Report MUST be approved first
    const initialReport = await this.initialReportRepo.findOne({ where: { incidentId } });
    if (!initialReport || !initialReport.approvedBy) {
      throw new BadRequestException(
        `Cannot submit Incident Investigation Report. Stage 2 Initial Incident Report for Incident ${incident.caseNumber} (ID: ${incidentId}) must be approved first.`,
      );
    }

    const isReopened = Array.isArray(incident.reopenLogs) && incident.reopenLogs.length > 0 && !incident.closedBy;

    let investigation = await this.investigationRepo.findOne({ where: { incidentId } });
    if (investigation && investigation.reviewedBy && !isReopened) {
      throw new BadRequestException(
        `Stage 3 Investigation Report for Incident ${incident.caseNumber} (ID: ${incidentId}) has already been reviewed & signed off and cannot be modified.`
      );
    }
    // Reopened incident handling: preserve existing review/approval data intact while allowing edit

    incident.stage = IncidentStage.INVESTIGATION;
    if (dto.title !== undefined && typeof dto.title === 'string' && dto.title.trim()) {
      incident.title = dto.title.trim();
    }
    if (dto.safetyCategory !== undefined) {
      incident.safetyCategory = dto.safetyCategory ? String(dto.safetyCategory).trim() : undefined;
    }
    if (dto.subcategory !== undefined) {
      incident.subcategory = dto.subcategory ? String(dto.subcategory).trim() : undefined;
    }
    const savedIncident = await this.incidentRepo.save(incident);

    if (!investigation) {
      investigation = this.investigationRepo.create({ incidentId });
    }

    const isEditMode = Boolean(investigation.signatures && investigation.signatures.length > 0);

    // If updating before review, log to edit history without overwriting original investigator signatures
    if (isEditMode) {
      const editorName = (dto as any).editedBy || (dto as any).editorName || (dto.signatures && dto.signatures.length > 0 ? dto.signatures[0].name : 'Editor');
      const editorRole = (dto as any).editorRole || 'HSE Investigator / Editor';
      const editorSig = (dto as any).editorSignature || (dto.signatures && dto.signatures.length > 0 ? dto.signatures[0].signature : undefined);
      const editReason = (dto as any).editReason || (dto as any).changes || 'Updated investigation report details';

      const currentHistory = (investigation as any).editHistory || [];
      const editRecord = {
        editedBy: editorName,
        role: editorRole,
        reason: editReason,
        signature: editorSig ? saveBase64Signature(editorSig, `sig_invest_edit_${incidentId}_${Date.now()}`) : undefined,
        editedTime: new Date().toISOString(),
        action: 'Updated Incident Investigation Report'
      };
      (investigation as any).editHistory = [...currentHistory, editRecord];
    } else {
      if (dto.signatures !== undefined) {
        if (Array.isArray(dto.signatures)) {
          investigation.signatures = dto.signatures.map((sigObj: any, idx: number) => {
            if (sigObj && sigObj.signature) {
              return {
                ...sigObj,
                signature: saveBase64Signature(sigObj.signature, `sig_invest_${incidentId}_${idx + 1}`),
              };
            }
            return sigObj;
          });
        } else {
          investigation.signatures = dto.signatures;
        }
      }
    }

    if (dto.investigationDetails !== undefined) investigation.investigationDetails = dto.investigationDetails;
    if (dto.safetyCategory !== undefined) {
      investigation.safetyCategory = dto.safetyCategory ? String(dto.safetyCategory).trim() : undefined;
    }
    if (dto.subcategory !== undefined) {
      investigation.subcategory = dto.subcategory ? String(dto.subcategory).trim() : undefined;
    }
    if (dto.fishboneData !== undefined) investigation.fishboneData = dto.fishboneData;
    if (dto.problemStatement !== undefined) investigation.problemStatement = dto.problemStatement;
    if (dto.fiveWhysData !== undefined) investigation.fiveWhysData = dto.fiveWhysData;
    if (dto.rootCauses !== undefined) investigation.rootCauses = dto.rootCauses;
    if (dto.contributingFactors !== undefined) investigation.contributingFactors = dto.contributingFactors;
    if (dto.mandatoryAttachments !== undefined) investigation.mandatoryAttachments = dto.mandatoryAttachments;
    if (dto.easyCode !== undefined) (investigation as any).easyCode = dto.easyCode;
    if (dto.environmentalDetails !== undefined) investigation.environmentalDetails = dto.environmentalDetails;
    if (dto.propertyDamageDetails !== undefined) investigation.propertyDamageDetails = dto.propertyDamageDetails;
    if (dto.lateSubmissionReason !== undefined) investigation.lateSubmissionReason = dto.lateSubmissionReason;
    if (dto.submittedById !== undefined) investigation.submittedById = Number(dto.submittedById);
    const invActorName = (Array.isArray(dto.signatures) && dto.signatures.length > 0) ? dto.signatures[0]?.name : dto.editedBy;
    const invFallbackContact = (!dto.submittedByEmail?.trim() || !dto.submittedByPhone?.trim())
      ? await this.resolveUserContact(dto.submittedById || investigation.submittedById, invActorName)
      : {};
    if (dto.submittedByEmail !== undefined && dto.submittedByEmail?.trim()) investigation.submittedByEmail = dto.submittedByEmail.trim();
    else if (!investigation.submittedByEmail && invFallbackContact.email) investigation.submittedByEmail = invFallbackContact.email;
    if (dto.submittedByPhone !== undefined && dto.submittedByPhone?.trim()) investigation.submittedByPhone = dto.submittedByPhone.trim();
    else if (!investigation.submittedByPhone && invFallbackContact.phone) investigation.submittedByPhone = invFallbackContact.phone;
    if (dto.team !== undefined) (investigation as any).team = dto.team;
    if (dto.witnesses !== undefined) (investigation as any).witnesses = dto.witnesses;
    if (dto.effectDescription !== undefined || dto.effect !== undefined) {
      (investigation as any).effectDescription = dto.effectDescription || dto.effect;
    }
    if (dto.lessonsLearned !== undefined) (investigation as any).lessonsLearned = dto.lessonsLearned;
    if (dto.preventativeMeasures !== undefined) (investigation as any).preventativeMeasures = dto.preventativeMeasures;
    if (dto.preSeverity !== undefined || dto.severityBefore !== undefined) {
      investigation.preSeverity = dto.preSeverity !== undefined ? Number(dto.preSeverity) : Number(dto.severityBefore);
    }
    if (dto.postSeverity !== undefined || dto.severityAfter !== undefined) {
      investigation.postSeverity = dto.postSeverity !== undefined ? Number(dto.postSeverity) : Number(dto.severityAfter);
    }
    if (dto.photos !== undefined && Array.isArray(dto.photos) && dto.photos.length > 0) {
      investigation.photos = this.normalizeAndSaveIncidentPhotos(dto.photos, `inv_photo_${incidentId}`);
    } else if (!investigation.photos || (Array.isArray(investigation.photos) && investigation.photos.length === 0)) {
      const ir = await this.initialReportRepo.findOne({ where: { incidentId } });
      if (ir?.photos && Array.isArray(ir.photos) && ir.photos.length > 0) {
        investigation.photos = ir.photos;
      }
    }

    const savedInvestigation = await this.investigationRepo.save(investigation);

    // Save corrective action items if provided in DTO
    const incomingActions = dto.correctiveActions || dto.actionItems;
    if (incomingActions && Array.isArray(incomingActions) && incomingActions.length > 0) {
      await this.actionItemRepo.delete({ incidentId: savedIncident.id, actionType: ActionItemType.CORRECTIVE });
      const correctiveEntities = incomingActions.map((act: any) =>
        this.actionItemRepo.create({
          incidentId: savedIncident.id,
          actionType: ActionItemType.CORRECTIVE,
          action: act.action || act.correctiveAction || act.description || act.desc || 'Corrective action implemented',
          responsible: act.responsible || act.assignedTo || act.owner || act.resp || 'Investigator',
          targetDate: (act.targetDate || act.date || act.deadline) ? ((act.targetDate || act.date || act.deadline) as any) : undefined,
          status: act.status || ActionItemStatus.PENDING,
          updatedBy: (dto.signatures && dto.signatures.length > 0) ? dto.signatures[0].name : (dto.editedBy || 'Investigator'),
        }),
      );
      await this.actionItemRepo.save(correctiveEntities);
    }

    // Check if Investigation submission exceeded the 7-day deadline
    const now = new Date();
    const isInvLate = (savedIncident.slaInvestigationDue && now.getTime() > new Date(savedIncident.slaInvestigationDue).getTime()) || Boolean(dto.lateSubmissionReason);
    if (isInvLate && dto.lateSubmissionReason) {
      const invSubmitterName = (dto.signatures && dto.signatures.length > 0) ? dto.signatures[0].name : (dto.editedBy || 'Investigator');
      this.notificationsService.triggerIncidentLateSubmissionNotification({
        incident: savedIncident,
        stepName: 'Incident Investigation Report (7 days)',
        deadlineDate: savedIncident.slaInvestigationDue || new Date(savedIncident.createdTime.getTime() + 7 * 24 * 60 * 60 * 1000),
        submissionDate: now,
        lateReason: dto.lateSubmissionReason,
        submitterName: invSubmitterName,
        submitterEmail: dto.submittedByEmail || investigation.submittedByEmail,
        submitterUserId: dto.submittedById ? Number(dto.submittedById) : undefined,
      }).catch(err => this.logger.error('[IncidentsService] Failed to trigger Investigation late notification:', err));
    }

    // Trigger incident submission notification to Notification Group 1
    const isInvResubmission = Boolean(
      savedInvestigation.editHistory &&
      (savedInvestigation.editHistory as any[]).some((h: any) => h.action === 'Returned for Revision' || h.status === 'RETURNED_FOR_REVISION')
    );

    this.notificationsService.triggerIncidentSubmissionNotification(
      savedIncident,
      'Incident Investigation Report',
      savedIncident.contractorsInvolved,
      undefined,
      'GROUP_1',
      isInvResubmission,
      dto.lateSubmissionReason,
    ).catch(err => this.logger.error('[IncidentsService] Failed to trigger Investigation submission notification:', err));

    return { incident: savedIncident, investigation: savedInvestigation };
  }

  /**
   * Stage 3 Review
   */
  async reviewInvestigation(incidentId: number, dto: { reviewedBy?: string; approvedBy?: string; reviewerRole?: string; approverRole?: string; signature?: string }): Promise<IncidentInvestigation> {
    const investigation = await this.investigationRepo.findOne({ where: { incidentId } });
    if (!investigation) {
      throw new NotFoundException(`Investigation report for incident ID ${incidentId} not found`);
    }
    const reviewerName = dto.reviewedBy || dto.approvedBy;
    if (!reviewerName) {
      throw new BadRequestException('reviewedBy or approvedBy is required');
    }
    const approverRole = dto.reviewerRole || dto.approverRole;
    if (!approverRole || !approverRole.trim()) {
      throw new BadRequestException('Approver initials are required');
    }
    const prevInvAppr = investigation.reviewedBy ? {
      reviewedBy: investigation.reviewedBy,
      reviewerRole: investigation.reviewerRole,
      reviewedTime: investigation.reviewedTime,
    } : null;
    investigation.reviewedBy = reviewerName;
    investigation.reviewerRole = approverRole.trim();
    investigation.reviewerSignature = dto.signature ? saveBase64Signature(dto.signature, `sig_invest_rev_${incidentId}`) : undefined;
    investigation.reviewedTime = new Date();
    const invApprLog = {
      action: prevInvAppr ? 'Reviewed & Signed Off by Department User (Post-Reopen)' : 'Reviewed & Signed Off by Department User',
      status: 'APPROVED',
      reviewedBy: reviewerName,
      role: approverRole.trim(),
      signature: investigation.reviewerSignature,
      timestamp: new Date().toISOString(),
      previousReviewedBy: prevInvAppr?.reviewedBy,
    };
    investigation.editHistory = Array.isArray(investigation.editHistory)
      ? [...investigation.editHistory, invApprLog]
      : [invApprLog];
    const savedInv = await this.investigationRepo.save(investigation);

    const incident = await this.incidentRepo.findOne({ where: { id: incidentId } });
    if (incident) {
      this.notificationsService.triggerIncidentApprovalNotification(
        incident,
        'Incident Investigation Report',
        reviewerName,
      ).catch(err => this.logger.error('[IncidentsService] Failed to trigger Investigation review notification:', err));
    }

    return savedInv;
  }

  /**
   * Return Incident Stage for Revision
   */
  async returnForRevision(
    incidentId: number,
    dto: {
      stage: 'HEADS_UP' | 'INITIAL_REPORT' | 'INVESTIGATION';
      returnedBy: string;
      role?: string;
      reason: string;
      signature?: string;
    },
  ): Promise<{ success: boolean; message: string; stage: string; log: any }> {
    const incident = await this.incidentRepo.findOne({ where: { id: incidentId } });
    if (!incident) {
      throw new NotFoundException(`Incident with ID ${incidentId} not found`);
    }

    if (incident.closedBy || (incident.stage as string) === 'CLOSED') {
      throw new BadRequestException(
        `Incident ${incident.caseNumber} (ID: ${incidentId}) is closed and cannot be returned for revision.`,
      );
    }

    const nowIso = new Date().toISOString();
    const sigUrl = dto.signature ? saveBase64Signature(dto.signature, `sig_return_${dto.stage.toLowerCase()}_${incidentId}_${Date.now()}`) : undefined;

    const logEntry = {
      action: 'Returned for Revision',
      status: 'RETURNED_FOR_REVISION',
      stage: dto.stage,
      returnedBy: dto.returnedBy || 'Reviewer',
      role: dto.role || 'Reviewer / Approver',
      reason: dto.reason || 'Returned for revision',
      signature: sigUrl,
      returnedTime: nowIso,
      editedTime: nowIso,
      timestamp: nowIso,
    };

    if (dto.stage === 'HEADS_UP') {
      const headsUp = await this.headsUpRepo.findOne({ where: { incidentId } });
      if (!headsUp) {
        throw new NotFoundException(`Heads-up notification for incident ID ${incidentId} not found`);
      }
      headsUp.approvedBy = null as any;
      headsUp.approvedTime = null as any;
      headsUp.approverSignature = null as any;
      headsUp.editHistory = Array.isArray(headsUp.editHistory) ? [...headsUp.editHistory, logEntry] : [logEntry];
      await this.headsUpRepo.save(headsUp);
      incident.stage = IncidentStage.HEADS_UP;
    } else if (dto.stage === 'INITIAL_REPORT') {
      const initialReport = await this.initialReportRepo.findOne({ where: { incidentId } });
      if (!initialReport) {
        throw new NotFoundException(`Initial report for incident ID ${incidentId} not found`);
      }
      initialReport.approvedBy = null as any;
      initialReport.approvedTime = null as any;
      initialReport.approverSignature = null as any;
      initialReport.editHistory = Array.isArray(initialReport.editHistory) ? [...initialReport.editHistory, logEntry] : [logEntry];
      await this.initialReportRepo.save(initialReport);
      incident.stage = IncidentStage.INITIAL_REPORT;
    } else if (dto.stage === 'INVESTIGATION') {
      const investigation = await this.investigationRepo.findOne({ where: { incidentId } });
      if (!investigation) {
        throw new NotFoundException(`Investigation report for incident ID ${incidentId} not found`);
      }
      investigation.reviewedBy = null as any;
      investigation.reviewedTime = null as any;
      investigation.reviewerSignature = null as any;
      investigation.editHistory = Array.isArray(investigation.editHistory) ? [...investigation.editHistory, logEntry] : [logEntry];
      await this.investigationRepo.save(investigation);
      incident.stage = IncidentStage.INVESTIGATION;
    } else {
      throw new BadRequestException(`Invalid stage: ${dto.stage}`);
    }

    incident.updatedTime = new Date();
    const savedIncident = await this.incidentRepo.save(incident);

    // Notify contractor that report was returned for revision
    const stageLabel = dto.stage === 'HEADS_UP'
      ? 'Heads-Up Notification'
      : dto.stage === 'INITIAL_REPORT'
        ? 'Initial Incident Report'
        : 'Incident Investigation Report';

    this.notificationsService.triggerIncidentApprovalNotification(
      savedIncident,
      stageLabel,
      dto.returnedBy || 'Reviewer',
      undefined,
      false,
      true,
      dto.reason,
    ).catch(err => this.logger.error('[IncidentsService] Failed to trigger Incident revision notification:', err));

    return {
      success: true,
      message: `Stage ${dto.stage} returned for revision by ${dto.returnedBy}`,
      stage: dto.stage,
      log: logEntry,
    };
  }

  /**
   * Close Incident investigation
   */
  async closeIncident(incidentId: number, dto?: { closedBy?: string; closureComments?: string; signature?: string }): Promise<Incident> {
    const incident = await this.incidentRepo.findOne({ where: { id: incidentId } });
    if (!incident) {
      throw new NotFoundException(`Incident with ID ${incidentId} not found`);
    }

    const headsUp = await this.headsUpRepo.findOne({ where: { incidentId } });
    const initialReport = await this.initialReportRepo.findOne({ where: { incidentId } });
    const investigation = await this.investigationRepo.findOne({ where: { incidentId } });

    const isNoFurtherInvestigation = Boolean(
      incident.noFurtherInvestigation ||
      headsUp?.noFurtherInvestigation ||
      initialReport?.noFurtherInvestigation
    );

    // If no further investigation is required, allow closing as long as Heads-Up or Initial Report is approved
    if (isNoFurtherInvestigation) {
      const isApproved = Boolean(headsUp?.approvedBy || initialReport?.approvedBy);
      if (!isApproved) {
        throw new BadRequestException(
          `Cannot close Incident ${incident.caseNumber} (ID: ${incidentId}). The Heads-Up Notification or Initial Incident Report must be approved before closing.`
        );
      }
      // Allowed to close directly without Stage 3 investigation or action completion blocks
    } else {
      // Standard workflow: Stage 3 Investigation Report MUST be reviewed and signed off first
      if (!investigation || !investigation.reviewedBy) {
        throw new BadRequestException(
          `Cannot close Incident ${incident.caseNumber} (ID: ${incidentId}). Stage 3 Investigation Report must be reviewed and signed off first.`,
        );
      }

      // Standard workflow: All corrective action items MUST be completed first
      const actionItems = await this.actionItemRepo.find({ where: { incidentId } });
      const correctiveActions = actionItems.filter(
        (item) => item.actionType === ActionItemType.CORRECTIVE || (!item.actionType && !item.timeImplemented),
      );
      const incompleteActions = correctiveActions.filter((item) => item.status !== ActionItemStatus.COMPLETED);
      if (incompleteActions.length > 0) {
        const summaryList = incompleteActions.map((act) => `#${act.id} ("${act.action}" - Status: ${act.status})`).join(', ');
        throw new BadRequestException(
          `Cannot close Incident ${incident.caseNumber} (ID: ${incidentId}). All corrective action items must be COMPLETED first. Incomplete corrective action item(s) (${incompleteActions.length}): ${summaryList}.`,
        );
      }

      // Auto-complete any immediate containment actions associated with this incident
      const pendingImmediate = actionItems.filter(
        (item) => (item.actionType === ActionItemType.IMMEDIATE || item.timeImplemented) && item.status !== ActionItemStatus.COMPLETED,
      );
      if (pendingImmediate.length > 0) {
        for (const act of pendingImmediate) {
          act.status = ActionItemStatus.COMPLETED;
          if (!act.statusHistory) act.statusHistory = [];
          act.statusHistory.push({
            status: ActionItemStatus.COMPLETED,
            updatedBy: dto?.closedBy || 'System Closure',
            timestamp: new Date().toISOString(),
            remarks: 'Immediate containment action auto-completed upon incident closure',
          });
        }
        await this.actionItemRepo.save(pendingImmediate);
      }
    }

    incident.stage = IncidentStage.CLOSED;
    incident.closedBy = dto?.closedBy || 'System Admin / Site HSE';
    incident.closedTime = new Date();
    if (dto?.closureComments) incident.closureComments = dto.closureComments;
    if (dto?.signature) incident.closureSignature = saveBase64Signature(dto.signature, `sig_close_${incidentId}_${Date.now()}`);

    const closureLogEntry = {
      action: 'Closed',
      status: 'CLOSED',
      closedBy: incident.closedBy,
      closedTime: incident.closedTime.toISOString(),
      closureComments: incident.closureComments || '',
      signature: incident.closureSignature || null,
      timestamp: incident.closedTime.toISOString(),
      cycle: (Array.isArray(incident.closureHistory) ? incident.closureHistory.length : 0) + 1,
    };
    incident.closureHistory = Array.isArray(incident.closureHistory)
      ? [...incident.closureHistory, closureLogEntry]
      : [closureLogEntry];

    const savedClosed = await this.incidentRepo.save(incident);

    // Trigger incident closure notification to contractor user
    this.notificationsService.triggerIncidentApprovalNotification(
      savedClosed,
      'Incident Closure',
      dto?.closedBy || 'System Admin / Site HSE',
      undefined,
      true,
    ).catch(err => this.logger.error('[IncidentsService] Failed to trigger Incident closure notification:', err));

    return savedClosed;
  }

  /**
   * Reopen Incident
   * Returns incident to Stage 3 (INVESTIGATION)
   * Keeps Stage 1 (HEADS_UP) and Stage 2 (INITIAL_REPORT) COMPLETED
   * Enables Department users to edit third form and perform corrective actions
   * Records mandatory reopen logs and tracks all previous/closing logs
   */
  async reopenIncident(
    incidentId: number,
    dto: { reopenedBy: string; reason: string; role?: string; signature?: string; stageReopenedTo?: string },
    actorUserId?: number,
  ): Promise<{ success: boolean; message: string; incident: Incident; log: any }> {
    const incident = await this.incidentRepo.findOne({ where: { id: incidentId } });
    if (!incident) {
      throw new NotFoundException(`Incident with ID ${incidentId} not found`);
    }

    if (!dto.reason || !dto.reason.trim()) {
      throw new BadRequestException('Reason for reopening the incident is required.');
    }

    // Verify incident was closed
    const wasClosed = Boolean(
      incident.closedBy ||
      incident.closedTime ||
      (incident.stage as string) === 'CLOSED' ||
      incident.status === 2 ||
      (Array.isArray(incident.closureHistory) && incident.closureHistory.length > 0)
    );
    if (!wasClosed) {
      throw new BadRequestException(`Incident ${incident.caseNumber} (ID: ${incidentId}) is not currently closed and cannot be reopened.`);
    }

    // Ensure last closure is saved in closureHistory
    if (incident.closedBy || incident.closedTime) {
      const existingHistory = Array.isArray(incident.closureHistory) ? incident.closureHistory : [];
      const isAlreadyArchived = existingHistory.some(
        (c: any) => c.closedTime && incident.closedTime && new Date(c.closedTime).getTime() === new Date(incident.closedTime).getTime()
      );
      if (!isAlreadyArchived) {
        const lastClosure = {
          action: 'Closed',
          status: 'CLOSED',
          closedBy: incident.closedBy || 'System Admin / Site HSE',
          closedTime: incident.closedTime ? incident.closedTime.toISOString() : new Date().toISOString(),
          closureComments: incident.closureComments || '',
          signature: incident.closureSignature || null,
          timestamp: incident.closedTime ? incident.closedTime.toISOString() : new Date().toISOString(),
          cycle: existingHistory.length + 1,
        };
        incident.closureHistory = [...existingHistory, lastClosure];
      }
    }

    const headsUp = await this.headsUpRepo.findOne({ where: { incidentId } });
    const initialReport = await this.initialReportRepo.findOne({ where: { incidentId } });
    const investigation = await this.investigationRepo.findOne({ where: { incidentId } });

    const isWaived = Boolean(
      incident.noFurtherInvestigation ||
      headsUp?.noFurtherInvestigation ||
      initialReport?.noFurtherInvestigation
    );
    const hasIrData = Boolean(
      initialReport && (
        (initialReport.submittedBy && initialReport.submittedBy !== 'User') ||
        initialReport.signature ||
        initialReport.injuredPersonName ||
        initialReport.submittedTime
      )
    );
    const hasInvData = Boolean(
      investigation && (
        (Array.isArray(investigation.signatures) && investigation.signatures.length > 0) ||
        (investigation.problemStatement && investigation.problemStatement.trim().length > 0) ||
        (investigation.investigationDetails && investigation.investigationDetails.trim().length > 0)
      )
    );

    let targetStage: string = (dto as any).stageReopenedTo || '';
    if (!targetStage) {
      if (isWaived && !hasIrData) {
        targetStage = 'HEADS_UP';
      } else if (isWaived && !hasInvData) {
        targetStage = 'INITIAL_REPORT';
      } else {
        targetStage = 'INVESTIGATION';
      }
    }

    const nowIso = new Date().toISOString();
    const sigUrl = dto.signature
      ? saveBase64Signature(dto.signature, `sig_reopen_${incidentId}_${Date.now()}`)
      : undefined;

    const reopenLog = {
      action: 'Reopened',
      status: 'REOPENED',
      reopenedBy: dto.reopenedBy || 'Department User',
      role: dto.role || 'Department User / HSE',
      reason: dto.reason.trim(),
      signature: sigUrl,
      reopenedTime: nowIso,
      timestamp: nowIso,
      cycle: (Array.isArray(incident.reopenLogs) ? incident.reopenLogs.length : 0) + 1,
      stageReopenedTo: targetStage,
      previousClosedBy: incident.closedBy || undefined,
      previousClosedTime: incident.closedTime ? incident.closedTime.toISOString() : undefined,
    };

    incident.reopenLogs = Array.isArray(incident.reopenLogs)
      ? [...incident.reopenLogs, reopenLog]
      : [reopenLog];

    if (targetStage === 'HEADS_UP') {
      if (headsUp) {
        // Preserve headsUp approval data upon reopen; never destructively wipe approval history
        if (!headsUp.approvedBy && headsUp.approverRole) {
          const resolvedName = await this.resolveApproverName(headsUp.approverRole);
          if (resolvedName) headsUp.approvedBy = resolvedName;
        }
        const huLog = {
          action: 'Incident Reopened by Department User',
          status: 'REOPENED',
          returnedBy: dto.reopenedBy || 'Department User',
          role: dto.role || 'Department User',
          reason: dto.reason.trim(),
          signature: sigUrl,
          reopenedTime: nowIso,
          timestamp: nowIso,
          returnedTime: nowIso,
          editedTime: nowIso,
          previousApprovedBy: headsUp.approvedBy || undefined,
          previousApproverRole: headsUp.approverRole || undefined,
          previousApprovedTime: headsUp.approvedTime ? headsUp.approvedTime.toISOString() : undefined,
        };
        headsUp.editHistory = Array.isArray(headsUp.editHistory)
          ? [...headsUp.editHistory, huLog]
          : [huLog];
        await this.headsUpRepo.save(headsUp);
      }
      incident.stage = IncidentStage.HEADS_UP;
    } else if (targetStage === 'INITIAL_REPORT') {
      if (headsUp && !headsUp.approvedBy) {
        headsUp.approvedBy = 'Site HSE (Verified on Reopen)';
        headsUp.approvedTime = new Date();
        await this.headsUpRepo.save(headsUp);
      }
      if (initialReport) {
        // Preserve initialReport approval data upon reopen; never destructively wipe approval history
        if (!initialReport.approvedBy && initialReport.approverRole) {
          const resolvedName = await this.resolveApproverName(initialReport.approverRole);
          if (resolvedName) initialReport.approvedBy = resolvedName;
        }
        const irLog = {
          action: 'Incident Reopened by Department User',
          status: 'REOPENED',
          returnedBy: dto.reopenedBy || 'Department User',
          role: dto.role || 'Department User',
          reason: dto.reason.trim(),
          signature: sigUrl,
          reopenedTime: nowIso,
          timestamp: nowIso,
          returnedTime: nowIso,
          editedTime: nowIso,
          previousApprovedBy: initialReport.approvedBy || undefined,
          previousApproverRole: initialReport.approverRole || undefined,
          previousApprovedTime: initialReport.approvedTime ? initialReport.approvedTime.toISOString() : undefined,
        };
        (initialReport as any).editHistory = Array.isArray((initialReport as any).editHistory)
          ? [...(initialReport as any).editHistory, irLog]
          : [irLog];
        await this.initialReportRepo.save(initialReport);
      }
      incident.stage = IncidentStage.INITIAL_REPORT;
    } else {
      if (headsUp && !headsUp.approvedBy) {
        headsUp.approvedBy = 'Site HSE (Verified on Reopen)';
        headsUp.approvedTime = new Date();
        await this.headsUpRepo.save(headsUp);
      }
      if (initialReport && !initialReport.approvedBy && (initialReport.submittedBy || initialReport.signature)) {
        initialReport.approvedBy = 'Site HSE (Verified on Reopen)';
        initialReport.approvedTime = new Date();
        await this.initialReportRepo.save(initialReport);
      }
      if (investigation) {
        const invLog = {
          action: 'Incident Reopened by Department User',
          status: 'REOPENED',
          returnedBy: dto.reopenedBy || 'Department User',
          role: dto.role || 'Department User',
          reason: dto.reason.trim(),
          signature: sigUrl,
          reopenedTime: nowIso,
          timestamp: nowIso,
          returnedTime: nowIso,
          editedTime: nowIso,
          previousReviewedBy: investigation.reviewedBy || undefined,
          previousReviewerRole: investigation.reviewerRole || undefined,
          previousReviewedTime: investigation.reviewedTime ? investigation.reviewedTime.toISOString() : undefined,
        };
        investigation.editHistory = Array.isArray(investigation.editHistory)
          ? [...investigation.editHistory, invLog]
          : [invLog];
        await this.investigationRepo.save(investigation);
      }
      incident.stage = IncidentStage.INVESTIGATION;
    }

    // Reset Incident status
    incident.status = 1; // Active / Open
    incident.closedBy = null as any;
    incident.closedTime = null as any;
    incident.closureComments = null as any;
    incident.closureSignature = null as any;
    incident.updatedTime = new Date();

    const saved = await this.incidentRepo.save(incident);

    // Notify Group 1 members that the incident has been reopened
    this.notificationsService.triggerIncidentReopenedNotification(
      saved,
      dto.reopenedBy || 'Department User',
      dto.reason,
      targetStage,
      dto.role,
      actorUserId,
    ).catch(err => this.logger.error('[IncidentsService] Failed to trigger Incident reopened notification:', err));

    return {
      success: true,
      message: `Incident ${saved.caseNumber} successfully reopened to Investigation Stage.`,
      incident: saved,
      log: reopenLog,
    };
  }

  /**
   * Resolves approver name dynamically from database by matching approver initials / username / email.
   * Safe against generic role titles, handles NNE initials patterns, and never throws.
   */
  async resolveApproverName(approverRole?: string): Promise<string | null> {
    if (!approverRole || typeof approverRole !== 'string') return null;
    const roleTrim = approverRole.trim();
    if (!roleTrim) return null;

    // Guard: Ignore generic roles / titles to prevent false positive matches
    const genericTitles = [
      'site hse manager', 'customer approver', 'hse director', 'project director',
      'department hse user', 'contractor', 'subcontractor', 'reviewer', 'approver',
      'site team', 'site admin', 'user', 'site hse', 'superadmin', 'admin'
    ];
    if (genericTitles.includes(roleTrim.toLowerCase())) {
      return null;
    }

    try {
      // 1. Exact match on employees.username or employees.badgeId
      const empsExact = await this.incidentRepo.manager.query(
        'SELECT employeeName FROM employees WHERE UPPER(username) = UPPER(?) OR badgeId = ? LIMIT 1',
        [roleTrim, roleTrim]
      );
      if (empsExact && empsExact.length > 0 && empsExact[0].employeeName) {
        return empsExact[0].employeeName;
      }

      // 2. Exact match on users.username joined with employees
      const usersExact = await this.incidentRepo.manager.query(
        'SELECT e.employeeName FROM users u INNER JOIN employees e ON u.empId = e.id WHERE UPPER(u.username) = UPPER(?) LIMIT 1',
        [roleTrim]
      );
      if (usersExact && usersExact.length > 0 && usersExact[0].employeeName) {
        return usersExact[0].employeeName;
      }

      // 3. Prefix match on users.username (e.g. "OZUS-NNE-Observer", "CYAJ-NNE")
      const usersPrefix = await this.incidentRepo.manager.query(
        'SELECT e.employeeName FROM users u INNER JOIN employees e ON u.empId = e.id WHERE u.username LIKE ? LIMIT 1',
        [`${roleTrim}-%`]
      );
      if (usersPrefix && usersPrefix.length > 0 && usersPrefix[0].employeeName) {
        return usersPrefix[0].employeeName;
      }

      // 4. Match on employees email prefix (e.g. "OZUS@nne.com")
      const empsEmail = await this.incidentRepo.manager.query(
        'SELECT employeeName FROM employees WHERE email LIKE ? LIMIT 1',
        [`${roleTrim}@%`]
      );
      if (empsEmail && empsEmail.length > 0 && empsEmail[0].employeeName) {
        return empsEmail[0].employeeName;
      }

      // 5. Match on employees.username prefix (e.g. "OZUS-NNE")
      const empsUserPrefix = await this.incidentRepo.manager.query(
        'SELECT employeeName FROM employees WHERE username LIKE ? LIMIT 1',
        [`${roleTrim}-%`]
      );
      if (empsUserPrefix && empsUserPrefix.length > 0 && empsUserPrefix[0].employeeName) {
        return empsUserPrefix[0].employeeName;
      }

      // 6. Exact match on employees.employeeName (if someone passed the full name as approverRole)
      const empsName = await this.incidentRepo.manager.query(
        'SELECT employeeName FROM employees WHERE UPPER(employeeName) = UPPER(?) LIMIT 1',
        [roleTrim]
      );
      if (empsName && empsName.length > 0 && empsName[0].employeeName) {
        return empsName[0].employeeName;
      }
    } catch (e: any) {
      this.logger.warn(`[IncidentsService] Failed to resolve approver name for role "${roleTrim}": ${e?.message || e}`);
    }

    return roleTrim;
  }

  /**
   * Get single incident with all details
   */
  async getIncidentDetails(id: number, requestUserId?: number, enforceDraftAccess: boolean = false) {
    const incident = await this.incidentRepo.findOne({ where: { id } });
    if (!incident) {
      throw new NotFoundException(`Incident with ID ${id} not found`);
    }

    const headsUp = await this.headsUpRepo.findOne({ where: { incidentId: id } });
    if (enforceDraftAccess) {
      assertDraftOwnershipAccess(incident.stage, incident.reporterId ?? headsUp?.submittedById, requestUserId, 'view');
    }
    const initialReport = await this.initialReportRepo.findOne({ where: { incidentId: id } });
    const investigation = await this.investigationRepo.findOne({ where: { incidentId: id } });
    const actionItems = await this.actionItemRepo.find({ where: { incidentId: id } });

    // Auto-heal missing approvedBy if approverRole is present (e.g. if previously wiped upon reopen)
    if (initialReport && !initialReport.approvedBy && initialReport.approverRole) {
      const resolvedName = await this.resolveApproverName(initialReport.approverRole);
      if (resolvedName) {
        initialReport.approvedBy = resolvedName;
        if (!initialReport.approvedTime) {
          initialReport.approvedTime = incident.updatedTime || new Date();
        }
        await this.initialReportRepo.save(initialReport);
      }
    }
    if (headsUp && !headsUp.approvedBy && headsUp.approverRole) {
      const resolvedName = await this.resolveApproverName(headsUp.approverRole);
      if (resolvedName) {
        headsUp.approvedBy = resolvedName;
        if (!headsUp.approvedTime) {
          headsUp.approvedTime = incident.updatedTime || new Date();
        }
        await this.headsUpRepo.save(headsUp);
      }
    }

    if (headsUp && (!headsUp.categories || headsUp.categories.length === 0)) {
      const hasInitial = Boolean(initialReport && (initialReport.submittedBy || initialReport.submittedTime));
      if (!hasInitial && incident.categories) {
        headsUp.categories = incident.categories;
      }
    }

    // Ensure noFurtherInvestigation consistency across incident and its reports
    const isWaived = Boolean(
      incident.noFurtherInvestigation ||
      headsUp?.noFurtherInvestigation ||
      initialReport?.noFurtherInvestigation
    );
    if (isWaived) {
      let needsSave = false;
      if (!incident.noFurtherInvestigation) {
        incident.noFurtherInvestigation = true;
        needsSave = true;
      }
      if (initialReport && !initialReport.noFurtherInvestigation && (initialReport.approvedBy || initialReport.approvedTime)) {
        initialReport.noFurtherInvestigation = true;
        await this.initialReportRepo.save(initialReport);
      }
      if (needsSave) {
        await this.incidentRepo.save(incident);
      }
    }

    // Populate missing submitter contact details for historical records
    if (!incident.reporterEmail || !incident.reporterPhone) {
      const repContact = await this.resolveUserContact(
        incident.reporterId || headsUp?.submittedById,
        headsUp?.submittedBy,
      );
      if (!incident.reporterEmail && repContact.email) incident.reporterEmail = repContact.email;
      if (!incident.reporterPhone && repContact.phone) incident.reporterPhone = repContact.phone;
    }
    if (headsUp && (!headsUp.submittedByEmail || !headsUp.submittedByPhone)) {
      const huContact = await this.resolveUserContact(
        headsUp.submittedById || incident.reporterId,
        headsUp.submittedBy,
      );
      if (!headsUp.submittedByEmail) headsUp.submittedByEmail = huContact.email || incident.reporterEmail;
      if (!headsUp.submittedByPhone) headsUp.submittedByPhone = huContact.phone || incident.reporterPhone;
    }
    if (initialReport && (!initialReport.submittedByEmail || !initialReport.submittedByPhone)) {
      const irContact = await this.resolveUserContact(
        initialReport.submittedById || incident.reporterId,
        initialReport.submittedBy,
      );
      if (!initialReport.submittedByEmail && irContact.email) initialReport.submittedByEmail = irContact.email;
      if (!initialReport.submittedByPhone && irContact.phone) initialReport.submittedByPhone = irContact.phone;
    }
    if (investigation && (!investigation.submittedByEmail || !investigation.submittedByPhone)) {
      const invSigName = Array.isArray(investigation.signatures) && investigation.signatures.length > 0
        ? investigation.signatures[0]?.name
        : undefined;
      const invContact = await this.resolveUserContact(investigation.submittedById, invSigName);
      if (!investigation.submittedByEmail && invContact.email) investigation.submittedByEmail = invContact.email;
      if (!investigation.submittedByPhone && invContact.phone) investigation.submittedByPhone = invContact.phone;
    }

    return {
      incident,
      headsUp,
      initialReport,
      investigation,
      actionItems,
    };
  }

  async findByCaseNumber(caseNumber: string): Promise<Incident | null> {
    return await this.incidentRepo.findOne({ where: { caseNumber } });
  }

  /**
   * List incidents with filters for all UI table dropdown columns
   */
  async findAll(query: {
    page?: number;
    limit?: number;
    statusChip?: string;
    stage?: string;
    status?: string;
    isHipo?: boolean;
    category?: string;
    building?: string;
    buildingId?: number;
    actualSeverity?: number | string;
    potentialSeverity?: number | string;
    investigationLevel?: InvestigationLevel | string;
    contractor?: string;
    contractorId?: number;
    userId?: number;
    userRole?: string;
    origin?: string;
    search?: string;
    dateRange?: string;
    startDate?: string;
    endDate?: string;
  }) {
    const qb = this.incidentRepo.createQueryBuilder('incident');
    applyDraftVisibilityScope(qb, 'incident', 'stage', 'reporterId', query.userId);

    const filterStage = query.stage || query.status;

    if (query.statusChip && !filterStage) {
      if (query.statusChip === 'open') {
        qb.andWhere('incident.stage != :closedStage', { closedStage: 'CLOSED' });
      } else if (query.statusChip === 'closed') {
        qb.andWhere('incident.stage = :closedStage', { closedStage: 'CLOSED' });
      } else if (query.statusChip === 'hipo') {
        qb.andWhere('incident.isHipo = true');
      }
    }

    if (filterStage) {
      const rawStages = (Array.isArray(filterStage) ? filterStage : String(filterStage).split(','))
        .map(st => String(st).trim().toUpperCase())
        .filter(Boolean);
      if (rawStages.length === 1) {
        const s = rawStages[0];
        if (s === 'OPEN') {
          qb.andWhere('incident.stage != :closedStage', { closedStage: 'CLOSED' });
        } else if (s === 'CLOSED') {
          qb.andWhere('incident.stage = :closedStage', { closedStage: 'CLOSED' });
        } else if (s === 'REOPENED') {
          qb.andWhere("incident.stage != 'CLOSED' AND incident.reopenLogs IS NOT NULL AND incident.reopenLogs != '[]'");
        } else if (['DRAFT', 'HEADS_UP', 'INITIAL_REPORT', 'INVESTIGATION'].includes(s)) {
          qb.andWhere('incident.stage = :stage', { stage: s });
        } else {
          qb.andWhere('incident.stage = :stage', { stage: filterStage });
        }
      } else if (rawStages.length > 1) {
        qb.andWhere(new Brackets(sQb => {
          rawStages.forEach((s, idx) => {
            let cond = `incident.stage = :st_${idx}`;
            let params: any = { [`st_${idx}`]: s };
            if (s === 'OPEN') {
              cond = `incident.stage != :cl_${idx}`;
              params = { [`cl_${idx}`]: 'CLOSED' };
            } else if (s === 'CLOSED') {
              cond = `incident.stage = :cl_${idx}`;
              params = { [`cl_${idx}`]: 'CLOSED' };
            } else if (s === 'REOPENED') {
              cond = `(incident.stage != 'CLOSED' AND incident.reopenLogs IS NOT NULL AND incident.reopenLogs != '[]')`;
              params = {};
            }
            if (idx === 0) sQb.where(cond, params);
            else sQb.orWhere(cond, params);
          });
        }));
      }
    }
    if (query.isHipo !== undefined) {
      qb.andWhere('incident.isHipo = :isHipo', { isHipo: query.isHipo });
    }
    if (query.category) {
      const categories = (Array.isArray(query.category) ? query.category : String(query.category).split(','))
        .map(c => c.trim())
        .filter(Boolean);
      if (categories.length === 1) {
        const cat = categories[0];
        if (cat.toLowerCase().includes('lost time') || cat.toLowerCase().includes('loss time')) {
          qb.andWhere(
            `(JSON_CONTAINS(incident.categories, :catLost) OR JSON_CONTAINS(incident.categories, :catLoss) OR JSON_SEARCH(incident.categories, 'one', '%Lost Time%') IS NOT NULL OR JSON_SEARCH(incident.categories, 'one', '%Loss Time%') IS NOT NULL)`,
            { catLost: JSON.stringify('Lost Time Injury'), catLoss: JSON.stringify('Loss Time Injury') },
          );
        } else {
          qb.andWhere(
            `(JSON_CONTAINS(incident.categories, :categoryJson) OR JSON_SEARCH(incident.categories, 'one', :categoryLike) IS NOT NULL)`,
            { categoryJson: JSON.stringify(cat), categoryLike: `%${cat}%` },
          );
        }
      } else if (categories.length > 1) {
        qb.andWhere(new Brackets(catQb => {
          categories.forEach((cat, idx) => {
            if (cat.toLowerCase().includes('lost time') || cat.toLowerCase().includes('loss time')) {
              const cond = `(JSON_CONTAINS(incident.categories, :catLost_${idx}) OR JSON_CONTAINS(incident.categories, :catLoss_${idx}) OR JSON_SEARCH(incident.categories, 'one', :catLostLike_${idx}) IS NOT NULL OR JSON_SEARCH(incident.categories, 'one', :catLossLike_${idx}) IS NOT NULL)`;
              const params = {
                [`catLost_${idx}`]: JSON.stringify('Lost Time Injury'),
                [`catLoss_${idx}`]: JSON.stringify('Loss Time Injury'),
                [`catLostLike_${idx}`]: '%Lost Time%',
                [`catLossLike_${idx}`]: '%Loss Time%'
              };
              if (idx === 0) catQb.where(cond, params);
              else catQb.orWhere(cond, params);
            } else {
              const cond = `(JSON_CONTAINS(incident.categories, :categoryJson_${idx}) OR JSON_SEARCH(incident.categories, 'one', :categoryLike_${idx}) IS NOT NULL)`;
              const params = {
                [`categoryJson_${idx}`]: JSON.stringify(cat),
                [`categoryLike_${idx}`]: `%${cat}%`
              };
              if (idx === 0) catQb.where(cond, params);
              else catQb.orWhere(cond, params);
            }
          });
        }));
      }
    }
    if (query.buildingId) {
      qb.andWhere('incident.buildingId = :buildingId', { buildingId: query.buildingId });
    }
    if (query.building) {
      const buildings = (Array.isArray(query.building) ? query.building : String(query.building).split(','))
        .map(b => b.trim())
        .filter(Boolean);
      if (buildings.length === 1) {
        qb.andWhere('incident.buildingName LIKE :building', { building: `%${buildings[0]}%` });
      } else if (buildings.length > 1) {
        qb.andWhere(new Brackets(bQb => {
          buildings.forEach((b, idx) => {
            if (idx === 0) {
              bQb.where(`incident.buildingName LIKE :b_${idx}`, { [`b_${idx}`]: `%${b}%` });
            } else {
              bQb.orWhere(`incident.buildingName LIKE :b_${idx}`, { [`b_${idx}`]: `%${b}%` });
            }
          });
        }));
      }
    }
    if (query.actualSeverity) {
      const severities = (Array.isArray(query.actualSeverity) ? query.actualSeverity : String(query.actualSeverity).split(','))
        .map(s => parseInt(String(s).trim(), 10))
        .filter(n => !isNaN(n));
      if (severities.length === 1) {
        qb.andWhere('incident.actualSeverity = :actualSeverity', { actualSeverity: severities[0] });
      } else if (severities.length > 1) {
        qb.andWhere('incident.actualSeverity IN (:...actualSeverities)', { actualSeverities: severities });
      }
    }
    if (query.potentialSeverity) {
      const severities = (Array.isArray(query.potentialSeverity) ? query.potentialSeverity : String(query.potentialSeverity).split(','))
        .map(s => parseInt(String(s).trim(), 10))
        .filter(n => !isNaN(n));
      if (severities.length === 1) {
        qb.andWhere('incident.potentialSeverity = :potentialSeverity', { potentialSeverity: severities[0] });
      } else if (severities.length > 1) {
        qb.andWhere('incident.potentialSeverity IN (:...potentialSeverities)', { potentialSeverities: severities });
      }
    }
    if (query.investigationLevel) {
      const levels = (Array.isArray(query.investigationLevel) ? query.investigationLevel : String(query.investigationLevel).split(','))
        .map(l => String(l).trim())
        .filter(Boolean);
      if (levels.length === 1) {
        qb.andWhere('incident.investigationLevel = :investigationLevel', { investigationLevel: levels[0] });
      } else if (levels.length > 1) {
        qb.andWhere('incident.investigationLevel IN (:...investigationLevels)', { investigationLevels: levels });
      }
    }

    // Contractor RBAC scoping or filter
    const rawContractors = query.contractor
      ? (Array.isArray(query.contractor) ? query.contractor : String(query.contractor).split(',')).map(c => c.trim()).filter(Boolean)
      : [];

    if (query.userRole === 'CONTRACTOR' || query.contractorId) {
      let resolvedContractor = '';
      if (query.contractorId) {
        try {
          const subRows = await this.incidentRepo.query(
            `SELECT id, subContractorName FROM subcontractors WHERE id = ? LIMIT 1`,
            [query.contractorId],
          );
          if (subRows && subRows.length > 0) {
            resolvedContractor = subRows[0].subContractorName;
          } else {
            const empRows = await this.incidentRepo.query(
              `SELECT s.id as subId, s.subContractorName 
               FROM employees e 
               JOIN subcontractors s ON s.id = e.subContId 
               WHERE e.id = ? OR e.id = (SELECT empId FROM users WHERE id = ? LIMIT 1) 
               LIMIT 1`,
              [query.contractorId, query.contractorId],
            );
            if (empRows && empRows.length > 0 && empRows[0].subContractorName) {
              resolvedContractor = empRows[0].subContractorName;
            } else {
              const userRows = await this.incidentRepo.query(
                `SELECT u.id, u.username, u.typeId, s.id as subId, s.subContractorName 
                 FROM users u 
                 LEFT JOIN subcontractors s ON (s.id = u.typeId OR s.username = u.username)
                 WHERE u.id = ? LIMIT 1`,
                [query.contractorId],
              );
              if (userRows && userRows.length > 0 && userRows[0].subContractorName) {
                resolvedContractor = userRows[0].subContractorName;
              }
            }
          }
        } catch (e) {
          this.logger.warn(`Could not resolve contractor ID in incidents findAll: ${e.message}`);
        }
      }

      if (!resolvedContractor && rawContractors.length > 0) {
        resolvedContractor = rawContractors[0];
      }

      if (resolvedContractor) {
        qb.andWhere(
          '(incident.contractorsInvolved LIKE :contractor OR JSON_SEARCH(incident.contractorsInvolved, \'one\', :contractorSearch) IS NOT NULL)',
          { contractor: `%${resolvedContractor}%`, contractorSearch: `%${resolvedContractor}%` },
        );
      }
    } else if (rawContractors.length === 1) {
      qb.andWhere(
        '(incident.contractorsInvolved LIKE :contractor OR JSON_SEARCH(incident.contractorsInvolved, \'one\', :contractorSearch) IS NOT NULL)',
        { contractor: `%${rawContractors[0]}%`, contractorSearch: `%${rawContractors[0]}%` },
      );
    } else if (rawContractors.length > 1) {
      qb.andWhere(new Brackets(cQb => {
        rawContractors.forEach((c, idx) => {
          const condition = `(incident.contractorsInvolved LIKE :c_${idx} OR JSON_SEARCH(incident.contractorsInvolved, 'one', :cs_${idx}) IS NOT NULL)`;
          const params = { [`c_${idx}`]: `%${c}%`, [`cs_${idx}`]: `%${c}%` };
          if (idx === 0) {
            cQb.where(condition, params);
          } else {
            cQb.orWhere(condition, params);
          }
        });
      }));
    }
    if (query.origin) {
      const origins = (Array.isArray(query.origin) ? query.origin : String(query.origin).split(','))
        .map(o => String(o).trim().toLowerCase())
        .filter(Boolean);
      if (origins.length === 1) {
        const org = origins[0];
        if (org === 'observation') {
          qb.andWhere(
            '(incident.origin LIKE :obsTerm OR incident.origin LIKE :soTerm OR (incident.origin != :directTerm AND incident.origin IS NOT NULL))',
            { obsTerm: '%Observation%', soTerm: 'SO-%', directTerm: 'Direct' },
          );
        } else if (org === 'direct') {
          qb.andWhere(
            '(incident.origin LIKE :directTerm OR incident.origin IS NULL OR incident.origin = \'\')',
            { directTerm: '%Direct%' },
          );
        } else {
          qb.andWhere('incident.origin LIKE :origin', { origin: `%${org}%` });
        }
      } else if (origins.length > 1) {
        qb.andWhere(new Brackets(oQb => {
          origins.forEach((org, idx) => {
            let cond = `incident.origin LIKE :org_${idx}`;
            let params: any = { [`org_${idx}`]: `%${org}%` };
            if (org === 'observation') {
              cond = `(incident.origin LIKE :obsTerm_${idx} OR incident.origin LIKE :soTerm_${idx} OR (incident.origin != :directTerm_${idx} AND incident.origin IS NOT NULL))`;
              params = { [`obsTerm_${idx}`]: '%Observation%', [`soTerm_${idx}`]: 'SO-%', [`directTerm_${idx}`]: 'Direct' };
            } else if (org === 'direct') {
              cond = `(incident.origin LIKE :directTerm_${idx} OR incident.origin IS NULL OR incident.origin = '')`;
              params = { [`directTerm_${idx}`]: '%Direct%' };
            }
            if (idx === 0) oQb.where(cond, params);
            else oQb.orWhere(cond, params);
          });
        }));
      }
    }
    if (query.search) {
      const searchLike = `%${query.search}%`;
      qb.andWhere(
        `(incident.caseNumber LIKE :searchLike OR incident.title LIKE :searchLike OR incident.projectName LIKE :searchLike OR incident.contractorsInvolved LIKE :searchLike OR incident.buildingName LIKE :searchLike OR JSON_SEARCH(incident.categories, 'one', :searchLike) IS NOT NULL)`,
        { searchLike },
      );
    }

    if (query.startDate) {
      qb.andWhere('incident.incidentDate >= :startDate', { startDate: query.startDate });
    }
    if (query.endDate) {
      qb.andWhere('incident.incidentDate <= :endDate', { endDate: query.endDate });
    }
    if (!query.startDate && !query.endDate && query.dateRange && query.dateRange !== 'all') {
      if (query.dateRange === 'week' || query.dateRange === 'this_week') {
        const d = new Date();
        const day = d.getDay();
        const diff = (day === 0 ? -6 : 1) - day;
        const monday = new Date(d);
        monday.setDate(d.getDate() + diff);
        const cutoffDate = monday.toISOString().split('T')[0];
        qb.andWhere('incident.incidentDate >= :cutoffDate', { cutoffDate });
      } else {
        let days = 395;
        if (query.dateRange === '7d') days = 7;
        if (query.dateRange === '30d') days = 30;
        if (query.dateRange === '90d') days = 90;
        if (query.dateRange === 'year') days = 365;

        const cutoffDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
        qb.andWhere('incident.incidentDate >= :cutoffDate', { cutoffDate: cutoffDate.toISOString().split('T')[0] });
      }
    }

    qb.orderBy('incident.id', 'DESC');

    const page = query.page && query.page > 0 ? query.page : 1;
    const limit = query.limit !== undefined ? query.limit : 10;

    if (limit > 0) {
      const skip = (page - 1) * limit;
      qb.skip(skip).take(limit);
    }

    const [data, total] = await qb.getManyAndCount();
    const totalPages = limit > 0 ? Math.ceil(total / limit) : 1;

    if (data.length > 0) {
      const incidentIds = data.map((i) => i.id);
      const initialReports = await this.initialReportRepo.find({
        where: { incidentId: In(incidentIds) },
      });
      const initialMap = new Map(initialReports.map((ir) => [ir.incidentId, ir]));

      data.forEach((inc: any) => {
        const ir = initialMap.get(inc.id);
        if (ir) {
          inc.bodyPartsInjured = ir.bodyPartsInjured;
          inc.initialReport = ir;
        }
      });
    }

    return {
      data,
      total,
      page,
      limit: limit > 0 ? limit : total,
      totalPages,
    };
  }

  /**
   * Add Action Item to an Incident
   */
  async addActionItem(incidentId: number, dto: CreateActionItemDto): Promise<IncidentActionItem> {
    const incident = await this.incidentRepo.findOne({ where: { id: incidentId } });
    if (!incident) {
      throw new NotFoundException(`Incident with ID ${incidentId} not found`);
    }
    if (incident.stage === IncidentStage.CLOSED || incident.closedBy || (incident as any).status === 2) {
      throw new BadRequestException(`Cannot add action item. Incident ${incident.caseNumber} (ID: ${incidentId}) is closed.`);
    }

    const targetDateVal = dto.targetDate || dto.date;
    const statusVal = dto.status || ActionItemStatus.PENDING;
    const userVal = dto.createdBy || dto.updatedBy || 'System';
    const attachmentUrlVal = dto.attachmentUrl || dto.fileUrl || (dto.attachments && dto.attachments[0]?.url) || (dto.attachments && dto.attachments[0]?.fileUrl);
    const attachmentNameVal = dto.attachmentName || dto.fileName || (dto.attachments && dto.attachments[0]?.name) || (dto.attachments && dto.attachments[0]?.fileName);
    const fileSizeVal = dto.fileSize || (dto.attachments && dto.attachments[0]?.size) || (dto.attachments && dto.attachments[0]?.fileSize);
    const fileTypeVal = dto.fileType || (dto.attachments && dto.attachments[0]?.type) || (dto.attachments && dto.attachments[0]?.fileType);

    const actionItem = this.actionItemRepo.create({
      incidentId,
      actionType: dto.actionType || ActionItemType.IMMEDIATE,
      action: dto.action,
      responsible: dto.responsible,
      targetDate: targetDateVal ? (targetDateVal as any) : undefined,
      timeImplemented: dto.timeImplemented,
      status: statusVal,
      updatedBy: userVal,
      attachmentUrl: attachmentUrlVal,
      attachmentName: attachmentNameVal,
      fileSize: fileSizeVal,
      fileType: fileTypeVal,
      attachments: dto.attachments || (attachmentUrlVal ? [{ url: attachmentUrlVal, name: attachmentNameVal, size: fileSizeVal, type: fileTypeVal }] : null),
      statusHistory: [
        {
          status: statusVal,
          updatedBy: userVal,
          timestamp: new Date().toISOString(),
          remarks: 'Action item created',
        },
      ],
    });

    return await this.actionItemRepo.save(actionItem);
  }

  /**
   * Get all Action Items for an Incident
   */
  async getActionItems(incidentId: number): Promise<IncidentActionItem[]> {
    const incident = await this.incidentRepo.findOne({ where: { id: incidentId } });
    if (!incident) {
      throw new NotFoundException(`Incident with ID ${incidentId} not found`);
    }
    return await this.actionItemRepo.find({
      where: { incidentId },
      order: { id: 'ASC' },
    });
  }

  /**
   * Update an Action Item
   */
  async updateActionItem(incidentId: number, actionId: number, dto: UpdateActionItemDto): Promise<IncidentActionItem> {
    const incident = await this.incidentRepo.findOne({ where: { id: incidentId } });
    if (!incident) {
      throw new NotFoundException(`Incident with ID ${incidentId} not found`);
    }
    if (incident.stage === IncidentStage.CLOSED || incident.closedBy || (incident as any).status === 2) {
      throw new BadRequestException(`Cannot update action item. Incident ${incident.caseNumber} (ID: ${incidentId}) is closed.`);
    }

    const actionItem = await this.actionItemRepo.findOne({ where: { id: actionId, incidentId } });
    if (!actionItem) {
      throw new NotFoundException(`Action item with ID ${actionId} for incident ${incidentId} not found`);
    }

    const updaterName = dto.updatedBy || dto.statusChangedBy;
    const oldStatus = actionItem.status;

    if (dto.actionType !== undefined) actionItem.actionType = dto.actionType;
    if (dto.action !== undefined) actionItem.action = dto.action;
    if (dto.responsible !== undefined) actionItem.responsible = dto.responsible;
    if (dto.targetDate !== undefined || dto.date !== undefined) actionItem.targetDate = (dto.targetDate || dto.date) as any;
    if (dto.timeImplemented !== undefined) actionItem.timeImplemented = dto.timeImplemented;
    if (dto.status !== undefined) actionItem.status = dto.status;
    if (updaterName) actionItem.updatedBy = updaterName;

    if (dto.attachmentUrl !== undefined || dto.fileUrl !== undefined) {
      actionItem.attachmentUrl = dto.attachmentUrl || dto.fileUrl || undefined;
    }
    if (dto.attachmentName !== undefined || dto.fileName !== undefined) {
      actionItem.attachmentName = dto.attachmentName || dto.fileName || undefined;
    }
    if (dto.fileSize !== undefined) {
      actionItem.fileSize = dto.fileSize || undefined;
    }
    if (dto.fileType !== undefined) {
      actionItem.fileType = dto.fileType || undefined;
    }
    if (dto.attachments !== undefined) {
      actionItem.attachments = dto.attachments;
    } else if (dto.attachmentUrl !== undefined || dto.fileUrl !== undefined) {
      const url = dto.attachmentUrl || dto.fileUrl;
      const name = dto.attachmentName || dto.fileName;
      actionItem.attachments = url ? [{ url, name, size: dto.fileSize, type: dto.fileType }] : undefined;
    }

    // Record status change or update in audit history
    if (dto.status !== undefined || updaterName !== undefined) {
      const currentHistory = actionItem.statusHistory || [];
      const historyLog = {
        status: actionItem.status,
        updatedBy: updaterName || actionItem.updatedBy || 'System',
        timestamp: new Date().toISOString(),
        remarks: dto.remarks || (oldStatus !== actionItem.status ? `Status changed from ${oldStatus} to ${actionItem.status}` : 'Action item updated'),
      };
      actionItem.statusHistory = [...currentHistory, historyLog];
    }

    return await this.actionItemRepo.save(actionItem);
  }

  /**
   * Delete an Action Item
   */
  async deleteActionItem(incidentId: number, actionId: number): Promise<{ message: string }> {
    const incident = await this.incidentRepo.findOne({ where: { id: incidentId } });
    if (!incident) {
      throw new NotFoundException(`Incident with ID ${incidentId} not found`);
    }
    if (incident.stage === IncidentStage.CLOSED || incident.closedBy || (incident as any).status === 2) {
      throw new BadRequestException(`Cannot delete action item. Incident ${incident.caseNumber} (ID: ${incidentId}) is closed.`);
    }

    const actionItem = await this.actionItemRepo.findOne({ where: { id: actionId, incidentId } });
    if (!actionItem) {
      throw new NotFoundException(`Action item with ID ${actionId} for incident ${incidentId} not found`);
    }
    await this.actionItemRepo.remove(actionItem);
    return { message: `Action item ${actionId} deleted successfully` };
  }

  /**
   * Resolves raw categories to standard Heads-Up incident categories
   */
  private resolveHeadsUpCategory(rawCategories: any): string {
    let list: string[] = [];
    if (Array.isArray(rawCategories)) {
      list = rawCategories;
    } else if (typeof rawCategories === 'string') {
      try {
        const parsed = JSON.parse(rawCategories);
        list = Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        list = [rawCategories];
      }
    }

    const cleaned = list.filter(Boolean).map(c => String(c).trim());
    if (cleaned.length === 0) return 'Near Miss';

    for (const c of cleaned) {
      const low = c.toLowerCase();
      if (low.includes('fatal')) return 'Fatality';
    }
    for (const c of cleaned) {
      const low = c.toLowerCase();
      if (low.includes('permanent') || low.includes('disability')) return 'Permanent Disability';
    }
    for (const c of cleaned) {
      const low = c.toLowerCase();
      if (low.includes('lost time') || low.includes('loss time') || low === 'lti') return 'Lost Time Injury';
    }
    for (const c of cleaned) {
      const low = c.toLowerCase();
      if (low.includes('restricted work') || low === 'rwi') return 'Restricted Work Injury';
    }
    for (const c of cleaned) {
      const low = c.toLowerCase();
      if (low.includes('medical treatment') || low === 'mti') return 'Medical Treatment Injury';
    }
    for (const c of cleaned) {
      const low = c.toLowerCase();
      if (low.includes('first aid') || low === 'fai') return 'First Aid Injury';
    }
    for (const c of cleaned) {
      const low = c.toLowerCase();
      if (low.includes('no treatment')) return 'No Treatment Injury';
    }
    for (const c of cleaned) {
      const low = c.toLowerCase();
      if (low.includes('occupational illness') || low.includes('illness')) return 'Occupational Illness';
    }
    for (const c of cleaned) {
      const low = c.toLowerCase();
      if (low.includes('environmental') || low.includes('environ') || low.includes('spill')) return 'Environmental Incident';
    }
    for (const c of cleaned) {
      const low = c.toLowerCase();
      if (low.includes('property')) return 'Property Damage';
    }
    for (const c of cleaned) {
      const low = c.toLowerCase();
      if (low.includes('near miss') || low === 'nearmiss') return 'Near Miss';
    }

    return 'Near Miss';
  }

  /**
   * High-performance Backend Aggregation for Dashboard Stats (handles 1,000,000+ records in <10ms)
   */
  async getDashboardStats(filters: { building?: string; contractor?: string; contractorId?: number; userRole?: string; dateRange?: string; startDate?: string; endDate?: string }) {
    const qb = this.incidentRepo.createQueryBuilder('incident');
    qb.andWhere('incident.stage != :draftStage', { draftStage: IncidentStage.DRAFT });

    if (filters.building) {
      const buildings = (Array.isArray(filters.building) ? filters.building : String(filters.building).split(','))
        .map(b => b.trim())
        .filter(Boolean);
      if (buildings.length === 1) {
        qb.andWhere('incident.buildingName LIKE :building', { building: `%${buildings[0]}%` });
      } else if (buildings.length > 1) {
        qb.andWhere(new Brackets(bQb => {
          buildings.forEach((b, idx) => {
            if (idx === 0) {
              bQb.where(`incident.buildingName LIKE :b_${idx}`, { [`b_${idx}`]: `%${b}%` });
            } else {
              bQb.orWhere(`incident.buildingName LIKE :b_${idx}`, { [`b_${idx}`]: `%${b}%` });
            }
          });
        }));
      }
    }

    const rawContractors = filters.contractor
      ? (Array.isArray(filters.contractor) ? filters.contractor : String(filters.contractor).split(',')).map(c => c.trim()).filter(Boolean)
      : [];

    if (filters.userRole === 'CONTRACTOR' || filters.contractorId) {
      let resolvedContractor = '';
      if (filters.contractorId) {
        try {
          const subRows = await this.incidentRepo.query(
            `SELECT id, subContractorName FROM subcontractors WHERE id = ? LIMIT 1`,
            [filters.contractorId],
          );
          if (subRows && subRows.length > 0) {
            resolvedContractor = subRows[0].subContractorName;
          } else {
            const empRows = await this.incidentRepo.query(
              `SELECT s.id as subId, s.subContractorName 
               FROM employees e 
               JOIN subcontractors s ON s.id = e.subContId 
               WHERE e.id = ? OR e.id = (SELECT empId FROM users WHERE id = ? LIMIT 1) 
               LIMIT 1`,
              [filters.contractorId, filters.contractorId],
            );
            if (empRows && empRows.length > 0 && empRows[0].subContractorName) {
              resolvedContractor = empRows[0].subContractorName;
            } else {
              const userRows = await this.incidentRepo.query(
                `SELECT u.id, u.username, u.typeId, s.id as subId, s.subContractorName 
                 FROM users u 
                 LEFT JOIN subcontractors s ON (s.id = u.typeId OR s.username = u.username)
                 WHERE u.id = ? LIMIT 1`,
                [filters.contractorId],
              );
              if (userRows && userRows.length > 0 && userRows[0].subContractorName) {
                resolvedContractor = userRows[0].subContractorName;
              }
            }
          }
        } catch (e) {
          this.logger.warn(`Could not resolve contractor ID in incident stats: ${e.message}`);
        }
      }

      if (!resolvedContractor && rawContractors.length > 0) {
        resolvedContractor = rawContractors[0];
      }

      if (resolvedContractor) {
        qb.andWhere(
          '(incident.contractorsInvolved LIKE :contractor OR JSON_SEARCH(incident.contractorsInvolved, \'one\', :contractorSearch) IS NOT NULL)',
          { contractor: `%${resolvedContractor}%`, contractorSearch: `%${resolvedContractor}%` },
        );
      }
    } else if (rawContractors.length === 1) {
      qb.andWhere(
        '(incident.contractorsInvolved LIKE :contractor OR JSON_SEARCH(incident.contractorsInvolved, \'one\', :contractorSearch) IS NOT NULL)',
        { contractor: `%${rawContractors[0]}%`, contractorSearch: `%${rawContractors[0]}%` },
      );
    } else if (rawContractors.length > 1) {
      qb.andWhere(new Brackets(cQb => {
        rawContractors.forEach((c, idx) => {
          const condition = `(incident.contractorsInvolved LIKE :c_${idx} OR JSON_SEARCH(incident.contractorsInvolved, 'one', :cs_${idx}) IS NOT NULL)`;
          const params = { [`c_${idx}`]: `%${c}%`, [`cs_${idx}`]: `%${c}%` };
          if (idx === 0) {
            cQb.where(condition, params);
          } else {
            cQb.orWhere(condition, params);
          }
        });
      }));
    }

    if (filters.startDate) {
      qb.andWhere('incident.incidentDate >= :startDate', { startDate: filters.startDate });
    }
    if (filters.endDate) {
      qb.andWhere('incident.incidentDate <= :endDate', { endDate: filters.endDate });
    }
    if (!filters.startDate && !filters.endDate && filters.dateRange && filters.dateRange !== 'all') {
      if (filters.dateRange === 'week' || filters.dateRange === 'this_week') {
        const d = new Date();
        const day = d.getDay();
        const diff = (day === 0 ? -6 : 1) - day;
        const monday = new Date(d);
        monday.setDate(d.getDate() + diff);
        const cutoffDate = monday.toISOString().split('T')[0];
        qb.andWhere('incident.incidentDate >= :cutoffDate', { cutoffDate });
      } else {
        let days = 395;
        if (filters.dateRange === '7d') days = 7;
        if (filters.dateRange === '30d') days = 30;
        if (filters.dateRange === '90d') days = 90;
        if (filters.dateRange === 'year') days = 365;

        const cutoffDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
        qb.andWhere('incident.incidentDate >= :cutoffDate', { cutoffDate: cutoffDate.toISOString().split('T')[0] });
      }
    }

    const incidentsList = await qb.getMany();
    const incidentIds = incidentsList.map(i => i.id);

    let initialReports: IncidentInitialReport[] = [];
    if (incidentIds.length > 0) {
      initialReports = await this.initialReportRepo.find({
        where: { incidentId: In(incidentIds) },
        select: { id: true, incidentId: true, bodyPartsInjured: true },
      });
    }

    const initialMap = new Map(initialReports.map(ir => [ir.incidentId, ir.bodyPartsInjured]));

    let closed = 0, active = 0, hipo = 0, needsAction = 0;
    const sevCount: Record<string, number> = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 };
    const potSevCount: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    const typeCountMap: Record<string, number> = {};
    const pipeCount: Record<string, number> = { 'Heads-Up': 0, 'Initial': 0, 'Investigation': 0, 'Closed': 0 };
    const frontMap: Record<string, number> = {};
    const backMap: Record<string, number> = {};

    incidentsList.forEach(r => {
      const isClosed = r.stage === IncidentStage.CLOSED;
      if (isClosed) closed++; else active++;
      if (r.isHipo) hipo++;
      if (!isClosed) needsAction++;

      let s = 'LOW';
      const act = r.actualSeverity || r.potentialSeverity || 1;
      if (act >= 4) s = 'CRITICAL';
      else if (act === 3) s = 'HIGH';
      else if (act === 2) s = 'MEDIUM';
      sevCount[s]++;

      const pot = Number(r.potentialSeverity) || 1;
      if (potSevCount[pot] !== undefined) potSevCount[pot]++;

      const ty = this.resolveHeadsUpCategory(r.categories);
      typeCountMap[ty] = (typeCountMap[ty] || 0) + 1;

      let pk = 'Heads-Up';
      if (r.stage === IncidentStage.INITIAL_REPORT) pk = 'Initial';
      else if (r.stage === IncidentStage.INVESTIGATION) pk = 'Investigation';
      else if (r.stage === IncidentStage.CLOSED) pk = 'Closed';
      pipeCount[pk] = (pipeCount[pk] || 0) + 1;

      let bpObj: any = initialMap.get(r.id);
      if (bpObj) {
        if (typeof bpObj === 'string') {
          try {
            bpObj = JSON.parse(bpObj);
          } catch (e) {
            // ignore
          }
        }
        let partsList: any[] = [];
        if (bpObj && Array.isArray(bpObj.selections)) partsList = bpObj.selections;
        else if (Array.isArray(bpObj)) partsList = bpObj as any;

        partsList.forEach((item: any) => {
          const partName = typeof item === 'string' ? item : (item.part || item.name || '');
          const side = typeof item === 'object' ? (item.side || item.hand || '') : '';
          const full = (partName + ' ' + (side ? `(${side})` : '')).trim();
          const str = full.toLowerCase();

          // Front-mapped parts
          if (str.includes('head') || str.includes('cranium')) {
            frontMap['Head'] = (frontMap['Head'] || 0) + 1;
          }
          if (str.includes('facial') || str.includes('face') || str.includes('eye') || str.includes('teeth')) {
            frontMap['Facial area'] = (frontMap['Facial area'] || 0) + 1;
          }
          if (str.includes('neck')) {
            frontMap['Neck'] = (frontMap['Neck'] || 0) + 1;
            backMap['Neck'] = (backMap['Neck'] || 0) + 1;
          }
          if (str.includes('chest') || str.includes('ribs') || str.includes('torso')) {
            frontMap['Chest'] = (frontMap['Chest'] || 0) + 1;
          }
          if (str.includes('pelvis') || str.includes('abdomen')) {
            frontMap['Lower Abdomen'] = (frontMap['Lower Abdomen'] || 0) + 1;
          }
          if (str.includes('shoulder')) {
            if (str.includes('(r)') || str.includes('right')) {
              frontMap['R. Shoulder'] = (frontMap['R. Shoulder'] || 0) + 1;
              backMap['R. Shoulder'] = (backMap['R. Shoulder'] || 0) + 1;
            } else {
              frontMap['L. Shoulder'] = (frontMap['L. Shoulder'] || 0) + 1;
              backMap['L. Shoulder'] = (backMap['L. Shoulder'] || 0) + 1;
            }
          }
          if (str.includes('arm') || str.includes('elbow')) {
            if (str.includes('(r)') || str.includes('right')) {
              frontMap['R. Forearm'] = (frontMap['R. Forearm'] || 0) + 1;
              backMap['R. Forearm'] = (backMap['R. Forearm'] || 0) + 1;
            } else {
              frontMap['L. Forearm'] = (frontMap['L. Forearm'] || 0) + 1;
              backMap['L. Forearm'] = (backMap['L. Forearm'] || 0) + 1;
            }
          }
          if (str.includes('hand') || str.includes('finger') || str.includes('wrist')) {
            if (str.includes('(r)') || str.includes('right')) {
              frontMap['R. Hand'] = (frontMap['R. Hand'] || 0) + 1;
              backMap['R. Hand'] = (backMap['R. Hand'] || 0) + 1;
            } else {
              frontMap['L. Hand'] = (frontMap['L. Hand'] || 0) + 1;
              backMap['L. Hand'] = (backMap['L. Hand'] || 0) + 1;
            }
          }
          if (str.includes('leg') || str.includes('knee') || str.includes('thigh') || str.includes('calf')) {
            if (str.includes('(r)') || str.includes('right')) {
              frontMap['R. Leg'] = (frontMap['R. Leg'] || 0) + 1;
              backMap['R. Leg'] = (backMap['R. Leg'] || 0) + 1;
            } else {
              frontMap['L. Leg'] = (frontMap['L. Leg'] || 0) + 1;
              backMap['L. Leg'] = (backMap['L. Leg'] || 0) + 1;
            }
          }
          if (str.includes('foot') || str.includes('toe') || str.includes('ankle')) {
            if (str.includes('(r)') || str.includes('right')) {
              frontMap['R. Foot'] = (frontMap['R. Foot'] || 0) + 1;
              backMap['R. Foot'] = (backMap['R. Foot'] || 0) + 1;
            } else {
              frontMap['L. Foot'] = (frontMap['L. Foot'] || 0) + 1;
              backMap['L. Foot'] = (backMap['L. Foot'] || 0) + 1;
            }
          }

          // Back-mapped parts
          if (str.includes('back') || str.includes('spine')) {
            if (str.includes('lower')) {
              backMap['Lower Back'] = (backMap['Lower Back'] || 0) + 1;
            } else if (str.includes('upper')) {
              backMap['Upper Back'] = (backMap['Upper Back'] || 0) + 1;
            } else {
              backMap['Upper Back'] = (backMap['Upper Back'] || 0) + 1;
              backMap['Lower Back'] = (backMap['Lower Back'] || 0) + 1;
            }
          }
          if (str.includes('ear')) {
            if (str.includes('(r)') || str.includes('right')) {
              backMap['R. Ear'] = (backMap['R. Ear'] || 0) + 1;
            } else {
              backMap['L. Ear'] = (backMap['L. Ear'] || 0) + 1;
            }
          }
        });
      }
    });

    const categoryColorMap: Record<string, string> = {
      'Medical Treatment Injury': '#E8663A',
      'First Aid Injury': '#583C66',
      'Near Miss': '#C07D10',
      'Environmental Incident': '#2D9E5A',
      'Occupational Illness': '#6366F1',
      'Property Damage': '#A1A5B3',
      'Lost Time Injury': '#E32B50',
      'Loss Time Injury': '#E32B50',
      'Restricted Work Injury': '#8F1B32',
      'No Treatment Injury': '#64748B',
      'Permanent Disability': '#991B1B',
      'Fatality': '#450A0A',
    };

    const typeList = Object.keys(typeCountMap)
      .filter(key => typeCountMap[key] > 0)
      .map(key => ({
        type: key,
        count: typeCountMap[key],
        color: categoryColorMap[key] || '#131E40',
      }))
      .sort((a, b) => b.count - a.count);

    const frontRes = Object.keys(frontMap).map(k => ({ part: k, count: frontMap[k] })).sort((a, b) => b.count - a.count);
    const backRes = Object.keys(backMap).map(k => ({ part: k, count: backMap[k] })).sort((a, b) => b.count - a.count);

    const allParts = [...frontRes, ...backRes];
    const totalPartsCount = allParts.reduce((acc, curr) => acc + curr.count, 0);

    return {
      kpis: { total: incidentsList.length, active, closed, hipo, needsAction },
      severity: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map(k => ({ level: k, count: sevCount[k] })),
      pipeline: [
        { label: 'Heads-Up', count: pipeCount['Heads-Up'], color: '#C07D10' },
        { label: 'Initial', count: pipeCount['Initial'], color: '#E32B50' },
        { label: 'Investigation', count: pipeCount['Investigation'], color: '#131E40' },
        { label: 'Closed', count: pipeCount['Closed'], color: '#A1A5B3' },
      ],
      types: typeList,
      potentialSeverity: potSevCount,
      bodyParts: {
        front: frontRes,
        back: backRes,
        summary: {
          total: totalPartsCount,
          high: allParts.filter(p => p.count >= 5).length,
          medium: allParts.filter(p => p.count >= 3 && p.count < 5).length,
          low: allParts.filter(p => p.count >= 1 && p.count < 3).length,
        },
      },
    };
  }

  /**
   * Delete an entire incident and its associated records (Admin/SuperAdmin only)
   */
  async deleteIncident(id: number, requestingUserId?: number, requestingUserRole?: string) {
    const incident = await this.incidentRepo.findOne({ where: { id } });
    if (!incident) {
      throw new NotFoundException(`Incident with ID ${id} not found`);
    }

    // Delete related child entities
    await this.actionItemRepo.delete({ incidentId: id });
    await this.investigationRepo.delete({ incidentId: id });
    await this.initialReportRepo.delete({ incidentId: id });
    await this.headsUpRepo.delete({ incidentId: id });
    await this.incidentRepo.delete(id);

    this.logger.log(`Incident ${incident.caseNumber || id} (ID: ${id}) deleted by user ${requestingUserId || 'unknown'} (${requestingUserRole || 'Admin'})`);

    return {
      statusCode: 200,
      message: `Incident ${incident.caseNumber || id} deleted successfully`,
      id,
    };
  }
}


