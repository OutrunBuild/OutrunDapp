export const LEGAL_TERMS_VERSION = '1.0';
export const LEGAL_ENTITY_NAME = 'Outrun Interface Maintainers';
export const LEGAL_GOVERNING_LAW = 'Singapore';
export const LEGAL_ARBITRATION_BODY = 'Singapore International Arbitration Centre (SIAC)';
export const LEGAL_CONTACT_URL = 'https://github.com/OutrunBuild';

export const LEGAL_PATHS = {
  terms: '/terms',
  privacy: '/privacy',
  risk: '/risk',
  restricted: '/restricted',
} as const;

export type LegalDocKind = 'terms' | 'privacy' | 'risk';

export function getLegalContactEmail(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const raw = env.NEXT_PUBLIC_LEGAL_CONTACT_EMAIL?.trim() ?? '';
  return raw.length > 0 ? raw : null;
}
