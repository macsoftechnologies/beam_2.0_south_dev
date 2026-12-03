import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { formatSmsWithSite, resolveProjectSiteName } from '../../common/utils/project-site.util';

@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);

  constructor(@Optional() private readonly configService?: ConfigService) {
    this.logger.log(`[SmsService] SMS sending is disabled in development. All outgoing SMS messages will be suppressed.`);
  }

  /**
   * Format phone number to international E.164
   */
  private formatPhoneNumber(phoneNumber: string): string {
    const clean = String(phoneNumber || '').trim();
    if (!clean) return '';

    if (clean.startsWith('00')) {
      return '+' + clean.slice(2);
    } else if (clean.startsWith('+')) {
      return clean;
    } else {
      const onlyDigits = clean.replace(/\D/g, '');
      if (onlyDigits.length === 8) {
        return '+45' + onlyDigits; // Default Danish country code
      } else {
        return '+' + onlyDigits;
      }
    }
  }

  /**
   * Resolve active project site name (e.g. M3 South, M3 North, M3 Infrastructure).
   */
  getProjectSiteName(): string {
    return resolveProjectSiteName(this.configService);
  }

  /**
   * SMS dispatch is disabled in development; logs and suppresses all outgoing SMS messages.
   */
  async sendSms(phoneNumber: string, messageBody: string): Promise<boolean> {
    const to = this.formatPhoneNumber(phoneNumber);
    if (!to) {
      this.logger.warn(`[SmsService] Invalid or empty phone number provided. Skipping SMS.`);
      return false;
    }

    const formattedBody = formatSmsWithSite(messageBody, this.getProjectSiteName());
    this.logger.log(`[SMS Disabled] SMS sending is disabled in development. Suppressed SMS to: ${to} | Message: "${formattedBody}"`);
    return false;
  }
}
