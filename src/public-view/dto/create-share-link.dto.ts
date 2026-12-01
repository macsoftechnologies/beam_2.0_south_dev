import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export const SHAREABLE_MODULES = [
  'incident-management',
  'safety-observations',
  'safety-inspection',
  'spot-checks',
] as const;

export type ShareableModule = (typeof SHAREABLE_MODULES)[number];

export class CreateShareLinkDto {
  @IsString()
  @IsIn(SHAREABLE_MODULES)
  module: ShareableModule;

  @IsNotEmpty()
  recordId: string | number;

  @IsOptional()
  @IsString()
  frontendBaseUrl?: string;
}
