import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CreateShareLinkDto } from './dto/create-share-link.dto';
import { PublicViewService } from './public-view.service';

@Controller('public-view')
export class PublicViewController {
  constructor(private readonly publicViewService: PublicViewService) {}

  private extractToken(queryToken?: string, headerToken?: string, authHeader?: string): string | undefined {
    if (queryToken && queryToken.trim()) return queryToken.trim();
    if (headerToken && headerToken.trim()) return headerToken.trim();
    if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
      return authHeader.slice(7).trim();
    }
    return undefined;
  }

  /**
   * Generate a permanent, signed read-only client view URL for a specific module + record.
   * POST /public-view/share-link
   */
  @Post('share-link')
  @UseGuards(JwtAuthGuard)
  async createShareLink(@Body() dto: CreateShareLinkDto) {
    return await this.publicViewService.generateShareLink(
      dto.module,
      dto.recordId,
      dto.frontendBaseUrl,
    );
  }

  /**
   * Token-gated safety inspection photo preview for read-only client URLs.
   * GET /public-view/safety-inspection/:id/photo-preview?file=...&token=...
   */
  @Get('safety-inspection/:id/photo-preview')
  async getInspectionPhotoPreview(
    @Param('id') id: string,
    @Query('file') file: string,
    @Query('token') queryToken?: string,
    @Headers('x-share-token') headerToken?: string,
    @Headers('authorization') authHeader?: string,
    @Res() res?: Response,
  ) {
    const token = this.extractToken(queryToken, headerToken, authHeader);
    await this.publicViewService.verifyShareToken(token, 'safety-inspection', id);

    if (!file) {
      throw new BadRequestException('File parameter required');
    }

    const filePath = this.publicViewService.findSafetyInspectionPhotoOnDisk(file);
    if (filePath && res) {
      return res.sendFile(filePath);
    }

    return res?.status(HttpStatus.NOT_FOUND).send('Photo not found on disk');
  }

  /**
   * Token-gated inline PDF export for any of the 4 modules.
   * GET /public-view/:module/:id/export-pdf?token=...
   */
  @Get(':module/:id/export-pdf')
  async exportPdf(
    @Param('module') module: string,
    @Param('id') id: string,
    @Query('token') queryToken: string,
    @Query('form') form: string,
    @Query('stage') stage: string,
    @Query('includeWitnesses') includeWitnesses: string,
    @Query('includeAttachments') includeAttachments: string,
    @Headers('x-share-token') headerToken: string,
    @Headers('authorization') authHeader: string,
    @Res() res: Response,
  ) {
    const token = this.extractToken(queryToken, headerToken, authHeader);
    const { buffer, fileName } = await this.publicViewService.generatePublicPdf(module, id, token, {
      form,
      stage,
      includeWitnesses,
      includeAttachments,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
    res.setHeader('Content-Length', buffer.length);
    res.end(buffer);
  }

  /**
   * Token-gated attachment PDF download for any of the 4 modules.
   * GET /public-view/:module/:id/download-pdf?token=...
   */
  @Get(':module/:id/download-pdf')
  async downloadPdf(
    @Param('module') module: string,
    @Param('id') id: string,
    @Query('token') queryToken: string,
    @Query('form') form: string,
    @Query('stage') stage: string,
    @Query('includeWitnesses') includeWitnesses: string,
    @Query('includeAttachments') includeAttachments: string,
    @Headers('x-share-token') headerToken: string,
    @Headers('authorization') authHeader: string,
    @Res() res: Response,
  ) {
    const token = this.extractToken(queryToken, headerToken, authHeader);
    const { buffer, fileName } = await this.publicViewService.generatePublicPdf(module, id, token, {
      form,
      stage,
      includeWitnesses,
      includeAttachments,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('Content-Length', buffer.length);
    res.end(buffer);
  }

  /**
   * Token-gated read-only record fetch for Incident Management, Safety Observations, Safety Inspection, and Spot Checks.
   * GET /public-view/:module/:id?token=...
   */
  @Get(':module/:id')
  async getPublicRecord(
    @Param('module') module: string,
    @Param('id') id: string,
    @Query('token') queryToken?: string,
    @Headers('x-share-token') headerToken?: string,
    @Headers('authorization') authHeader?: string,
  ) {
    const token = this.extractToken(queryToken, headerToken, authHeader);
    return await this.publicViewService.getPublicRecord(module, id, token);
  }
}
