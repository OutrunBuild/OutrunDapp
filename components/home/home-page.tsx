import Link from 'next/link'
import { Fragment } from 'react'
import { ArrowRight, ExternalLink } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { LEGAL_PATHS } from '@/lib/compliance/legal-config'
import { GitHubIcon } from '../global/brand-icons'
import { getDisplayAccount, getHomeMetrics, type Locale } from '@/lib/data/site-data'

import { OutrunShell } from '../global/app-shell'
import { BrandWordmark } from '../global/brand-wordmark'
import { getCopy } from '../global/copy'
import { MechanismPrimer } from './mechanism-primer'
import { localePath } from '../global/routes'
import { NavCta } from '../global/nav-cta'
import { VerseLifecycle } from './verse-lifecycle'
import { formatCount, formatMarketCap } from '../global/signal-ui'

const OUTRUN_BOOK_URL = 'https://github.com/OutrunBuild/OutrunBook'
const OUTRUN_GITHUB_URL = 'https://github.com/OutrunBuild'

function SiteFooter({ locale }: { locale: Locale }) {
  const copy = getCopy(locale)

  return (
    <footer className="site-footer">
      <div className="site-footer__main">
        <div className="site-footer__identity">
          <Link className="site-footer__brand" href={localePath(locale, '')} aria-label={copy.common.home}>
            <BrandWordmark
              className="site-footer__wordmark"
              sizes="160px"
              alt={copy.common.brandOutrun}
              loading="lazy"
            />
          </Link>
          <p className="site-footer__statement">{copy.home.footerStatement}</p>
        </div>

        <nav className="site-footer__group" aria-labelledby="footer-protocol-title">
          <h2 id="footer-protocol-title">{copy.home.footerProtocolLabel}</h2>
          <Link href={localePath(locale, '/memeverse/explore')}>{copy.common.discover}</Link>
          <a href="#engines">{copy.common.mechanisms}</a>
          <a href="#lifecycle">{copy.common.lifecycle}</a>
        </nav>

        <nav className="site-footer__group" aria-labelledby="footer-resources-title">
          <h2 id="footer-resources-title">{copy.home.footerResourcesLabel}</h2>
          <a href={OUTRUN_BOOK_URL} target="_blank" rel="noreferrer">
            {copy.common.docs}
            <ExternalLink aria-hidden="true" />
          </a>
          <a href={OUTRUN_GITHUB_URL} target="_blank" rel="noreferrer">
            {copy.home.linkGithub}
            <ExternalLink aria-hidden="true" />
          </a>
        </nav>

        <nav className="site-footer__group" aria-labelledby="footer-legal-title">
          <h2 id="footer-legal-title">{copy.home.footerLegalLabel}</h2>
          <Link href={localePath(locale, LEGAL_PATHS.terms)}>{copy.common.terms}</Link>
          <Link href={localePath(locale, LEGAL_PATHS.privacy)}>{copy.common.privacy}</Link>
          <Link href={localePath(locale, LEGAL_PATHS.risk)}>{copy.common.risk}</Link>
        </nav>
      </div>

      <div className="site-footer__bottom">
        <span>{copy.home.footerCopyright} {copy.home.footerTagline}</span>
        {/* X/Discord/Telegram official accounts are unpinned (Q): the slot stays off until the
            accounts are decided rather than sending visitors to platform root domains */}
        <nav className="site-footer__social" aria-label={copy.home.footerSocialLabel}>
          <a href={OUTRUN_GITHUB_URL} target="_blank" rel="noreferrer" aria-label={copy.home.linkGithub}>
            <GitHubIcon />
          </a>
        </nav>
      </div>
    </footer>
  )
}

