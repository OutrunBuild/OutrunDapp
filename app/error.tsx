'use client';

import { useEffect } from 'react';

import { getCopy } from '@/components/global/copy';
import { RouteFallback } from '@/components/global/route-fallback';
import { localeFromPathname } from '@/components/global/routes';
import { Button } from '@/components/ui/button';
import { captureClientException } from '@/lib/monitoring/client-monitoring';

// Route-segment error boundary (client-only surface; Next 16 recovery prop is `retry` —
// re-fetch and re-render the boundary's children). Rendering language comes from the
// visible URL prefix: the x-locale request header is not readable on the client.
export default function RouteError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useEffect(() => {
    // Errors caught by a boundary never reach window.onerror, so the SDK needs them explicitly.
    // Guarded: this boundary is also what renders when the crash came from the monitoring layer
    // itself, and a second throw here would replace the fallback with a blank document.
    try {
      void captureClientException(error);
    } catch {
      // Reporting must never be the reason the recovery surface fails.
    }
  }, [error]);

  const copy = getCopy(
    localeFromPathname(typeof window === 'undefined' ? '/' : window.location.pathname),
  ).common.routeFallback;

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
