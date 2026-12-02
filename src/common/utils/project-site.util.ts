export interface ProjectSiteConfigReader {
  get<T = string>(propertyPath: string): T | undefined;
}

const DEFAULT_PROJECT_SITE_NAME = 'M3 South (Development)';

export function inferProjectSiteNameFromUrl(rawUrl?: string | null): string | null {
  const url = String(rawUrl || '').trim().toLowerCase();
  if (!url) return null;
  if (url.includes('development/m3south')) return 'M3 South (Development)';
  if (url.includes('m3south')) return 'M3 South';
  if (url.includes('m3north')) return 'M3 North';
  if (url.includes('m3infrastructure')) return 'M3 Infrastructure';
  return null;
}

export function resolveProjectSiteName(
  configService?: ProjectSiteConfigReader | null,
  fallbackSiteName: string = DEFAULT_PROJECT_SITE_NAME,
): string {
  const readEnv = (key: string): string => {
    try {
      const val = configService?.get<string>(key);
      if (typeof val === 'string' && val.trim()) return val.trim();
    } catch {
      // Ignore config lookup errors in minimal unit test mocks
    }
    const envVal = process.env[key];
    return typeof envVal === 'string' && envVal.trim() ? envVal.trim() : '';
  };

  const explicitName =
    readEnv('PROJECT_SITE_NAME') ||
    readEnv('PROJECT_NAME') ||
    readEnv('SITE_NAME');
  if (explicitName) {
    return explicitName;
  }

  const candidateUrl =
    readEnv('FRONTEND_URL') ||
    readEnv('APP_URL') ||
    readEnv('CLIENT_URL');
  const inferred = inferProjectSiteNameFromUrl(candidateUrl);
  if (inferred) {
    return inferred;
  }

  return fallbackSiteName;
}

export function escapeHtmlText(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function textIncludesProjectSite(content: string | undefined | null, siteName: string): boolean {
  if (!content || !siteName) return false;
  return content.toLowerCase().includes(siteName.trim().toLowerCase());
}

export function formatEmailSubjectWithSite(subject: string, siteName: string): string {
  const cleanSubject = String(subject || '').trim();
  const cleanSite = String(siteName || '').trim();
  if (!cleanSite) return cleanSubject;
  if (textIncludesProjectSite(cleanSubject, cleanSite)) return cleanSubject;
  return cleanSubject ? `[${cleanSite}] ${cleanSubject}` : `[${cleanSite}] BEAM Notification`;
}

export function formatEmailTextWithSite(text: string, siteName: string): string {
  const cleanText = String(text || '');
  const cleanSite = String(siteName || '').trim();
  if (!cleanSite) return cleanText;
  if (textIncludesProjectSite(cleanText, cleanSite)) return cleanText;
  return cleanText ? `Project Site: ${cleanSite}\n\n${cleanText}` : `Project Site: ${cleanSite}`;
}

export function formatEmailHtmlWithSite(html: string | undefined, text: string, siteName: string): string {
  const cleanSite = String(siteName || '').trim();
  if (!cleanSite) {
    return html || `<div style="font-family: Arial, sans-serif; line-height: 1.6; color: #1e293b;"><p>${escapeHtmlText(text || '')}</p></div>`;
  }

  const safeSite = escapeHtmlText(cleanSite);
  const siteBanner = `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 620px; margin: 0 auto 10px auto; padding: 8px 14px; background-color: #eff6ff; border: 1px solid #bfdbfe; border-radius: 6px; color: #1e3a8a; font-size: 13px; font-weight: 600;">Project Site: <strong>${safeSite}</strong></div>`;

  if (!html || !html.trim()) {
    return `<div style="font-family: Arial, sans-serif; line-height: 1.6; color: #1e293b;">${siteBanner}<p>${escapeHtmlText(text || '')}</p></div>`;
  }

  if (textIncludesProjectSite(html, cleanSite)) {
    return html;
  }

  if (/<body\b[^>]*>/i.test(html)) {
    return html.replace(/<body\b([^>]*)>/i, `<body$1>${siteBanner}`);
  }

  return `${siteBanner}${html}`;
}

export function formatSmsWithSite(messageBody: string, siteName: string): string {
  const cleanBody = String(messageBody || '').trim();
  const cleanSite = String(siteName || '').trim();
  if (!cleanSite) return cleanBody;
  if (textIncludesProjectSite(cleanBody, cleanSite)) return cleanBody;
  return cleanBody ? `[${cleanSite}] ${cleanBody}` : `[${cleanSite}]`;
}
