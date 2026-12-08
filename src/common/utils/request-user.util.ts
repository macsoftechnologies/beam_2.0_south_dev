import { ForbiddenException } from '@nestjs/common';
import type { SelectQueryBuilder } from 'typeorm';

/**
 * Extracts the active acting user ID from NestJS request context (`req.user`, `x-user-id` header,
 * Bearer JWT payload `sub`/`userId`/`id`, or explicit fallback userId query/body param).
 */
export function resolveRequestUserId(req?: any, explicitUserId?: number | string | null): number | undefined {
  const parseValidId = (raw: any): number | undefined => {
    if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
    const num = Number(raw);
    return Number.isFinite(num) && num >= 0 ? num : undefined;
  };

  const explicit = parseValidId(explicitUserId);
  if (explicit !== undefined) return explicit;

  const reqUser = parseValidId(req?.user?.userId ?? req?.user?.id ?? req?.user?.sub);
  if (reqUser !== undefined) return reqUser;

  const headerUser = parseValidId(req?.headers?.['x-user-id']);
  if (headerUser !== undefined) return headerUser;

  const authHeader = req?.headers?.authorization || req?.headers?.Authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    try {
      const token = authHeader.slice(7).trim();
      const parts = token.split('.');
      if (parts.length >= 2) {
        const payloadB64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        const payload = JSON.parse(Buffer.from(payloadB64, 'base64').toString('utf8'));
        const jwtUser = parseValidId(payload?.sub ?? payload?.userId ?? payload?.id);
        if (jwtUser !== undefined) return jwtUser;
      }
    } catch {
      // Ignore malformed bearer token and fall through
    }
  }

  return undefined;
}

/**
 * Restricts TypeORM list/count queries so DRAFT records are only visible to their creator.
 */
export function applyDraftVisibilityScope<T extends object>(
  qb: SelectQueryBuilder<T>,
  alias: string,
  statusField: string,
  ownerField: string,
  currentUserId?: number,
): void {
  if (currentUserId !== undefined && currentUserId !== null && Number.isFinite(Number(currentUserId)) && Number(currentUserId) >= 0) {
    qb.andWhere(`(${alias}.${statusField} != :draftStatus OR ${alias}.${ownerField} = :draftOwnerId)`, {
      draftStatus: 'DRAFT',
      draftOwnerId: Number(currentUserId),
    });
  } else {
    qb.andWhere(`${alias}.${statusField} != :draftStatus`, { draftStatus: 'DRAFT' });
  }
}

/**
 * Enforces owner-only access on single DRAFT records (throws 403 Forbidden for other users).
 */
export function assertDraftOwnershipAccess(
  statusValue: string | undefined | null,
  ownerUserId: number | undefined | null,
  requestUserId: number | undefined | null,
  actionLabel: string = 'view',
): void {
  if (String(statusValue || '').toUpperCase() !== 'DRAFT') {
    return;
  }
  const hasOwner = ownerUserId !== undefined && ownerUserId !== null && !isNaN(Number(ownerUserId));
  const hasRequestUser = requestUserId !== undefined && requestUserId !== null && !isNaN(Number(requestUserId));
  if (!hasOwner || !hasRequestUser || Number(ownerUserId) !== Number(requestUserId)) {
    throw new ForbiddenException(`Draft records are private to the submitting user and cannot be ${actionLabel}ed by other users.`);
  }
}
