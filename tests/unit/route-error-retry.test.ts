// Error boundary retry behavior: the fallback CTA must invoke
// the Next 16 `retry` prop — the only recovery path when a route segment or the root
// document crashes. jsdom environment: the click needs a real DOM (the locale arms run
// in route-error-locale.test.ts under node).
// Also pins the state.data.error announcement contract: the error card is an assertive live region
// (role="alert"), the 404 card is not.
// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as Sentry from '@sentry/nextjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import RouteError from '../../app/error';
import GlobalError from '../../app/global-error';
import { getCopy } from '../../components/global/copy';
import { RouteFallback } from '../../components/global/route-fallback';
import { resetClientMonitoringForTests } from '../../lib/monitoring/client-monitoring';

vi.mock('@/components/design-system/fonts', () => ({ productFontClassName: 'font-harness' }));
// The boundaries report through the delayed monitoring bootstrap; the mock pins the dynamic SDK
// import and keeps injected errors away from the real SDK.
vi.mock('@sentry/nextjs', () => ({
  init: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));

const DSN = 'https://key@o1.ingest.sentry.io/1';

beforeEach(() => {
  resetClientMonitoringForTests();
  vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
});

afterEach(() => {
  cleanup();
  resetClientMonitoringForTests();
  vi.unstubAllEnvs();
  vi.mocked(Sentry.init).mockReset();
  vi.mocked(Sentry.captureException).mockReset();
});

describe('req.page.error-recovery', () => {
  it('RouteError CTA invokes the retry prop and reports the error', async () => {
    const reportSpy = vi.mocked(Sentry.captureException);
    const retry = vi.fn();
    const error = new Error('render boom') as Error & { digest?: string };
    error.digest = 'dg-1';
    render(createElement(RouteError, { error, retry }));
    fireEvent.click(screen.getByRole('button', { name: getCopy('en').common.routeFallback.retry }));
    expect(retry).toHaveBeenCalledTimes(1);
    // Reporting is the effect's job: it fires on mount, independent of the retry click.
    await waitFor(() => expect(reportSpy).toHaveBeenCalledTimes(1));
    expect(reportSpy).toHaveBeenCalledWith(error);
    expect(vi.mocked(Sentry.init)).toHaveBeenCalledTimes(1);
  });

  it('still renders the fallback when the reporting call itself throws', async () => {
    // The boundary is also what renders when the monitoring layer is what crashed; a second throw
    // there would replace the recovery surface with a blank document.
    const reportSpy = vi.mocked(Sentry.captureException);
    reportSpy.mockImplementationOnce(() => {
      throw new Error('monitoring is down');
    });
    const retry = vi.fn();
    render(createElement(RouteError, { error: new Error('boom'), retry }));
    expect(screen.getByRole('alert').textContent).toContain(
      getCopy('en').common.routeFallback.errorTitle,
    );
    await waitFor(() => expect(reportSpy).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: getCopy('en').common.routeFallback.retry }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('GlobalError renders the document shell with the retry CTA', () => {
    // jsdom has no legal container for an interactive <html> document root, so the shell
    // is asserted on static markup; the retry onClick wiring is the shared RouteFallback
    // + Button pattern exercised interactively above.
    const markup = renderToStaticMarkup(
      createElement(GlobalError, { error: new Error('render boom'), retry: () => undefined }),
    );
    expect(markup).toContain('<html lang="en">');
    expect(markup).toContain('<body');
    expect(markup).toContain(getCopy('en').common.routeFallback.retry);
  });

  it('RouteError announces the fallback as an alert so screen readers hear the failure', () => {
    // The boundary swaps the crashed subtree for a dynamically inserted card; without a live
    // region that insertion is silent (state-catalog state.data.error requires assertive).
    render(createElement(RouteError, { error: new Error('render boom'), retry: () => undefined }));
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(getCopy('en').common.routeFallback.errorTitle);
  });

  it('neutral fallback (not-found) is not an alert', () => {
    // 404 is a navigation result, not a dynamic error: the shared card must not leak alert
    // semantics into it.
    render(
      createElement(RouteFallback, {
        tone: 'neutral',
        title: 'Not found',
        body: 'gone',
        children: null,
      }),
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
