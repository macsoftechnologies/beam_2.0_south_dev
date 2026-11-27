import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  ExceptionFilter,
  HttpException,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { Request, Response } from 'express';

interface UploadLimitRule {
  pattern: RegExp;
  maxFileSizeLabel: string;
  getCountMessage: (field?: string) => string;
  sizeMessage: string;
}

const UPLOAD_LIMIT_RULES: UploadLimitRule[] = [
  {
    pattern: /\/incidents\/[^/]+\/initial-report/i,
    maxFileSizeLabel: '20 MB',
    getCountMessage: () =>
      'Maximum 10 files are allowed for Incident Initial Report photos & attachments. Please upload 10 or fewer files.',
    sizeMessage:
      'One or more files exceed the maximum allowed size of 20 MB per file for Incident Management.',
  },
  {
    pattern: /\/incidents\/(upload-image|upload-attachment)/i,
    maxFileSizeLabel: '20 MB',
    getCountMessage: () =>
      'Only 1 file can be uploaded at a time on this Incident Management upload endpoint.',
    sizeMessage:
      'File exceeds the maximum allowed size of 20 MB per file for Incident Management.',
  },
  {
    pattern: /\/incidents/i,
    maxFileSizeLabel: '20 MB',
    getCountMessage: () =>
      'Maximum 10 files are allowed per upload for Incident Management. Please upload 10 or fewer files.',
    sizeMessage:
      'One or more files exceed the maximum allowed size of 20 MB per file for Incident Management.',
  },
  {
    pattern: /\/observations/i,
    maxFileSizeLabel: '20 MB',
    getCountMessage: () =>
      'Maximum 10 files are allowed per upload for Safety Observations. Please upload 10 or fewer files.',
    sizeMessage:
      'One or more files exceed the maximum allowed size of 20 MB per file for Safety Observations.',
  },
  {
    pattern: /\/safety-inspections/i,
    maxFileSizeLabel: '25 MB',
    getCountMessage: () =>
      'Maximum 10 files are allowed per upload for Safety Inspections. Please upload 10 or fewer files.',
    sizeMessage:
      'One or more files exceed the maximum allowed size of 25 MB per file for Safety Inspections.',
  },
  {
    pattern: /\/requests\/files/i,
    maxFileSizeLabel: '25 MB',
    getCountMessage: () =>
      'Maximum 20 RAMS files are allowed per upload for Work Permits / Requests. Please upload 20 or fewer files.',
    sizeMessage:
      'One or more files exceed the maximum allowed size of 25 MB per file for Work Permits / Requests.',
  },
  {
    pattern: /\/requests/i,
    maxFileSizeLabel: '25 MB',
    getCountMessage: (field?: string) => {
      if (field && /image/i.test(field)) {
        return 'Maximum 10 images are allowed per field for Work Permits / Requests. Please upload 10 or fewer images.';
      }
      return 'Maximum 10 RAMS files are allowed per upload for Work Permits / Requests. Please upload 10 or fewer files.';
    },
    sizeMessage:
      'One or more files exceed the maximum allowed size of 25 MB per file for Work Permits / Requests.',
  },
  {
    pattern: /\/subcontractors/i,
    maxFileSizeLabel: '2 MB',
    getCountMessage: () =>
      'Only 1 contractor logo image file can be uploaded.',
    sizeMessage:
      'Contractor logo file exceeds the maximum allowed size of 2 MB.',
  },
];

@Catch(HttpException)
export class UploadExceptionFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    const status = exception.getStatus();
    const exceptionResponse = exception.getResponse();

    const rawMessage =
      typeof exceptionResponse === 'string'
        ? exceptionResponse
        : (exceptionResponse as Record<string, any>)?.message;
    const messageStr = Array.isArray(rawMessage)
      ? rawMessage.join(', ')
      : String(rawMessage || exception.message || '');

    const cleanUrl = (request.originalUrl || request.url || '').split('?')[0];
    const matchedRule = UPLOAD_LIMIT_RULES.find((rule) =>
      rule.pattern.test(cleanUrl),
    );

    if (
      exception instanceof PayloadTooLargeException ||
      /file too large/i.test(messageStr)
    ) {
      const friendlyMessage =
        matchedRule?.sizeMessage ||
        'Uploaded file exceeds the maximum allowed file size limit.';
      return response.status(status).json({
        statusCode: status,
        error: 'Payload Too Large',
        message: friendlyMessage,
      });
    }

    if (
      exception instanceof BadRequestException &&
      /^(Unexpected field|Too many files|Too many parts)/i.test(messageStr)
    ) {
      const fieldMatch = messageStr.match(/^(?:Unexpected field|Too many files)\s*-\s*(.+)$/i);
      const field = fieldMatch?.[1]?.trim();
      const friendlyMessage =
        matchedRule?.getCountMessage(field) ||
        `Upload file limit exceeded${field ? ` on field "${field}"` : ''}. Please reduce the number of files and try again.`;

      return response.status(status).json({
        statusCode: status,
        error: 'Bad Request',
        message: friendlyMessage,
      });
    }

    if (typeof exceptionResponse === 'object' && exceptionResponse !== null) {
      return response.status(status).json(exceptionResponse);
    }

    return response.status(status).json({
      statusCode: status,
      message: exceptionResponse,
    });
  }
}
