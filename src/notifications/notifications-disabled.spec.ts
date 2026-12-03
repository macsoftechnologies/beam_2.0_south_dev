jest.mock('../incidents/services/incident-pdf.service', () => ({
  IncidentPdfService: class {},
}));
jest.mock('../incidents/services/incidents.service', () => ({
  IncidentsService: class {},
}));

import { EmailService } from './services/email.service';
import { SmsService } from './services/sms.service';
import { OtpService } from '../auth/otp.service';
import { NotificationsService } from './notifications.service';

describe('South Development - SMS and Email Notifications Disabled', () => {
  const mockConfigService = {
    get: jest.fn((key: string) => {
      const env: Record<string, string> = {
        SMTP_HOST: 'smtp.sendgrid.net',
        SMTP_PORT: '587',
        SMTP_USER: 'apikey',
        SMTP_PASS: 'SG.fake-key',
        SMTP_FROM: 'helpdesk@safesiteworks.com',
        TWILIO_ACCOUNT_SID: 'ACfake',
        TWILIO_AUTH_TOKEN: 'fake-token',
        TWILIO_MESSAGING_SERVICE_SID: 'MGfake',
        PROJECT_SITE_NAME: 'M3 South',
      };
      return env[key];
    }),
  } as any;

  it('suppresses outgoing emails in EmailService even when SMTP credentials exist', async () => {
    const emailService = new EmailService(mockConfigService);
    const result = await emailService.sendEmail({
      to: 'test@example.com',
      subject: 'Test Alert',
      text: 'Hello',
      html: '<p>Hello</p>',
    });

    expect(result).toBe(false);
    expect((emailService as any).transporter).toBeUndefined();
  });

  it('suppresses outgoing SMS in SmsService even when Twilio credentials exist', async () => {
    const smsService = new SmsService(mockConfigService);
    const result = await smsService.sendSms('31900094', 'Test SMS Alert');

    expect(result).toBe(false);
    expect((smsService as any).twilioClient).toBeUndefined();
  });

  it('suppresses OTP SMS in OtpService even when Twilio credentials exist', async () => {
    const otpService = new OtpService(mockConfigService);
    const result = await otpService.sendOtpViaSms('31900094', '123456');

    expect(result).toBe(false);
    expect((otpService as any).twilioClient).toBeUndefined();
  });

  describe('NotificationsService keeps In-App notifications and skips Email/SMS', () => {
    let service: NotificationsService;
    let mockNotificationRepo: any;
    let mockEmailService: any;
    let mockSmsService: any;
    let mockIncidentPdfService: any;
    let mockUserRepo: any;

    beforeEach(() => {
      mockNotificationRepo = {
        create: jest.fn((data) => data),
        save: jest.fn().mockResolvedValue({ id: 1 }),
      };
      mockEmailService = {
        sendEmail: jest.fn().mockResolvedValue(false),
        getProjectSiteName: jest.fn().mockReturnValue('M3 South'),
      };
      mockSmsService = {
        sendSms: jest.fn().mockResolvedValue(false),
      };
      mockIncidentPdfService = {
        generateIncidentPdf: jest.fn().mockResolvedValue(Buffer.from('pdf')),
      };
      mockUserRepo = {
        findOne: jest.fn().mockResolvedValue({ id: 99, username: 'actor' }),
        createQueryBuilder: jest.fn().mockReturnValue({
          leftJoin: jest.fn().mockReturnThis(),
          select: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue([]),
          getRawMany: jest.fn().mockResolvedValue([]),
          getRawOne: jest.fn().mockResolvedValue(null),
        }),
      };

      service = new NotificationsService(
        mockNotificationRepo,
        {} as any,
        {} as any,
        mockUserRepo,
        { findOne: jest.fn().mockResolvedValue(null) } as any,
        { findOne: jest.fn().mockResolvedValue(null) } as any,
        {} as any,
        {} as any,
        {} as any,
        mockEmailService,
        mockSmsService,
        mockIncidentPdfService,
        {} as any,
      );

      jest.spyOn(service as any, 'getUserDisplayName').mockResolvedValue('Test Actor');
      jest.spyOn(service as any, 'isObservationActorContractor').mockResolvedValue(false);
      jest.spyOn(service as any, 'getContractorUsersForIncidentManagementByCompany').mockResolvedValue([
        { id: 10, username: 'c1', email: 'c1@example.com', phone: '+4512345678', name: 'Contractor 1', companyName: 'Acme' },
      ]);
      jest.spyOn(service as any, 'getContractorUsersForSafetyObservationsByCompany').mockResolvedValue([
        { id: 10, username: 'c1', email: 'c1@example.com', phone: '+4512345678', name: 'Contractor 1', companyName: 'Acme' },
      ]);
      jest.spyOn(service as any, 'findIncidentSubmitterUser').mockResolvedValue({
        email: 'submitter@example.com',
        userId: 11,
        name: 'Submitter',
      });
      jest.spyOn(service as any, 'getIncidentNotificationGroupUsers').mockResolvedValue([
        {
          id: 1,
          userId: 12,
          username: 'groupUser',
          email: 'group@example.com',
          phone: '+4511223344',
          isInAppEnabled: true,
          isEmailEnabled: true,
          isSmsEnabled: true,
          isManualContact: false,
        },
        {
          id: 2,
          userId: null,
          username: 'manualUser',
          email: 'manual@example.com',
          phone: '+4599887766',
          isInAppEnabled: false,
          isEmailEnabled: true,
          isSmsEnabled: true,
          isManualContact: true,
        },
      ]);
    });

    it('sends in-app notifications without email/sms on observation escalation and creation', async () => {
      await service.triggerObservationNotification(
        {
          id: 100,
          observationNumber: 'OBS-100',
          subject: 'Hazard',
          safetyCategory: 'Safety',
          riskLevel: 'High',
          assignedContractorName: 'Acme',
          assignedContractorId: 5,
        },
        'ESCALATED',
        1,
        'Test Actor',
        'Department',
        'Reason',
        { escalatedIncidentId: 200, incidentCaseNumber: 'INC-200' },
      );

      await service.triggerObservationNotification(
        {
          id: 101,
          observationNumber: 'OBS-101',
          subject: 'PPE',
          safetyCategory: 'PPE',
          riskLevel: 'Low',
          assignedContractorName: 'Acme',
          assignedContractorId: 5,
        },
        'CREATED',
        1,
        'Test Actor',
        'Department',
      );

      expect(mockNotificationRepo.save).toHaveBeenCalledTimes(2);
      expect(mockEmailService.sendEmail).not.toHaveBeenCalled();
      expect(mockSmsService.sendSms).not.toHaveBeenCalled();
    });

    it('sends in-app notifications without email/sms/pdf on incident submission, late submission, reopen, and approval', async () => {
      const incident = { id: 200, caseNumber: 'INC-200', categories: ['Safety'] };

      await service.triggerIncidentLateSubmissionNotification({
        incident,
        stepName: 'Initial Report',
        deadlineDate: new Date(),
        lateReason: 'Delay',
        submitterUserId: 11,
      });

      await service.triggerIncidentSubmissionNotification(incident, 'Heads-Up', 'Acme', 1, 'GROUP_2', false);
      await service.triggerIncidentReopenedNotification(incident, 'Admin', 'Need more info', 'INITIAL_REPORT', 'Admin', 1);
      await service.triggerIncidentApprovalNotification(incident, 'Investigation', 'Admin', 1, true, false);

      expect(mockNotificationRepo.save).toHaveBeenCalledTimes(4);
      expect(mockEmailService.sendEmail).not.toHaveBeenCalled();
      expect(mockSmsService.sendSms).not.toHaveBeenCalled();
      expect(mockIncidentPdfService.generateIncidentPdf).not.toHaveBeenCalled();
    });
  });
});
