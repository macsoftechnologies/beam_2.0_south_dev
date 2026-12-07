import { Controller, Get, Post, Put, Delete, Body, Param, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { SpotChecksService } from '../services/spot-checks.service';
import { SpotCheckPdfService } from '../services/spot-check-pdf.service';
import { CreateSpotCheckDto } from '../dtos/create-spot-check.dto';
import { UpdateSpotCheckDto } from '../dtos/update-spot-check.dto';
import { buildReadOnlyUrl } from '../../common/utils/readonly-url.util';

@Controller('spot-checks')
export class SpotChecksController {
  constructor(
    private readonly scService: SpotChecksService,
    private readonly scPdfService: SpotCheckPdfService,
  ) {}

  /**
   * Create a new Spot Check
   * POST /spot-checks
   */
  @Post()
  async create(@Body() dto: CreateSpotCheckDto, @Query('userRole') userRole?: string) {
    return await this.scService.create(dto, { role: userRole });
  }

  /**
   * Aggregated Dashboard Statistics
   * GET /spot-checks/stats
   */
  @Get('stats')
  async getStats(
    @Query('building') building?: string,
    @Query('contractor') contractor?: string,
    @Query('contractorId') contractorId?: string,
    @Query('userRole') userRole?: string,
  ) {
    const cId = contractorId ? parseInt(contractorId, 10) : undefined;
    return await this.scService.getStats({ building, contractor, contractorId: cId, userRole });
  }

  /**
   * List Department users for Spot Checks module (Inspector filter options)
   * GET /spot-checks/inspectors
   */
  @Get('inspectors')
  async getInspectors() {
    return await this.scService.getSpotCheckInspectors();
  }

  /**
   * List Spot Checks with search, filters, and pagination
   * GET /spot-checks
   */
  @Get()
  async findAll(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('building') building?: string,
    @Query('contractor') contractor?: string,
    @Query('contractorId') contractorId?: string,
    @Query('userRole') userRole?: string,
    @Query('compliance') compliance?: string,
    @Query('inspector') inspector?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    const cId = contractorId ? parseInt(contractorId, 10) : undefined;
    const res: any = await this.scService.findAll({
      page: page ? parseInt(page, 10) : 1,
      limit: limit ? parseInt(limit, 10) : 10,
      status,
      search,
      building,
      contractor,
      contractorId: cId,
      userRole,
      compliance,
      inspector,
      dateFrom,
      dateTo,
    });
    if (Array.isArray(res?.spotChecks)) {
      res.spotChecks.forEach((sc: any) => {
        if (sc?.id) sc.readOnlyUrl = buildReadOnlyUrl('spot-checks', sc.id);
      });
    }
    return res;
  }

  /**
   * Export Spot Check Official Form as PDF
   * GET /spot-checks/:id/export-pdf
   */
  @Get(':id/export-pdf')
  async exportPdf(
    @Param('id') id: string,
    @Query('includeAttachments') includeAttachmentsQuery: string,
    @Res() res: Response,
  ) {
    const numericId = parseInt(id, 10);
    const spotCheck = await this.scService.findOne(numericId);
    const includeAttachments = includeAttachmentsQuery === undefined ? true : (includeAttachmentsQuery === 'true' || includeAttachmentsQuery === '1');
    const pdfBuffer = await this.scPdfService.generateSpotCheckPdf(spotCheck, includeAttachments);
    const ref = spotCheck.spotCheckRef || `SC-${spotCheck.id}`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${ref}_HSE_Spot_Check.pdf"`);
    res.setHeader('Content-Length', pdfBuffer.length);
    res.end(pdfBuffer);
  }

  /**
   * Download Spot Check PDF
   * GET /spot-checks/:id/download-pdf
   */
  @Get(':id/download-pdf')
  async downloadPdf(
    @Param('id') id: string,
    @Query('includeAttachments') includeAttachmentsQuery: string,
    @Res() res: Response,
  ) {
    const numericId = parseInt(id, 10);
    const spotCheck = await this.scService.findOne(numericId);
    const includeAttachments = includeAttachmentsQuery === undefined ? true : (includeAttachmentsQuery === 'true' || includeAttachmentsQuery === '1');
    const pdfBuffer = await this.scPdfService.generateSpotCheckPdf(spotCheck, includeAttachments);
    const ref = spotCheck.spotCheckRef || `SC-${spotCheck.id}`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${ref}_HSE_Spot_Check.pdf"`);
    res.setHeader('Content-Length', pdfBuffer.length);
    res.end(pdfBuffer);
  }

  /**
   * Get single Spot Check by ID
   * GET /spot-checks/:id
   */
  @Get(':id')
  async findOne(@Param('id') id: string) {
    const sc: any = await this.scService.findOne(parseInt(id, 10));
    if (sc?.id) {
      sc.readOnlyUrl = buildReadOnlyUrl('spot-checks', sc.id);
    }
    return sc;
  }

  /**
   * Update Spot Check by ID
   * PUT /spot-checks/:id
   */
  @Put(':id')
  async update(@Param('id') id: string, @Body() dto: UpdateSpotCheckDto) {
    return await this.scService.update(parseInt(id, 10), dto);
  }

  /**
   * Delete Spot Check by ID
   * DELETE /spot-checks/:id
   */
  @Delete(':id')
  async remove(@Param('id') id: string) {
    return await this.scService.remove(parseInt(id, 10));
  }
}