export async function HomePage({ locale }: { locale: Locale }) {
  const [homeMetrics, displayAccount] = await Promise.all([getHomeMetrics(), getDisplayAccount()])
  const copy = getCopy(locale)
  const kpi = copy.home.kpiBand

  return (
    <OutrunShell
      locale={locale}
      current="home"
      accountAddress={displayAccount.address}
    >
      <section className="home-hero" aria-labelledby="home-title">
        <div className="home-hero__copy">
          <h1 id="home-title">
            <span className="home-hero__title-lead">{copy.home.titleLead}</span>
            <span className="home-hero__title-accent">
              {copy.home.titleAccent.split('\n').map((line, index, lines) => {
                const isLast = index === lines.length - 1;
                const fullStop = isLast && line.endsWith('。') ? '。' : '';
                const body = fullStop ? line.slice(0, -1) : line;
                return (
                  <Fragment key={line}>
                    {body}
                    {fullStop && <span className="home-hero__title-period">{fullStop}</span>}
                    {isLast ? null : <br className="home-hero__title-br" />}
                  </Fragment>
                );
              })}
            </span>
          </h1>
          <p className="home-hero__sub">{copy.home.sub}</p>
          <div className="home-hero__actions">
            <NavCta
              locale={locale}
              className="ax-ghost-cta"
              size="lg"
              href={localePath(locale, '/memeverse/explore')}
              label={copy.home.primaryCta}
              trailingIcon={<ArrowRight data-icon="inline-end" aria-hidden="true" />}
            />
          </div>
        </div>
        <section className="home-proof-band" aria-label={kpi.label}>
          <div className="home-proof-band__item">
            <span>{kpi.tvl}</span>
            <strong data-numeric={homeMetrics.tvlUsd != null ? 'true' : undefined}>
              {homeMetrics.tvlUsd != null
                ? `$${formatMarketCap(homeMetrics.tvlUsd)}`
                : copy.discovery.unavailable}
            </strong>
          </div>
          <div className="home-proof-band__item">
            <span>{kpi.memecoins}</span>
            <strong data-numeric={homeMetrics.deployedVerseCount != null ? 'true' : undefined}>
              {homeMetrics.deployedVerseCount ?? copy.discovery.unavailable}
            </strong>
          </div>
          <div className="home-proof-band__item">
            <span>{kpi.users}</span>
            <strong data-numeric={homeMetrics.participantCount != null ? 'true' : undefined}>
              {homeMetrics.participantCount != null
                ? formatCount(homeMetrics.participantCount)
                : copy.discovery.unavailable}
            </strong>
          </div>
        </section>
      </section>

      <section className="home-section" id="engines" aria-labelledby="engines-title">
        <header className="home-section__heading">
          <h2 id="engines-title">{copy.home.enginesTitle}</h2>
          <p>{copy.home.enginesSub}</p>
        </header>
        <div className="home-engine-strip">
          {copy.home.engines.map((engine) => (
            <article className="home-engine" key={engine.title}>
              <h3>{engine.title}</h3>
              <p>{engine.description}</p>
              <span>{engine.note}</span>
            </article>
          ))}
        </div>
      </section>

      <MechanismPrimer content={copy.home.mechanism} />

      <VerseLifecycle
        content={copy.home.lifecycle}
        glosses={[copy.home.mechanism.pol, ...copy.home.mechanism.rights]}
      />

      <section className="home-final-cta" aria-labelledby="final-cta-title">
        <div>
          <h2 id="final-cta-title">{copy.home.finalTitle}</h2>
          <p>{copy.home.finalBody}</p>
        </div>
        <div className="home-final-cta__actions">
          <NavCta
            locale={locale}
            className="ax-ghost-cta"
            size="lg"
            href={localePath(locale, '/memeverse/explore')}
            label={copy.home.primaryCta}
            trailingIcon={<ArrowRight data-icon="inline-end" aria-hidden="true" />}
          />
          <Button
            variant="outline"
            size="lg"
            nativeButton={false}
            render={<a href={OUTRUN_BOOK_URL} target="_blank" rel="noreferrer" />}
          >
            {copy.home.docsCta}
            <ExternalLink data-icon="inline-end" aria-hidden="true" />
          </Button>
        </div>
      </section>

      <SiteFooter locale={locale} />
    </OutrunShell>
  )
}
