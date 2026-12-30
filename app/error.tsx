'use client';

import { RouteErrorFallback } from '@/components/global/route-error-fallback';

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
  return <RouteErrorFallback error={error} retry={retry} />;
}
