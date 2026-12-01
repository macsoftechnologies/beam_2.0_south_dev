import { UnauthorizedException, BadRequestException } from '@nestjs/common';

// Mock puppeteer cleanly so services importing PDF generators load in Jest without ESM issues
jest.mock('puppeteer', () => ({
  __esModule: true,
  default: { launch: jest.fn() },
}));

import { AuthService } from './auth/auth.service';
import { NotificationsService } from './notifications/notifications.service';
import { ObservationsService } from './observations/services/observations.service';
import { IncidentsService } from './incidents/services/incidents.service';
import { SpotChecksService } from './spot-checks/services/spot-checks.service';
import { SafetyInspectionsService } from './safety-inspections/services/safety-inspections.service';
import { ObservationStatus, ObservationType } from './observations/entities/observation.entity';

function createMockQueryBuilder(results: any[] = []) {
  const calls: Array<{ clause: string; params?: any }> = [];
  const selectCols: string[] = [];
  const qb: any = {
    calls,
    selectCols,
    leftJoin: jest.fn().mockReturnThis(),
    leftJoinAndSelect: jest.fn().mockReturnThis(),
    select: jest.fn((cols: any) => {
      if (Array.isArray(cols)) {
        selectCols.push(...cols);
      } else if (typeof cols === 'string') {
        selectCols.push(cols);
      }
      return qb;
    }),
    where: jest.fn((clause: any, params?: any) => {
      if (typeof clause === 'string') {
        calls.push({ clause, params });
      } else if (clause && typeof clause.whereFactory === 'function') {
        clause.whereFactory(qb);
      }
      return qb;
    }),
    orWhere: jest.fn((clause: string, params?: any) => {
      calls.push({ clause, params });
      return qb;
    }),
    andWhere: jest.fn((clause: any, params?: any) => {
      if (typeof clause === 'string') {
        calls.push({ clause, params });
      } else if (clause && typeof clause.whereFactory === 'function') {
        clause.whereFactory(qb);
      }
      return qb;
    }),
    clone: jest.fn(() => qb),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getOne: jest.fn().mockResolvedValue(results[0] ?? null),
    getMany: jest.fn().mockResolvedValue(results),
    getRawMany: jest.fn().mockResolvedValue([]),
    getCount: jest.fn().mockResolvedValue(results.length),
    getManyAndCount: jest.fn().mockResolvedValue([results, results.length]),
  };
  return qb;
}

