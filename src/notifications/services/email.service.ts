import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  formatEmailSubjectWithSite,
  resolveProjectSiteName,
} from '../../common/utils/project-site.util';

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly fromEmail: string;

  constructor(@Optional() private readonly configService?: ConfigService) {
    const rawFrom = this.configService?.get<string>('SMTP_FROM') || this.configService?.get<string>('MAIL_FROM') || process.env.SMTP_FROM || process.env.MAIL_FROM || 'helpdesk@safesiteworks.com';
    this.fromEmail = rawFrom ? rawFrom.trim() : 'helpdesk@safesiteworks.com';
    this.logger.log(`[EmailService] Email sending is disabled in development (configured from: ${this.fromEmail}). All outgoing emails will be suppressed.`);
  }

  /**
   * Resolve active project site name (e.g. M3 South, M3 North, M3 Infrastructure).
   */
  getProjectSiteName(): string {
    return resolveProjectSiteName(this.configService);
  }

  /**
   * Email dispatch is disabled in development; logs and suppresses all outgoing emails.
   */
  async sendEmail(options: {
    to: string | string[];
    subject: string;
    text: string;
    html?: string;
    attachments?: Array<{
      filename: string;
      content?: any;
      path?: string;
      contentType?: string;
      encoding?: string;
    }>;
  }): Promise<boolean> {
    const { to, subject, attachments } = options;
    const recipients = Array.isArray(to) ? to.join(', ') : to;

    if (!recipients || !recipients.trim()) {
      this.logger.warn(`[EmailService] No recipient email address provided. Skipping email.`);
      return false;
    }

    const projectSiteName = this.getProjectSiteName();
    const formattedSubject = formatEmailSubjectWithSite(subject, projectSiteName);

    this.logger.log(
      `[Email Disabled] Email sending is disabled in development. Suppressed email to: ${recipients} | Subject: "${formattedSubject}" | Attachments: ${attachments?.length || 0}`,
    );
    return false;
  }
}

