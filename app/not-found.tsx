import { getCopy } from '@/components/global/copy';
import { NavCta } from '@/components/global/nav-cta';
import { RouteFallback } from '@/components/global/route-fallback';
import { localePath } from '@/components/global/routes';
import { getDisplayLocale } from '@/lib/locale';

// Root-level boundary: proxy.ts rewrites every external URL to /en/**, so the [locale]
// tree catches all traffic and unmatched paths bubble up to this single not-found file.
export default async function NotFound() {
  const locale = await getDisplayLocale();
  const copy = getCopy(locale).common.routeFallback;

  return (
    <RouteFallback tone="neutral" title={copy.notFoundTitle} body={copy.notFoundBody}>
      <NavCta
        locale={locale}
        className="ax-ghost-cta"
        size="lg"
        href={localePath(locale, '/')}
        label={copy.backHome}
      />
    </RouteFallback>
  );
}
