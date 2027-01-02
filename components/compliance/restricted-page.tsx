import { BrandWordmark } from '@/components/global/brand-wordmark';
import { getCopy } from '@/components/global/copy';
import { localePath } from '@/components/global/routes';
import { LEGAL_PATHS } from '@/lib/compliance/legal-config';
import { getRestrictedNotice } from '@/lib/compliance/legal-documents';
import type { Locale } from '@/lib/data/site-data';

export function RestrictedPage({ locale }: { locale: Locale }) {
  const copy = getCopy(locale);
  const notice = getRestrictedNotice(locale);
  const otherHref = localePath(locale === 'zh' ? 'en' : 'zh', LEGAL_PATHS.restricted);

  return (
    <div
      className="outrun-site restricted-shell ax-hud"
      data-glow="on"
      lang={locale === 'zh' ? 'zh-CN' : 'en'}
    >
      <header className="restricted-header">
        <BrandWordmark
          className="restricted-header__wordmark"
          sizes="140px"
          alt={copy.common.brandOutrun}
          loading="eager"
          fetchPriority="high"
        />
        <a className="restricted-lang" href={otherHref}>
          {notice.switchLocaleLabel}
        </a>
      </header>

      <main className="restricted-main" id="main-content">
        <section className="restricted-card" aria-labelledby="restricted-title">
          <h1 id="restricted-title" className="restricted-card__title">
            {notice.title}
          </h1>
          <p className="restricted-card__lead">{notice.lead}</p>
          <p className="restricted-card__note">{notice.protocolNote}</p>

          <nav className="restricted-links" aria-label={copy.common.legalNavLabel}>
            <span className="restricted-links__label">{notice.legalLinksLabel}</span>
            <div className="restricted-links__row">
              <a className="restricted-links__item" href={localePath(locale, LEGAL_PATHS.terms)}>
                {copy.common.terms}
              </a>
              <a className="restricted-links__item" href={localePath(locale, LEGAL_PATHS.privacy)}>
                {copy.common.privacy}
              </a>
              <a className="restricted-links__item" href={localePath(locale, LEGAL_PATHS.risk)}>
                {copy.common.risk}
              </a>
            </div>
          </nav>
        </section>
      </main>
    </div>
  );
}