describe('BEAM 2.0 Backend Regression & Feature Test Suite', () => {
  const cwd = process.cwd().toLowerCase();
  const isDevSouth = cwd.includes('development') && cwd.includes('south');
  const isNorth = !isDevSouth && cwd.includes('north');
  const isInfra = !isDevSouth && (cwd.includes('beam_new_backend') || cwd.includes('infra'));
  const isProdSouth = !isDevSouth && cwd.includes('south');

  describe('TC-BE-01: AuthService OTP Validation & SSO Region Admin Lookup', () => {
    let authService: AuthService;
    let mockUsersService: any;
    let mockJwtService: any;
    let mockEmployeeRepo: any;

    beforeEach(() => {
      mockUsersService = {
        findById: jest.fn(),
        findByUsername: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 99, username: 'admin' }),
        clearOtp: jest.fn().mockResolvedValue({ affected: 1 }),
        updatePassword: jest.fn().mockResolvedValue(true),
      };
      mockJwtService = {
        sign: jest.fn().mockReturnValue('signed-jwt'),
        verify: jest.fn().mockReturnValue({
          type: 'sso_impersonation',
          role: 'superadmin',
          email: 'superadmin@safesiteworks.com',
        }),
        decode: jest.fn().mockReturnValue({
          type: 'sso_impersonation',
          role: 'superadmin',
          email: 'superadmin@safesiteworks.com',
        }),
      };
      mockEmployeeRepo = {
        findOne: jest.fn().mockResolvedValue({
          id: 10,
          employeeName: 'Test Dept User',
          email: 'dept@test.com',
          phonenumber: '+4512345678',
          moduleAccess: 'permit-to-work,safety-observations',
        }),
        query: jest.fn().mockResolvedValue([]),
      };

      authService = new AuthService(
        mockUsersService,
        mockJwtService,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        mockEmployeeRepo,
      );
    });

    it('rejects empty/non-matching OTP on resetPasswordWithOtp and changePassword in all environments', async () => {
      mockUsersService.findById.mockResolvedValue({
        id: 1,
        username: 'user1',
        otp: '654321',
      });

      await expect(
        authService.resetPasswordWithOtp({ user_id: 1, otp: '000000', password: 'Password@1' }),
      ).rejects.toThrow(UnauthorizedException);

      await expect(
        authService.changePassword({ id: 1, otp: '000000', password: 'Password@1' }),
      ).rejects.toThrow(UnauthorizedException);

      expect(mockUsersService.clearOtp).not.toHaveBeenCalled();
    });

    it('enforces strict OTP on login verifyOtp in production environments', async () => {
      mockUsersService.findById.mockResolvedValue({
        id: 2,
        username: 'produser',
        userType: 'Department',
        typeId: 1,
        empId: 10,
        otp: '839201',
      });

      if (!isDevSouth) {
        await expect(authService.verifyOtp({ user_id: 2, otp: '000000' })).rejects.toThrow(
          UnauthorizedException,
        );
        expect(mockUsersService.clearOtp).not.toHaveBeenCalled();
      }

      const okRes = await authService.verifyOtp({ user_id: 2, otp: '839201' });
      expect(okRes.statusCode).toBe(200);
      expect(okRes.access_token).toBe('signed-jwt');
      expect(okRes.email).toBe('dept@test.com');
      expect(okRes.phonenumber).toBe('+4512345678');
      expect(mockUsersService.clearOtp).toHaveBeenCalledWith(2);
    });

    it('uses the correct project-specific admin username during ssoLogin fallback', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch' as any).mockRejectedValue(new Error('offline'));
      mockUsersService.findByUsername.mockResolvedValue({
        id: 1,
        username: isNorth ? 'north_admin' : isInfra ? 'infra_admin' : 'south_admin',
        userType: 'Admin',
        empId: 10,
      });

      await authService.ssoLogin('dummy-token');
      fetchSpy.mockRestore();

      if (isNorth) {
        expect(mockUsersService.findByUsername).toHaveBeenCalledWith('north_admin');
      } else if (isInfra) {
        expect(mockUsersService.findByUsername).toHaveBeenCalledWith('infra_admin');
      } else if (isProdSouth || isDevSouth) {
        expect(mockUsersService.findByUsername).toHaveBeenCalledWith('south_admin');
      }
    });
  });

  describe('TC-BE-02: Observation Creation Notifications & Direct Link Environment Parity', () => {
    let notificationsService: NotificationsService;
    let mockNotificationRepo: any;
    let mockUserRepo: any;
    let mockEmailService: any;
    let mockSmsService: any;
    let mockSubcontractorRepo: any;

    beforeEach(() => {
      mockNotificationRepo = {
        create: jest.fn((data) => data),
        save: jest.fn(async (data) => data),
      };
      mockUserRepo = {
        findOne: jest.fn().mockResolvedValue(null),
        query: jest.fn().mockResolvedValue([]),
        createQueryBuilder: jest.fn(() => createMockQueryBuilder([])),
      };
      mockSubcontractorRepo = {
        findOne: jest.fn().mockResolvedValue(null),
        createQueryBuilder: jest.fn(() => createMockQueryBuilder([])),
      };
      mockEmailService = {
        sendEmail: jest.fn().mockResolvedValue(true),
      };
      mockSmsService = {
        sendSms: jest.fn().mockResolvedValue(true),
      };

      notificationsService = new NotificationsService(
        mockNotificationRepo,
        {} as any,
        {} as any,
        mockUserRepo,
        {} as any,
        mockSubcontractorRepo,
        {} as any,
        {} as any,
        {} as any,
        mockEmailService,
        mockSmsService,
      );
    });

    it('returns the matching environment URL from getObservationDirectLink', () => {
      delete process.env.FRONTEND_URL;
      delete process.env.APP_URL;
      delete process.env.CLIENT_URL;
      const link = notificationsService.getObservationDirectLink(42);
      if (isNorth) {
        expect(link).toBe('https://beam.safesiteworks.com/m3north/safety-observations/details/42');
      } else if (isInfra) {
        expect(link).toBe('https://beam.safesiteworks.com/m3infrastructure/safety-observations/details/42');
      } else if (isProdSouth) {
        expect(link).toBe('https://beam.safesiteworks.com/m3south/safety-observations/details/42');
      } else {
        expect(link).toBe('https://beam.safesiteworks.com/development/m3south/safety-observations/details/42');
      }
    });

    it('notifies ONLY contractor users of assigned company when Department creates observation', async () => {
      mockUserRepo.query
        .mockResolvedValueOnce([{ id: 5, subContractorName: 'Bilfinger' }])
        .mockResolvedValueOnce([
          {
            userId: 101,
            username: 'bilfinger_u1',
            userType: 'Subcontractor',
            typeId: 5,
            empId: 201,
            employeeName: 'Bilfinger Lead',
            companyName: 'Bilfinger',
            subContId: 5,
            access: 1,
            subContractorName: 'Bilfinger',
            module_access: 'safety-observations:Subcontractor',
            email: 'lead@bilfinger.test',
            phonenumber: '+4511111111',
          },
          {
            userId: 102,
            username: 'disabled_u2',
            userType: 'Subcontractor',
            typeId: 5,
            empId: 202,
            employeeName: 'Disabled Lead',
            subContId: 5,
            access: 0,
            subContractorName: 'Bilfinger',
            module_access: 'safety-observations:Subcontractor',
            email: 'disabled@bilfinger.test',
            phonenumber: '+4522222222',
          },
          {
            userId: 103,
            username: 'dept_user',
            userType: 'Department',
            typeId: 2,
            empId: 203,
            employeeName: 'Dept User',
            access: 1,
            module_access: 'safety-observations:Department',
            email: 'dept@nne.test',
            phonenumber: '+4533333333',
          },
        ]);

      await notificationsService.triggerObservationNotification(
        {
          id: 55,
          observationNumber: 'SO-2026-0055-MA',
          subject: 'Missing Guardrail',
          safetyCategory: '7. Working at Heights',
          riskLevel: 'HIGH',
          observationType: 'NEEDS_ATTENTION',
          assignedContractorId: 5,
          assignedContractorName: 'Bilfinger',
          createdByUserId: 10,
          createdByUserName: 'Safety Dept Officer',
          createdByRole: 'DEPARTMENT',
        },
        'CREATED',
        10,
        'Safety Dept Officer',
        'DEPARTMENT',
      );

      expect(mockNotificationRepo.save).toHaveBeenCalledTimes(1);
      expect(mockNotificationRepo.save.mock.calls[0][0].receiverUserId).toBe(101);
      expect(mockEmailService.sendEmail).toHaveBeenCalledTimes(1);
      expect(mockEmailService.sendEmail.mock.calls[0][0].to).toBe('lead@bilfinger.test');
      expect(mockSmsService.sendSms).toHaveBeenCalledTimes(1);
      expect(mockSmsService.sendSms.mock.calls[0][0]).toBe('+4511111111');
    });

    it('sends ZERO In-App, Email, and SMS notifications when a Contractor user creates an observation', async () => {
      await notificationsService.triggerObservationNotification(
        {
          id: 56,
          observationNumber: 'SO-2026-0056-MA',
          subject: 'Observation by Contractor',
          observationType: 'NEEDS_ATTENTION',
          assignedContractorId: 5,
          assignedContractorName: 'Bilfinger',
          createdByUserId: 101,
          createdByUserName: 'Contractor User',
          createdByRole: 'CONTRACTOR',
        },
        'CREATED',
        101,
        'Contractor User',
        'CONTRACTOR',
      );

      mockUserRepo.query.mockResolvedValueOnce([
        { userType: 'Department', module_access: 'permit-to-work:Department,safety-observations:Subcontractor' },
      ]);
      await notificationsService.triggerObservationNotification(
        {
          id: 57,
          observationNumber: 'SO-2026-0057-MA',
          subject: 'Observation by Module Contractor',
          observationType: 'NEEDS_ATTENTION',
          assignedContractorName: 'NNE',
          createdByUserId: 205,
          createdByUserName: 'Mixed Role User',
          createdByRole: 'DEPARTMENT',
        },
        'CREATED',
        205,
        'Mixed Role User',
        'DEPARTMENT',
      );

      expect(mockNotificationRepo.save).not.toHaveBeenCalled();
      expect(mockEmailService.sendEmail).not.toHaveBeenCalled();
      expect(mockSmsService.sendSms).not.toHaveBeenCalled();
    });

    it('sends ZERO notifications when Department creates an observation assigned to NNE (Department)', async () => {
      await notificationsService.triggerObservationNotification(
        {
          id: 58,
          observationNumber: 'SO-2026-0058-MA',
          subject: 'Assigned to NNE',
          observationType: 'NEEDS_ATTENTION',
          assignedContractorName: 'NNE',
          createdByUserId: 10,
          createdByUserName: 'Dept Officer',
          createdByRole: 'DEPARTMENT',
        },
        'CREATED',
        10,
        'Dept Officer',
        'DEPARTMENT',
      );

      expect(mockNotificationRepo.save).not.toHaveBeenCalled();
      expect(mockEmailService.sendEmail).not.toHaveBeenCalled();
      expect(mockSmsService.sendSms).not.toHaveBeenCalled();
    });
  });

  describe('TC-BE-03: ObservationsService Closure Permissions, Ref Suffix & Startup Schema Sync', () => {
    let obsService: ObservationsService;
    let mockObsRepo: any;
    let mockLogRepo: any;
    let mockNotifService: any;

    beforeEach(() => {
      mockObsRepo = {
        query: jest.fn().mockResolvedValue([]),
        find: jest.fn().mockResolvedValue([]),
        findOne: jest.fn(),
        create: jest.fn((d) => ({ id: 1, ...d })),
        save: jest.fn(async (d) => ({ id: 1, ...d })),
        createQueryBuilder: jest.fn(() => createMockQueryBuilder([])),
      };
      mockLogRepo = {
        query: jest.fn().mockResolvedValue([]),
        create: jest.fn((d) => d),
        save: jest.fn(async (d) => d),
        find: jest.fn().mockResolvedValue([]),
      };
      mockNotifService = {
        triggerObservationNotification: jest.fn().mockResolvedValue(undefined),
      };

      obsService = new ObservationsService(
        mockObsRepo,
        mockLogRepo,
        {} as any,
        { onObservationClosed: jest.fn().mockResolvedValue(undefined) } as any,
        mockNotifService,
      );
    });

    it('includes sub_contractor ALTER TABLE migration in ObservationsService.onModuleInit', async () => {
      await obsService.onModuleInit();
      const queries = mockObsRepo.query.mock.calls.map((c: any[]) => String(c[0]));
      expect(queries.some((q: string) => q.includes('ALTER TABLE `observations` ADD COLUMN `sub_contractor`'))).toBe(true);
    });

    it('allows Department user to close an observation in OPEN status and blocks Contractor users', async () => {
      mockObsRepo.findOne.mockResolvedValue({
        id: 77,
        observationNumber: 'SO-2026-0077-MA',
        status: ObservationStatus.OPEN,
      });

      const closed = await obsService.closeObservation(77, {
        closedBy: 'HSE Manager',
        closedByUserId: 10,
        closedByUserRole: 'DEPARTMENT',
        closureComments: 'Verified closed',
      } as any);
      expect(closed.observation.status).toBe(ObservationStatus.CLOSED);

      mockObsRepo.findOne.mockResolvedValue({
        id: 78,
        observationNumber: 'SO-2026-0078-MA',
        status: ObservationStatus.ASSIGNED,
      });

      await expect(
        obsService.closeObservation(78, {
          closedBy: 'Contractor Lead',
          closedByUserId: 101,
          closedByUserRole: 'CONTRACTOR',
        } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('generates observation number with building suffix and supports multi-select filtering', async () => {
      mockObsRepo.find.mockResolvedValue([{ observationNumber: 'SO-2026-0009-MA' }]);
      const created = await obsService.createObservation({
        observationType: ObservationType.NEEDS_ATTENTION,
        subject: 'Cable trip hazard',
        safetyCategory: '6. Electrical Hazards',
        description: 'Loose cable',
        buildingName: 'MB',
        assignedContractorId: 5,
        assignedContractorName: 'Bilfinger',
        createdByUserId: 10,
        createdByUserName: 'Dept User',
        createdByRole: 'DEPARTMENT',
      } as any);

      expect(created.observation.observationNumber).toBe('SO-2026-0010-MB');
      expect(mockNotifService.triggerObservationNotification).toHaveBeenCalledTimes(1);

      const qb = createMockQueryBuilder([]);
      mockObsRepo.createQueryBuilder.mockReturnValue(qb);
      await obsService.findAll({
        status: 'OPEN,ASSIGNED',
        building: 'MA,MB',
        contractor: 'Bilfinger,NNE',
      });
      const clauses = qb.calls.map((c: any) => c.clause);
      expect(clauses).toContain('obs.status IN (:...statuses)');
      expect(clauses).toContain('obs.buildingName LIKE :b_0');
      expect(clauses).toContain('obs.buildingName LIKE :b_1');
    });
  });

  describe('TC-BE-04: IncidentsService Reopened Edit & Sub-Contractor Schema Sync', () => {
    let incService: IncidentsService;
    let mockIncidentRepo: any;
    let mockHeadsUpRepo: any;
    let mockInitialRepo: any;

    beforeEach(() => {
      mockIncidentRepo = {
        query: jest.fn().mockResolvedValue([]),
        findOne: jest.fn(),
        save: jest.fn(async (d) => d),
      };
      mockHeadsUpRepo = {
        query: jest.fn().mockResolvedValue([]),
        findOne: jest.fn(),
        create: jest.fn((d) => d),
        save: jest.fn(async (d) => d),
      };
      mockInitialRepo = {
        query: jest.fn().mockResolvedValue([]),
        findOne: jest.fn().mockResolvedValue(null),
      };

      incService = new IncidentsService(
        mockIncidentRepo,
        mockHeadsUpRepo,
        mockInitialRepo,
        { query: jest.fn().mockResolvedValue([]) } as any,
        { query: jest.fn().mockResolvedValue([]) } as any,
        { triggerIncidentSubmissionNotification: jest.fn().mockResolvedValue(undefined) } as any,
      );
    });

    it('includes sub_contractor ALTER TABLE migration in IncidentsService.onModuleInit', async () => {
      await incService.onModuleInit();
      const queries = mockIncidentRepo.query.mock.calls.map((c: any[]) => String(c[0]));
      expect(queries.some((q: string) => q.includes('ALTER TABLE `incidents` ADD COLUMN `sub_contractor`'))).toBe(true);
    });

    it('preserves prior approval logs and appends editHistory when editing a reopened Heads-Up incident', async () => {
      mockIncidentRepo.findOne.mockResolvedValue({
        id: 12,
        caseNumber: 'INC-2026-0012-MA',
        title: 'Old Title',
        reopenLogs: [{ reopenedBy: 'Dept', stage: 'HEADS_UP', reason: 'Update info' }],
        closedBy: null,
        categories: ['Near Miss'],
        actualSeverity: 1,
        potentialSeverity: 2,
      });
      mockHeadsUpRepo.findOne.mockResolvedValue({
        id: 22,
        incidentId: 12,
        approvedBy: 'Previous Approver',
        approverRole: 'HSE',
        editHistory: [{ action: 'Initial Submit', editedBy: 'User A' }],
      });

      const res = await incService.updateHeadsUp(12, {
        title: 'Updated Reopened Title',
        subContractor: 'SubCon Partners',
        editedBy: 'Contractor Editor',
        editorRole: 'CONTRACTOR',
        editReason: 'Added contractor details after reopen',
      });

      expect(res.incident.title).toBe('Updated Reopened Title');
      expect(res.incident.subContractor).toBe('SubCon Partners');
      expect(res.headsUp.approvedBy).toBe('Previous Approver');
      expect(res.headsUp.approverRole).toBe('HSE');
      expect(Array.isArray(res.headsUp.editHistory)).toBe(true);
      expect(res.headsUp.editHistory!.length).toBe(2);
    });
  });

  describe('TC-BE-05: SpotChecksService & SafetyInspectionsService Building Suffix & Multi-Select Filters', () => {
    it('supports building suffix and comma-separated multi-select filters in SpotChecksService', async () => {
      const qb = createMockQueryBuilder([]);
      const mockRepo: any = {
        query: jest.fn().mockResolvedValue([]),
        find: jest.fn().mockResolvedValue([{ spotCheckRef: 'SC-2026-0004-MA' }]),
        count: jest.fn().mockResolvedValue(4),
        create: jest.fn((d) => ({ id: 5, ...d })),
        save: jest.fn(async (d) => d),
        createQueryBuilder: jest.fn(() => qb),
      };
      const scService = new SpotChecksService(mockRepo);
      await scService.onModuleInit();
      expect(
        mockRepo.query.mock.calls.some((c: any[]) => String(c[0]).includes('ALTER TABLE `spot_checks` ADD COLUMN `sub_contractor`')),
      ).toBe(true);
      expect(
        mockRepo.query.mock.calls.some((c: any[]) => String(c[0]).includes('ALTER TABLE `spot_checks` ADD COLUMN `foreman_sub_contractor`')),
      ).toBe(true);

      const created = await scService.create({
        buildingName: 'JG',
        activityName: 'Working at height',
        companyInvolved: 'Bilfinger',
        subContractor: 'Apex Sub',
        foremanCompany: 'Bilfinger',
        foremanSubContractor: 'Foreman Apex Sub',
        createdByRole: 'DEPARTMENT',
      } as any);
      expect(created.spotCheckRef).toBe('SC-2026-0005-JG');
      expect(created.subContractor).toBe('Apex Sub');
      expect(created.foremanSubContractor).toBe('Foreman Apex Sub');

      await scService.findAll({ building: 'MA,JG', compliance: 'Yes,No', contractor: 'Bilfinger,NNE' });
      const clauses = qb.calls.map((c: any) => c.clause);
      expect(clauses).toContain('sc.building_name IN (:...bNames)');
      expect(clauses).toContain('sc.chk3_2 IN (:...comps)');
    });

    it('supports building suffix, manual participants, and multi-select filters in SafetyInspectionsService', async () => {
      const qb = createMockQueryBuilder([{ id: 8, inspectionNumber: 'SI-2026-0008-MB', status: 'CLOSED' }]);
      const mockItemRepo: any = {
        query: jest.fn().mockResolvedValue([]),
        find: jest.fn().mockResolvedValue([]),
        create: jest.fn((d) => d),
        save: jest.fn(async (d) => d),
      };
      const mockInspRepo: any = {
        query: jest.fn().mockResolvedValue([]),
        find: jest.fn().mockResolvedValue([]),
        findOne: jest.fn().mockResolvedValue({
          id: 8,
          inspectionNumber: 'SI-2026-0008-MB',
          participants: ['Manual Guest 1', 'Bilfinger'],
          items: [],
        }),
        count: jest.fn().mockResolvedValue(7),
        create: jest.fn((d) => ({ id: 8, ...d })),
        save: jest.fn(async (d) => ({ id: 8, ...d })),
        createQueryBuilder: jest.fn(() => qb),
      };
      const siService = new SafetyInspectionsService(
        mockInspRepo,
        mockItemRepo,
        { query: jest.fn().mockResolvedValue([]), findOne: jest.fn().mockResolvedValue(null), create: jest.fn((d) => d), save: jest.fn(async (d) => d) } as any,
        { find: jest.fn().mockResolvedValue([]) } as any,
      );

      const created = await siService.create({
        buildingName: 'MB',
        floorLevel: 'Level 2',
        participantsInvolved: ['Manual Guest 1', 'Bilfinger'],
        checklistItems: [],
        createdByRole: 'DEPARTMENT',
      } as any);
      expect(created.inspectionNumber).toBe('SI-2026-0008-MB');
      expect(created.participants).toEqual(['Manual Guest 1', 'Bilfinger']);

      await siService.findAll({ building: 'MA,MB', status: 'CLOSED,IN_PROGRESS' });
      const clauses = qb.calls.map((c: any) => c.clause);
      expect(clauses).toContain('(si.buildingName LIKE :bTerm_0 OR si.buildingId = :bId_0)');
      expect(clauses).toContain('si.status IN (:...statuses)');
      expect(qb.selectCols.length).toBeGreaterThan(0);
      expect(qb.selectCols).not.toContain('si.locationMapImage');
      expect(mockItemRepo.find).toHaveBeenCalled();
    });
  });

  if (isDevSouth) {
    describe('TC-BE-06 (Development South): PublicViewService Read-Only Share URLs', () => {
      it('generates and verifies module-scoped share links and rejects tampered tokens', async () => {
        const { PublicViewService } = require('./public-view/public-view.service');
        const jwt = require('@nestjs/jwt');
        const jwtSvc = new jwt.JwtService({ secret: 'test-secret' });
        const configSvc = { get: jest.fn().mockReturnValue('test-secret') };

        const pvService = new PublicViewService(
          configSvc as any,
          jwtSvc,
          {
            getIncidentDetails: jest.fn().mockResolvedValue({ incident: { id: 10, caseNumber: 'INC-2026-0010' } }),
            findByCaseNumber: jest.fn().mockResolvedValue(null),
          } as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          { find: jest.fn().mockResolvedValue([]) } as any,
          { find: jest.fn().mockResolvedValue([]) } as any,
          { find: jest.fn().mockResolvedValue([]) } as any,
          { find: jest.fn().mockResolvedValue([]) } as any,
        );

        const share = await pvService.generateShareLink('incident-management', 10);
        expect(share.url).toContain('/readonly/incident-management/10');
        expect(share.token).toBeTruthy();

        const verified = await pvService.verifyShareToken(share.token, 'incident-management', 10);
        expect(verified.canonicalId).toBe(10);

        await expect(pvService.verifyShareToken(share.token, 'spot-checks', 10)).rejects.toThrow();
        await expect(pvService.verifyShareToken('invalid.jwt.token', 'incident-management', 10)).rejects.toThrow(
          UnauthorizedException,
        );
      });
    });
  }

  describe('TC-BE-07: LocationMapsController Query-Based Preview & Traversal Safety', () => {
    it('serves valid location map files via query parameter and blocks missing/traversal paths', () => {
      const fs = require('fs');
      const path = require('path');
      const { LocationMapsController } = require('./common/controllers/location-maps.controller');
      const { findLocationMapFile } = require('./incidents/utils/location-map-storage.util');

      const tmpDir = path.join(process.cwd(), 'uploads', 'location-maps');
      fs.mkdirSync(tmpDir, { recursive: true });
      const tmpName = `jest_loc_map_${Date.now()}.jpg`;
      const tmpFile = path.join(tmpDir, tmpName);
      fs.writeFileSync(tmpFile, Buffer.from([0xff, 0xd8, 0xff]));

      try {
        expect(findLocationMapFile(`../../etc/passwd`)).toBeNull();
        expect(findLocationMapFile(tmpName)).toBe(tmpFile);

        const controller = new LocationMapsController();
        const makeRes = () => {
          const r: any = { statusCode: 200, body: null, sentFile: null };
          r.status = jest.fn((code: number) => {
            r.statusCode = code;
            return r;
          });
          r.send = jest.fn((b: any) => {
            r.body = b;
            return r;
          });
          r.sendFile = jest.fn((fp: string) => {
            r.sentFile = fp;
            return r;
          });
          return r;
        };

        const okRes = makeRes();
        controller.getPreview(tmpName, okRes);
        expect(okRes.sendFile).toHaveBeenCalledWith(tmpFile);

        const badRes = makeRes();
        controller.getPreview('', badRes);
        expect(badRes.statusCode).toBe(400);

        const missRes = makeRes();
        controller.getPreview('../nonexistent_file_999.jpg', missRes);
        expect(missRes.statusCode).toBe(404);

        const { observationMulterConfig } = require('./observations/config/multer.config');
        expect(observationMulterConfig.limits.fieldSize).toBeGreaterThanOrEqual(20 * 1024 * 1024);
      } finally {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
      }
    });
  });

  describe('TC-BE-08: Sub Contractor Rendering in Exportable Incident & Observation PDFs', () => {
    it('includes escaped Sub Contractor in IncidentPdfService and ObservationPdfService HTML when present', async () => {
      const { IncidentPdfService } = require('./incidents/services/incident-pdf.service');
      const { ObservationPdfService } = require('./observations/services/observation-pdf.service');

      const incPdf = new IncidentPdfService();
      const htmlWithSub = (incPdf as any).buildFullHtml({
        incident: {
          id: 42,
          caseNumber: 'INC-2026-0042',
          title: 'Subcontractor PDF Check',
          contractorsInvolved: 'Main Contractor Co',
          subContractor: 'Nordic Rigging <A&B>',
          stage: 'INVESTIGATION',
        },
        headsUp: { title: 'Subcontractor PDF Check', submittedBy: 'Inspector' },
        initialReport: { submittedBy: 'Inspector' },
        investigation: { problemStatement: 'Test', submittedBy: 'Lead' },
        actionItems: [],
      }, 'all');
      expect(htmlWithSub).toContain('Sub Contractor:');
      expect(htmlWithSub).toContain('Nordic Rigging &lt;A&amp;B&gt;');

      const htmlWithoutSub = (incPdf as any).buildFullHtml({
        incident: { id: 43, caseNumber: 'INC-2026-0043', title: 'No Sub', contractorsInvolved: 'Main Contractor Co' },
        headsUp: { title: 'No Sub', submittedBy: 'Inspector' },
        actionItems: [],
      }, '1');
      expect(htmlWithoutSub).not.toContain('<td class="lbl">Sub Contractor:</td>');

      const obsPdf = new ObservationPdfService();
      const obsHtmlWithSub = await (obsPdf as any).buildHtml({
        id: 77,
        observationNumber: 'SO-2026-0077',
        subject: 'Obs Subcontractor Check',
        assignedContractorName: 'Main Contractor Co',
        subContractor: 'Nordic Rigging <A&B>',
        observationType: ObservationType.NEGATIVE,
        status: ObservationStatus.OPEN,
        riskLevel: 'MEDIUM',
      }, []);
      expect(obsHtmlWithSub).toContain('Sub Contractor:');
      expect(obsHtmlWithSub).toContain('Nordic Rigging &lt;A&amp;B&gt;');

      const obsHtmlWithoutSub = await (obsPdf as any).buildHtml({
        id: 78,
        observationNumber: 'SO-2026-0078',
        subject: 'Obs No Sub',
        assignedContractorName: 'Main Contractor Co',
        observationType: ObservationType.NEGATIVE,
        status: ObservationStatus.OPEN,
        riskLevel: 'LOW',
      }, []);
      expect(obsHtmlWithoutSub).not.toContain('<td class="lbl">Sub Contractor:</td>');
    });
  });
});
