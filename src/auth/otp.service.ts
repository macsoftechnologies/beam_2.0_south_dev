import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class OtpService {
  constructor(@Optional() private configService?: ConfigService) {
    console.log('[OtpService] SMS OTP sending is disabled in development.');
  }

  /**
   * Generate a random 6-digit OTP
   */
  generateOtp(): string {
    return String(Math.floor(Math.random() * 1000000)).padStart(6, '0');
  }

  /**
   * Send OTP via SMS using Twilio
   */
  async sendOtpViaSms(phoneNumber: string, otp: string): Promise<boolean> {
    console.log(`[SMS Disabled] SMS sending is disabled in development. Suppressed SMS to: ${phoneNumber}`);
    return false;
  }

  /**
   * Validate OTP expiry (5 minutes)
   */
  isOtpValid(otpCreatedAt: Date): boolean {
    if (!otpCreatedAt) return false;
    const expiryTime = 5 * 60 * 1000; // 5 minutes
    return Date.now() - new Date(otpCreatedAt).getTime() < expiryTime;
  }
}
