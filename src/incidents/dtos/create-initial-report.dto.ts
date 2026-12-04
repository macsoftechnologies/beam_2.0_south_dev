import { IsString, IsNotEmpty, IsOptional, IsBoolean, IsArray, IsNumber, Min, Max } from 'class-validator';
import { Type, Transform } from 'class-transformer';

export class BodyPartSelectionDto {
  @IsString()
  @IsNotEmpty()
  part: string;

  @IsString()
  @IsOptional()
  side?: 'L' | 'R';
}

export class BodyPartsInjuredDto {
  @IsArray()
  selections: BodyPartSelectionDto[];

  @IsString()
  @IsOptional()
  notes?: string;
}

const parseOptionalSeverity = ({ value }: { value: any }) => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim().toUpperCase();
    if (trimmed === '' || trimmed === 'N/A' || trimmed === 'NA' || trimmed === 'NULL' || trimmed === 'UNDEFINED') {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isNaN(parsed) ? value : parsed;
  }
  return typeof value === 'number' && Number.isNaN(value) ? null : value;
};

export class CreateInitialReportDto {
  @IsString()
  @IsOptional()
  title?: string;

  @IsString()
  @IsOptional()
  safetyCategory?: string;

  @IsString()
  @IsOptional()
  subcategory?: string;

  @IsString()
  @IsOptional()
  subContractor?: string;
  @Transform(parseOptionalSeverity)
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(5)
  actualSeverity?: number | null;

  @Transform(parseOptionalSeverity)
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(5)
  potentialSeverity?: number | null;

  @IsBoolean()
  @IsOptional()
  @Transform(({ value }) => {
    if (value === 'true' || value === '1' || value === true || value === 1) return true;
    if (value === 'false' || value === '0' || value === false || value === 0) return false;
    return value;
  })
  isHipo?: boolean;

  @IsArray()
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        return [value];
      }
    }
    return value;
  })
  photos?: string[];

  @IsArray()
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        return [value];
      }
    }
    return value;
  })
  existingPhotos?: string[];

  @IsBoolean()
  @IsOptional()
  @Transform(({ value }) => {
    if (value === 'true' || value === '1' || value === true || value === 1) return true;
    if (value === 'false' || value === '0' || value === false || value === 0) return false;
    return value;
  })
  hasInjuryIllness?: boolean;

  @IsString()
  @IsOptional()
  natureOfInjury?: string;

  @IsString()
  @IsOptional()
  treatmentPrescribed?: string;

  @IsString()
  @IsOptional()
  anticipatedAbsence?: string;

  @IsArray()
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        return [value];
      }
    }
    return value;
  })
  treatmentProvided?: string[];

  @IsArray()
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        return [value];
      }
    }
    return value;
  })
  categories?: string[];

  @IsArray()
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        return [value];
      }
    }
    return value;
  })
  accidentCategories?: string[];

  @IsArray()
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        return [value];
      }
    }
    return value;
  })
  injuryTypes?: string[];

  @IsString()
  @IsOptional()
  injuryOtherText?: string;

  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    }
    return value;
  })
  bodyPartsInjured?: BodyPartsInjuredDto;

  @IsString()
  @IsOptional()
  injuredPersonName?: string;

  @IsString()
  @IsOptional()
  injuredPersonCompany?: string;

  @IsString()
  @IsOptional()
  injuredPersonSupervisor?: string;

  @IsString()
  @IsOptional()
  injuredPersonJobTitle?: string;

  @IsString()
  @IsOptional()
  lengthOfService?: string;

  @IsString()
  @IsOptional()
  experienceInRole?: string;

  @IsString()
  @IsOptional()
  workerActivity?: string;

  @IsString()
  @IsOptional()
  medicalTreatmentClass?: string;

  @IsString()
  @IsOptional()
  easyCode?: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  @IsOptional()
  initialRootCause?: string;

  @IsString()
  @IsOptional()
  environmentalConditions?: string;

  @IsString()
  @IsOptional()
  equipmentInvolved?: string;

  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    }
    return value;
  })
  environmentalDetails?: any;

  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    }
    return value;
  })
  propertyDamageDetails?: any;

  @IsArray()
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        return [value];
      }
    }
    return value;
  })
  immediateActions?: any[];

  @IsString()
  @IsOptional()
  submittedBy?: string;

  @IsString()
  @IsOptional()
  submittedByEmail?: string;

  @IsString()
  @IsOptional()
  submittedByPhone?: string;

  @IsOptional()
  submittedById?: number;

  @IsString()
  @IsOptional()
  lateSubmissionReason?: string;

  @IsString()
  @IsOptional()
  signature?: string;

  @IsString()
  @IsOptional()
  editedBy?: string;

  @IsString()
  @IsOptional()
  editorRole?: string;

  @IsString()
  @IsOptional()
  editReason?: string;

  @IsString()
  @IsOptional()
  editorSignature?: string;

  @IsString()
  @IsOptional()
  changes?: string;

  @IsBoolean()
  @IsOptional()
  @Transform(({ value }) => {
    if (value === 'true' || value === '1' || value === true || value === 1) return true;
    if (value === 'false' || value === '0' || value === false || value === 0) return false;
    return value;
  })
  noFurtherInvestigation?: boolean;
}
