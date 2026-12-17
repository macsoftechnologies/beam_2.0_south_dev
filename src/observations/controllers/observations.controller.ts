import { Controller, Get, Post, Put, Delete, Body, Param, Query, ParseIntPipe, UseInterceptors, UploadedFiles, UploadedFile, BadRequestException, Res, Req } from '@nestjs/common';
import { Response } from 'express';
import { FilesInterceptor, FileInterceptor } from '@nestjs/platform-express';
import 'multer';
import { ObservationsService } from '../services/observations.service';
import { ObservationPdfService } from '../services/observation-pdf.service';
import { CreateObservationDto } from '../dtos/create-observation.dto';
import { UpdateObservationDto } from '../dtos/update-observation.dto';
import { ContractorReviewDto, ReassignObservationDto, ResolveObservationDto, CloseObservationDto, EscalateObservationDto } from '../dtos/workflow.dto';
import { ObservationType, ObservationRiskLevel, ObservationStatus } from '../entities/observation.entity';
import { observationMulterConfig } from '../config/multer.config';
import { buildReadOnlyUrl } from '../../common/utils/readonly-url.util';
import { resolveRequestUserId } from '../../common/utils/request-user.util';

@Controller('observations')
export class ObservationsController {
  constructor(
    private readonly obsService: ObservationsService,
    private readonly obsPdfService: ObservationPdfService,
  ) {}

  /**
   * Download Observation Official PDF
   * GET /observations/:id/download-pdf
   */
  @Get(':id/download-pdf')
  async downloadPdf(@Param('id') id: string, @Req() req: any, @Res() res: any) {
    const reqUserId = resolveRequestUserId(req);
    const details = await this.obsService.findOne(id, reqUserId, true);
    const obs = details.observation;
    const history = details.history || [];
    const pdfBuffer = await this.obsPdfService.generateObservationPdf(obs, history);
    const ref = obs.observationNumber || `SO-${obs.id}`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${ref}_Safety_Observation.pdf"`);
    res.setHeader('Content-Length', pdfBuffer.length);
    res.end(pdfBuffer);
  }

  /**
   * Upload photo files for observations via Multer into uploads/observations/
   * POST /observations/upload-images
   */
  @Post('upload-images')
  @UseInterceptors(FilesInterceptor('files', 10, observationMulterConfig))
  uploadMultipleImages(@UploadedFiles() files: any[]) {
    if (!files || files.length === 0) {
      throw new BadRequestException('No photo files were provided for upload.');
    }
    const urls = files.map((file) => `/uploads/observations/${file.filename}`);
    return {
      statusCode: 200,
      message: `${files.length} photo(s) uploaded successfully`,
      urls,
    };
  }

  /**
   * Create a new Safety Observation
   * POST /observations
   * Supports BOTH JSON body AND direct multipart/form-data photo file uploads!
   */
  @Post()
  @UseInterceptors(FilesInterceptor('photos', 10, observationMulterConfig))
  async createObservation(
    @Body() dto: CreateObservationDto,
    @UploadedFiles() files?: any[],
    @Req() req?: any,
  ) {
    if (dto.createdByUserId === undefined || dto.createdByUserId === null) {
      const reqUserId = resolveRequestUserId(req);
      if (reqUserId !== undefined) dto.createdByUserId = reqUserId;
    }
    let photosList: string[] = [];

    if (dto.photos) {
      if (typeof dto.photos === 'string') {
        try {
          photosList = JSON.parse(dto.photos);
        } catch {
          photosList = [dto.photos];
        }
      } else if (Array.isArray(dto.photos)) {
        photosList = dto.photos;
      }
    }

    // Append URLs of any direct file uploads in this request
    if (files && files.length > 0) {
      const uploadedUrls = files.map((file) => `/uploads/observations/${file.filename}`);
      photosList = [...photosList, ...uploadedUrls];
    }

    dto.photos = photosList;

    return await this.obsService.createObservation(dto);
  }

  /**
   * Publish a DRAFT Safety Observation to its original active status (OPEN / ASSIGNED / CLOSED)
   * POST /observations/:id/publish
   */
  @Post(':id/publish')
  async publishDraft(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: any,
    @Query('userId') userId?: string,
  ) {
    const reqUserId = resolveRequestUserId(req, userId);
    return await this.obsService.publishDraft(id, reqUserId);
  }

  /**
   * Update core observation record details (Department/Admin users)
   * PUT /observations/:id
   * Supports BOTH JSON body AND direct multipart/form-data photo file uploads!
   */
  @Put(':id')
  @UseInterceptors(FilesInterceptor('photos', 10, observationMulterConfig))
  async updateObservation(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateObservationDto,
    @UploadedFiles() files?: any[],
  ) {
    return await this.obsService.updateObservationDetails(id, dto, files);
  }

  /**
   * Contractor Review Action: ACCEPT or REJECT with mandatory remarks and optional photos
   * POST /observations/:id/contractor-review
   */
  @Post(':id/contractor-review')
  @UseInterceptors(FilesInterceptor('photos', 10, observationMulterConfig))
  async contractorReview(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ContractorReviewDto,
    @UploadedFiles() files?: any[],
  ) {
    let photosList: string[] = [];

    if (dto.photos) {
      if (typeof dto.photos === 'string') {
        try {
          photosList = JSON.parse(dto.photos);
        } catch {
          photosList = [dto.photos];
        }
      } else if (Array.isArray(dto.photos)) {
        photosList = dto.photos;
      }
    }

    if (files && files.length > 0) {
      const uploadedUrls = files.map((file) => `/uploads/observations/${file.filename}`);
      photosList = [...photosList, ...uploadedUrls];
    }

    dto.photos = photosList;

    return await this.obsService.contractorReview(id, dto);
  }

