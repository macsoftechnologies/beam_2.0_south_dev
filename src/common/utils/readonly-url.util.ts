export type ReadOnlyModule =
  | 'incident-management'
  | 'safety-observations'
  | 'safety-inspection'
  | 'spot-checks';

export function resolveBackendSite(): string {
  const frontendUrl = String(process.env.FRONTEND_URL || '').toLowerCase();
  if (frontendUrl.includes('m3north')) return 'm3north';
  if (frontendUrl.includes('m3infrastructure')) return 'm3infrastructure';
  if (frontendUrl.includes('m3south')) return 'm3south';

  const port = Number(process.env.PORT || 0);
  if (port === 3200) return 'm3north';
  if (port === 5000) return 'm3infrastructure';

  const cwd = process.cwd().toLowerCase();
  if (cwd.includes('north')) return 'm3north';
  if (cwd.includes('new_backend') || cwd.includes('infra')) return 'm3infrastructure';
  return 'm3south';
}

export function resolveFrontendBaseUrl(frontendBaseUrl?: string): string {
  if (frontendBaseUrl && typeof frontendBaseUrl === 'string') {
    const trimmed = frontendBaseUrl.trim().replace(/\/+$/, '');
    try {
      const parsed = new URL(trimmed);
      const host = parsed.hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host === 'beam.safesiteworks.com' ||
        host.endsWith('.safesiteworks.com')
      ) {
        return trimmed;
      }
    } catch {
      // ignore invalid override
    }
  }

  const envFrontendUrl = String(process.env.FRONTEND_URL || '').trim().replace(/\/+$/, '');
  if (envFrontendUrl) {
    return envFrontendUrl;
  }

  const site = resolveBackendSite();
  return `https://beam.safesiteworks.com/${site}`;
}

export function buildReadOnlyUrl(module: ReadOnlyModule, id: string | number): string {
  const base = resolveFrontendBaseUrl();
  return `${base}/readonly/${module}/${encodeURIComponent(String(id))}`;
}
