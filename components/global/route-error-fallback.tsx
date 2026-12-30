'use client';

import { useEffect } from 'react';

import type { Locale } from '@/lib/data/site-data';

import { getCopy } from '@/components/global/copy';
import { RouteFallback } from '@/components/global/route-fallback';
import { localeFromPathname } from '@/components/global/routes';
import { Button } from '@/components/ui/button';
import { captureClientException } from '@/lib/monitoring/client-monitoring';

// Shared route-error fallback body for app/error.tsx and app/global-error.tsx: reports the
// boundary error once (errors caught by a boundary never reach window.onerror) and renders the
// danger RouteFallback card + Retry CTA. Callers own their Next.js boundary export and, for
// global-error, the self-contained html/body document shell.
export function RouteErrorFallback({
  error,
  retry,
  locale,
}: {
  error: Error & { digest?: string };
  retry: () => void;
  locale?: Locale;
}) {
  useEffect(() => {
    // Errors caught by a boundary never reach window.onerror, so the SDK needs them explicitly.
    // Guarded: this boundary is also what renders when the crash came from the monitoring layer
    // itself; captureClientException swallows reporting failures so the fallback always renders.
    void captureClientException(error);
  }, [error]);

  const resolvedLocale =
    locale ?? localeFromPathname(typeof window === 'undefined' ? '/' : window.location.pathname);
  const copy = getCopy(resolvedLocale).common.routeFallback;

  return (
    <RouteFallback
      tone="danger"
      title={copy.errorTitle}
      body={copy.errorBody}
      digestLabel={copy.digestLabel}
      digest={error.digest}
    >
      <Button className="ax-ghost-cta" size="lg" onClick={() => retry()}>
        {copy.retry}
      </Button>
    </RouteFallback>
  );
}
