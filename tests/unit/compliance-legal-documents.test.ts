import { describe, expect, it } from 'vitest';

import {
  getLegalContactEmail,
  LEGAL_ARBITRATION_BODY,
  LEGAL_CONTACT_URL,
  LEGAL_ENTITY_NAME,
  LEGAL_GOVERNING_LAW,
  LEGAL_PATHS,
  LEGAL_TERMS_VERSION,
} from '@/lib/compliance/legal-config';
import { getLegalDocument, getRestrictedNotice } from '@/lib/compliance/legal-documents';

function flattenDoc(doc: ReturnType<typeof getLegalDocument>): string {
  return [
    doc.title,
    doc.subtitle,
    doc.noticeTitle,
    doc.noticeBody,
    doc.governingLanguageNote,
    ...doc.sections.flatMap((s) => [s.heading, ...s.paragraphs, ...(s.bullets ?? [])]),
  ].join('\n');
}

describe('compliance legal configuration and documents', () => {
  it('exposes canonical version, entity, arbitration, paths, and optional contact email', () => {
    expect(LEGAL_TERMS_VERSION).toBe('1.0');
    expect(LEGAL_ENTITY_NAME).toBe('Outrun Interface Maintainers');
    expect(LEGAL_GOVERNING_LAW).toBe('Singapore');
    expect(LEGAL_ARBITRATION_BODY).toContain('SIAC');
    expect(LEGAL_CONTACT_URL).toBe('https://github.com/OutrunBuild');
    expect(LEGAL_PATHS).toEqual({
      terms: '/terms',
      privacy: '/privacy',
      risk: '/risk',
      restricted: '/restricted',
    });
    expect(getLegalContactEmail({})).toBeNull();
    expect(getLegalContactEmail({ NEXT_PUBLIC_LEGAL_CONTACT_EMAIL: '  ' })).toBeNull();
    expect(getLegalContactEmail({ NEXT_PUBLIC_LEGAL_CONTACT_EMAIL: ' legal@outrun.build ' })).toBe(
      'legal@outrun.build',
    );
  });

  it('provides bilingual documents with matching section IDs, English governing notice, and zero OutStake mentions', () => {
    for (const kind of ['terms', 'privacy', 'risk'] as const) {
      const en = getLegalDocument('en', kind);
      const zh = getLegalDocument('zh', kind);

      expect(en.sections.map((s) => s.id)).toEqual(zh.sections.map((s) => s.id));
      expect(en.sections.length).toBeGreaterThanOrEqual(4);
      expect(zh.governingLanguageNote).toContain('英文');
      expect(en.governingLanguageNote.toLowerCase()).toContain('english');

      for (const text of [flattenDoc(en), flattenDoc(zh)]) {
        expect(text).not.toMatch(/outstake/i);
        expect(text).not.toMatch(/[;；]/);
        expect(text).not.toContain("'");
      }
    }
  });

  it('includes $100 floor (greater-of) liability cap, SIAC arbitration, class-action waiver, and severability in Terms', () => {
    const en = flattenDoc(getLegalDocument('en', 'terms'));
    const zh = flattenDoc(getLegalDocument('zh', 'terms'));

    expect(en).toMatch(/greater of.*\$100|\$100.*greater/i);
    expect(en).toContain('SIAC');
    expect(en).toMatch(/class action/i);
    expect(en).toMatch(/severability/i);
    expect(en).toContain('Privy');

    expect(zh).toContain('较高者');
    expect(zh).toContain('100 美元');
    expect(zh).toContain('SIAC');
    expect(zh).toContain('集体诉讼');
    expect(zh).toContain('可分割性');
  });

  it('accurately discloses Privy, Turnstile, Sentry, IP rate limiting, Postgres referral codes, R2 no-PII warning, and Airdrop API in Privacy Policy', () => {
    const en = flattenDoc(getLegalDocument('en', 'privacy'));
    const zh = flattenDoc(getLegalDocument('zh', 'privacy'));

    for (const keyword of ['Privy', 'Turnstile', 'Sentry', 'R2', 'Airdrop API']) {
      expect(en).toContain(keyword);
      expect(zh).toContain(keyword);
    }
    expect(en).toMatch(/rate limit/i);
    expect(en).toMatch(/referral/i);
    expect(zh).toContain('限流');
    expect(zh).toContain('推荐短码');
    expect(zh).toContain('个人');
  });

  it('leads Risk Disclosure with unaudited contracts and covers EIP-7702, Privy, 365-day lock, POL/PT/YT, Leveraged Genesis, Vault/Preorder, uAsset/PSM/USR, and LayerZero/governance', () => {
    const enDoc = getLegalDocument('en', 'risk');
    const en = flattenDoc(enDoc);
    const zh = flattenDoc(getLegalDocument('zh', 'risk'));

    expect(enDoc.sections[0]?.id).toBe('unaudited-smart-contracts');
    expect(enDoc.noticeTone).toBe('warning');
    for (const pattern of [
      /EIP-7702/i,
      /Privy/i,
      /365/,
      /POL/,
      /PT/,
      /YT/,
      /Leveraged Genesis/i,
      /Yield Vault/i,
      /Preorder/i,
      /USR/,
      /LayerZero/i,
    ]) {
      expect(en).toMatch(pattern);
    }
    expect(zh).toContain('未审计');
    expect(zh).toContain('EIP-7702');
    expect(zh).toContain('365');
    expect(zh).toContain('直接转账');
  });

  it('provides bilingual restricted jurisdiction notice copy without OutStake mentions', () => {
    const en = getRestrictedNotice('en');
    const zh = getRestrictedNotice('zh');
    expect(en.title.length).toBeGreaterThan(0);
    expect(zh.title.length).toBeGreaterThan(0);
    expect(`${en.lead} ${en.protocolNote}`).not.toMatch(/outstake/i);
    expect(`${zh.lead} ${zh.protocolNote}`).not.toMatch(/outstake/i);
    for (const notice of [en, zh]) {
      const text = [
        notice.title,
        notice.lead,
        notice.protocolNote,
        notice.legalLinksLabel,
        notice.switchLocaleLabel,
      ].join('\n');
      expect(text).not.toMatch(/[;；]/);
      expect(text).not.toContain("'");
    }
  });
});
