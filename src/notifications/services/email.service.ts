import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import {
  formatEmailHtmlWithSite,
  formatEmailSubjectWithSite,
  formatEmailTextWithSite,
  resolveProjectSiteName,
} from '../../common/utils/project-site.util';

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private transporter: nodemailer.Transporter | null = null;
  private readonly fromEmail: string;

  constructor(@Optional() private readonly configService?: ConfigService) {
    const rawHost = this.configService?.get<string>('SMTP_HOST') || this.configService?.get<string>('MAIL_HOST') || process.env.SMTP_HOST || process.env.MAIL_HOST;
    const rawPort = this.configService?.get<number | string>('SMTP_PORT') || this.configService?.get<number | string>('MAIL_PORT') || process.env.SMTP_PORT || process.env.MAIL_PORT || 587;
    const rawUser = this.configService?.get<string>('SMTP_USER') || this.configService?.get<string>('MAIL_USER') || process.env.SMTP_USER || process.env.MAIL_USER;
    const rawPass = this.configService?.get<string>('SMTP_PASS') || this.configService?.get<string>('MAIL_PASS') || process.env.SMTP_PASS || process.env.MAIL_PASS;
    const rawFrom = this.configService?.get<string>('SMTP_FROM') || this.configService?.get<string>('MAIL_FROM') || process.env.SMTP_FROM || process.env.MAIL_FROM || 'helpdesk@safesiteworks.com';

    const host = rawHost ? rawHost.trim() : '';
    const port = Number(typeof rawPort === 'string' ? rawPort.trim() : rawPort);
    const user = rawUser ? rawUser.trim() : '';
    const pass = rawPass ? rawPass.trim() : '';
    this.fromEmail = rawFrom ? rawFrom.trim() : 'helpdesk@safesiteworks.com';

    if (host && user && pass) {
      try {
        this.transporter = nodemailer.createTransport({
          host,
          port,
          secure: port === 465,
          auth: { user, pass },
        });
        this.logger.log(`[EmailService] Initialized SMTP transporter on ${host}:${port} (from: ${this.fromEmail})`);
      } catch (err: any) {
        this.logger.warn(`[EmailService] Failed to initialize SMTP transporter: ${err.message}`);
      }
    } else {
      this.logger.warn(`[EmailService] SMTP credentials not fully configured in .env (host=${host ? 'yes' : 'no'}, user=${user ? 'yes' : 'no'}, pass=${pass ? 'yes' : 'no'}). Emails will be logged to console in development.`);
    }
  }

  /**
   * Resolve active project site name (e.g. M3 South, M3 North, M3 Infrastructure).
   */
  getProjectSiteName(): string {
    return resolveProjectSiteName(this.configService);
  }

  /**
   * Send an email to a single or multiple recipients.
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
    const { to, subject, text, html, attachments } = options;
    const recipients = Array.isArray(to) ? to.join(', ') : to;

    if (!recipients || !recipients.trim()) {
      this.logger.warn(`[EmailService] No recipient email address provided. Skipping email.`);
      return false;
    }

    const projectSiteName = this.getProjectSiteName();
    const formattedSubject = formatEmailSubjectWithSite(subject, projectSiteName);
    const formattedText = formatEmailTextWithSite(text, projectSiteName);
    const formattedHtml = formatEmailHtmlWithSite(html, formattedText, projectSiteName);

    if (!this.transporter) {
      this.logger.log(`[Email Dispatched (Dev Fallback Log)] To: ${recipients} | Subject: "${formattedSubject}" | Attachments: ${attachments?.length || 0} | Content: ${formattedText}`);
      return true;
    }

    try {
      this.logger.log(`[EmailService] Dispatching email to: ${recipients} | Subject: "${formattedSubject}" | Attachments: ${attachments?.length || 0}`);
      const info = await this.transporter.sendMail({
        from: `"BEAM - ${projectSiteName} Alerts" <${this.fromEmail}>`,
        to: recipients,
        subject: formattedSubject,
        text: formattedText,
        html: formattedHtml,
        attachments,
      });
      this.logger.log(`[EmailService] Email sent successfully to ${recipients}. Response: ${info.response || info.messageId}`);
      return true;
    } catch (err: any) {
      this.logger.error(`[EmailService] Failed to send email to ${recipients}: ${err.message}`, err.stack);
      return false;
    }
  }
}