  /**
   * Department Reassign Contractor (when rejected or re-routed)
   * POST /observations/:id/reassign
   */
  @Post(':id/reassign')
  async reassignContractor(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReassignObservationDto,
  ) {
    return await this.obsService.reassignContractor(id, dto);
  }

  /**
   * Contractor Submit Resolution
   * POST /observations/:id/resolve
   * Supports BOTH JSON body AND direct multipart/form-data photo file uploads!
   */
  @Post(':id/resolve')
  @UseInterceptors(FilesInterceptor('resolutionPhotos', 10, observationMulterConfig))
  async resolveObservation(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ResolveObservationDto,
    @UploadedFiles() files?: any[],
  ) {
    let photosList: string[] = [];

    if (dto.resolutionPhotos) {
      if (typeof dto.resolutionPhotos === 'string') {
        try {
          photosList = JSON.parse(dto.resolutionPhotos);
        } catch {
          photosList = [dto.resolutionPhotos];
        }
      } else if (Array.isArray(dto.resolutionPhotos)) {
        photosList = dto.resolutionPhotos;
      }
    }

    if (files && files.length > 0) {
      const uploadedUrls = files.map((file) => `/uploads/observations/${file.filename}`);
      photosList = [...photosList, ...uploadedUrls];
    }

    dto.resolutionPhotos = photosList;

    return await this.obsService.resolveObservation(id, dto);
  }

  /**
   * Department Close Observation
   * PUT /observations/:id/close
   * Supports BOTH JSON body AND direct multipart/form-data photo file uploads!
   */
  @Put(':id/close')
  @UseInterceptors(FilesInterceptor('closurePhotos', 10, observationMulterConfig))
  async closeObservation(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CloseObservationDto,
    @UploadedFiles() files?: any[],
  ) {
    let photosList: string[] = [];

    if (dto.closurePhotos) {
      if (typeof dto.closurePhotos === 'string') {
        try {
          photosList = JSON.parse(dto.closurePhotos);
        } catch {
          photosList = [dto.closurePhotos];
        }
      } else if (Array.isArray(dto.closurePhotos)) {
        photosList = dto.closurePhotos;
      }
    }

    if (files && files.length > 0) {
      const uploadedUrls = files.map((file) => `/uploads/observations/${file.filename}`);
      photosList = [...photosList, ...uploadedUrls];
    }

    dto.closurePhotos = photosList;

    return await this.obsService.closeObservation(id, dto);
  }

  /**
   * Escalate Safety Observation to formal Incident
   * POST /observations/:id/escalate
   */
  @Post(':id/escalate')
  async escalateToIncident(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EscalateObservationDto,
  ) {
    return await this.obsService.escalateToIncident(id, dto);
  }

  /**
   * Get aggregated Safety Observations statistics (KPIs, weekly trends, contractor compliance, categories, risk distribution, body parts)
   * GET /observations/stats
   */
  @Get('stats')
  async getDashboardStats(
    @Query('building') building?: string,
    @Query('contractor') contractor?: string,
    @Query('contractorId') contractorId?: string,
    @Query('userId') userId?: string,
    @Query('userRole') userRole?: string,
    @Query('range') range?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    const cId = contractorId ? parseInt(contractorId, 10) : undefined;
    const uId = userId ? parseInt(userId, 10) : undefined;
    return await this.obsService.getDashboardStats({ building, contractor, contractorId: cId, userId: uId, userRole, range, startDate, endDate });
  }

  /**
   * Get single observation details along with complete audit trail timeline history
   * GET /observations/:id
   */
  @Get(':id')
  async findOne(@Param('id') id: string, @Req() req: any, @Query('userId') userId?: string) {
    const reqUserId = resolveRequestUserId(req, userId);
    const details: any = await this.obsService.findOne(id, reqUserId, true);
    const readOnlyUrl = buildReadOnlyUrl('safety-observations', details?.observation?.id || id);
    if (details?.observation) details.observation.readOnlyUrl = readOnlyUrl;
    return { ...details, readOnlyUrl };
  }

  /**
   * List observations with RBAC contractor scoping & dropdown filters
   * GET /observations
   */
  @Get()
  async findAll(
    @Req() req: any,
    @Query('status') status?: string,
    @Query('type') type?: string,
    @Query('riskLevel') riskLevel?: string,
    @Query('category') category?: string,
    @Query('building') building?: string,
    @Query('contractor') contractor?: string,
    @Query('contractorId') contractorId?: string,
    @Query('userId') userId?: string,
    @Query('userRole') userRole?: string,
    @Query('search') search?: string,
    @Query('range') range?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const cId = contractorId ? parseInt(contractorId, 10) : undefined;
    const uId = resolveRequestUserId(req, userId);
    const pageNum = page ? parseInt(page, 10) : undefined;
    const limitNum = limit ? parseInt(limit, 10) : undefined;
    const res: any = await this.obsService.findAll({
      status,
      type,
      riskLevel,
      category,
      building,
      contractor,
      contractorId: cId,
      userId: uId,
      userRole,
      search,
      range,
      startDate,
      endDate,
      page: pageNum,
      limit: limitNum,
    });
    if (Array.isArray(res?.data)) {
      res.data.forEach((obs: any) => {
        if (obs?.id) obs.readOnlyUrl = buildReadOnlyUrl('safety-observations', obs.id);
      });
    }
    return res;
  }

  /**
   * Delete an observation record (Admin/SuperAdmin only)
   * DELETE /observations/:id
   */
  @Delete(':id')
  async deleteObservation(
    @Param('id', ParseIntPipe) id: number,
    @Query('userId') userId?: string,
    @Query('userRole') userRole?: string,
  ) {
    return await this.obsService.deleteObservation(id, userId ? parseInt(userId, 10) : undefined, userRole);
  }
}
