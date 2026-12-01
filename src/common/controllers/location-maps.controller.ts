import { Controller, Get, HttpStatus, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { findLocationMapFile } from '../../incidents/utils/location-map-storage.util';

/**
 * Serves location map images via a query-parameter endpoint so reverse proxies
 * (such as aaPanel Nginx static extension rules for .jpg/.png) forward the request to NestJS.
 */
@Controller([
  'location-maps',
  'm3north/location-maps',
  'm3south/location-maps',
  'm3infrastructure/location-maps',
  'development/m3north/location-maps',
  'development/m3south/location-maps',
  'development/m3infrastructure/location-maps',
])
export class LocationMapsController {
  @Get('preview')
  getPreview(@Query('file') file: string, @Res() res: Response) {
    if (!file || !file.trim()) {
      return res.status(HttpStatus.BAD_REQUEST).send('File parameter required');
    }
    const filePath = findLocationMapFile(file);
    if (filePath) {
      return res.sendFile(filePath);
    }
    return res.status(HttpStatus.NOT_FOUND).send('Location map not found on disk');
  }
}
