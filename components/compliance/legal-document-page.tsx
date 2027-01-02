import Link from 'next/link';

import { OutrunShell } from '@/components/global/app-shell';
import { getCopy } from '@/components/global/copy';
import { localePath } from '@/components/global/routes';
import {
  getLegalContactEmail,
  LEGAL_CONTACT_URL,
  LEGAL_ENTITY_NAME,
  LEGAL_PATHS,
  LEGAL_TERMS_VERSION,
  type LegalDocKind,
} from '@/lib/compliance/legal-config';
import { getLegalDocument } from '@/lib/compliance/legal-documents';
import { getDisplayAccount, type Locale } from '@/lib/data/site-data';

const DOC_SWITCH_ITEMS: readonly { kind: LegalDocKind; labelKey: 'terms' | 'privacy' | 'risk' }[] = [
  { kind: 'terms', labelKey: 'terms' },
  { kind: 'privacy', labelKey: 'privacy' },
  { kind: 'risk', labelKey: 'risk' },
];

export async function LegalDocumentPage({
  locale,
  kind,
}: {
  locale: Locale;
  kind: LegalDocKind;
}) {
  const displayAccount = await getDisplayAccount();
  const copy = getCopy(locale);
  const doc = getLegalDocument(locale, kind);
  const contactEmail = getLegalContactEmail();

  return (
    <OutrunShell locale={locale} accountAddress={displayAccount.address}>
      <div className="legal-page">
        <nav className="legal-tabs" aria-label={copy.compliance.docNavLabel}>
          {DOC_SWITCH_ITEMS.map((item) => {
            const active = item.kind === kind;
            return (
              <Link
                key={item.kind}
                href={localePath(locale, LEGAL_PATHS[item.kind])}
                className="legal-tabs__link"
                data-active={active ? 'true' : undefined}
                aria-current={active ? 'page' : undefined}
              >
                {copy.common[item.labelKey]}
              </Link>
            );
          })}
        </nav>

        <header className="legal-header">
          <h1 id="legal-doc-title">{doc.title}</h1>
          <p className="legal-header__sub">{doc.subtitle}</p>
          <div className="legal-meta">
            <span className="legal-meta__chip">
              {copy.compliance.versionBadge}{' '}
              <strong data-numeric="">v{LEGAL_TERMS_VERSION}</strong>
            </span>
            <span className="legal-meta__chip">{copy.compliance.governingBadge}</span>
          </div>
        </header>

        <section
          className="legal-notice"
          data-tone={doc.noticeTone}
          aria-labelledby="legal-notice-title"
        >
          <h2 id="legal-notice-title" className="legal-notice__title">
            {doc.noticeTitle}
          </h2>
          <p className="legal-notice__body">{doc.noticeBody}</p>
          <p className="legal-notice__lang">{doc.governingLanguageNote}</p>
        </section>

        <div className="legal-layout">
          <aside className="legal-toc">
            <nav aria-labelledby="legal-toc-title">
              <h2 id="legal-toc-title" className="legal-toc__title">
                {copy.compliance.tocLabel}
              </h2>
              <ol className="legal-toc__list">
                {doc.sections.map((section) => (
                  <li key={section.id}>
                    <a className="legal-toc__link" href={`#${section.id}`}>
                      {section.heading}
                    </a>
                  </li>
                ))}
              </ol>
            </nav>
          </aside>

          <article className="legal-article" aria-labelledby="legal-doc-title">
            {doc.sections.map((section) => (
              <section key={section.id} id={section.id} className="legal-section">
                <h2 className="legal-section__heading">{section.heading}</h2>
                {section.paragraphs.map((paragraph, index) => (
                  <p key={`${section.id}-p-${index}`} className="legal-section__p">
                    {paragraph}
                  </p>
                ))}
                {section.bullets && section.bullets.length > 0 ? (
                  <ul className="legal-section__list">
                    {section.bullets.map((bullet, index) => (
                      <li key={`${section.id}-b-${index}`}>{bullet}</li>
                    ))}
                  </ul>
                ) : null}
              </section>
            ))}
          </article>
        </div>

        <footer className="legal-contact">
          <span className="legal-contact__label">{copy.compliance.contactLabel}</span>
          <div className="legal-contact__items">
            <span className="legal-contact__entity">{LEGAL_ENTITY_NAME}</span>
            <a
              className="legal-contact__link"
              href={LEGAL_CONTACT_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              {copy.compliance.contactGithub}
            </a>
            {contactEmail ? (
              <a className="legal-contact__link" href={`mailto:${contactEmail}`}>
                {contactEmail}
              </a>
            ) : null}
          </div>
        </footer>
      </div>
    </OutrunShell>
  );
}
