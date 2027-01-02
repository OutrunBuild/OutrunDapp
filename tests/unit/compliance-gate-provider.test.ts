// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement, useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/lib/web3/active-provider', () => ({
  isWeb3Configured: () => false,
}));

import {
  ComplianceGateProvider,
  useComplianceGate,
  type ComplianceGateContextValue,
} from '@/components/compliance/compliance-gate-provider';
import { Web3Providers } from '@/components/global/web3-providers';
import { LEGAL_ACK_STORAGE_KEY, readStoredLegalAck } from '@/lib/compliance/legal-ack';
import { LEGAL_PATHS, LEGAL_TERMS_VERSION } from '@/lib/compliance/legal-config';

let latestGate: ComplianceGateContextValue | undefined;

function GateProbe(): null {
  latestGate = useComplianceGate();
  return null;
}

function renderProvider(locale: 'en' | 'zh' = 'en') {
  return render(
    createElement(ComplianceGateProvider, {
      locale,
      children: createElement(GateProbe),
    }),
  );
}

beforeEach(() => {
  latestGate = undefined;
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ComplianceGateProvider and ComplianceAckDialog', () => {
  it('opens the dialog when unaccepted and keeps Agree & Continue disabled until both checkboxes are checked', async () => {
    renderProvider('en');
    expect(latestGate?.status).toBe('unaccepted');

    let gatePromise!: Promise<boolean>;
    act(() => {
      gatePromise = latestGate!.ensureAccepted();
    });

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeTruthy();
    expect(latestGate?.status).toBe('prompting');

    const confirmButton = within(dialog).getByRole('button', {
      name: 'Agree & Continue',
    }) as HTMLButtonElement;
    const termsCheckbox = within(dialog).getByLabelText(/Terms of Service/i) as HTMLInputElement;
    const riskCheckbox = within(dialog).getByLabelText(/Risk Disclosure/i) as HTMLInputElement;

    expect(termsCheckbox.id).toBe('compliance-check-terms');
    expect(riskCheckbox.id).toBe('compliance-check-risk');
    expect(confirmButton.disabled).toBe(true);

    const termsLink = within(dialog).getByRole('link', { name: 'Terms of Service' });
    const privacyLink = within(dialog).getByRole('link', { name: 'Privacy Policy' });
    const riskLink = within(dialog).getByRole('link', { name: 'Risk Disclosure' });
    expect(termsLink.getAttribute('href')).toBe(LEGAL_PATHS.terms);
    expect(termsLink.getAttribute('target')).toBe('_blank');
    expect(termsLink.getAttribute('rel')).toBe('noopener noreferrer');
    expect(privacyLink.getAttribute('href')).toBe(LEGAL_PATHS.privacy);
    expect(privacyLink.getAttribute('target')).toBe('_blank');
    expect(riskLink.getAttribute('href')).toBe(LEGAL_PATHS.risk);
    expect(riskLink.getAttribute('target')).toBe('_blank');

    fireEvent.click(termsCheckbox);
    expect(confirmButton.disabled).toBe(true);

    fireEvent.click(termsCheckbox);
    fireEvent.click(riskCheckbox);
    expect(confirmButton.disabled).toBe(true);

    fireEvent.click(termsCheckbox);
    expect(confirmButton.disabled).toBe(false);

    // Clean up pending prompt so no unresolved promise lingers.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await expect(gatePromise).resolves.toBe(false);
  });

  it('persists acceptance on confirm and resolves subsequent calls immediately without opening the dialog', async () => {
    renderProvider('en');

    let firstPromise!: Promise<boolean>;
    act(() => {
      firstPromise = latestGate!.ensureAccepted();
    });

    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByLabelText(/Terms of Service/i));
    fireEvent.click(within(dialog).getByLabelText(/Risk Disclosure/i));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agree & Continue' }));

    await expect(firstPromise).resolves.toBe(true);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(latestGate?.status).toBe('accepted');

    const stored = readStoredLegalAck(window.localStorage);
    expect(stored?.version).toBe(LEGAL_TERMS_VERSION);
    expect(typeof stored?.acceptedAt).toBe('string');
    expect(stored?.acceptedAt.length).toBeGreaterThan(0);

    let secondPromise!: Promise<boolean>;
    act(() => {
      secondPromise = latestGate!.ensureAccepted();
    });
    await expect(secondPromise).resolves.toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('resolves false without writing storage when dismissed via Cancel or Escape', async () => {
    renderProvider('en');

    let cancelPromise!: Promise<boolean>;
    act(() => {
      cancelPromise = latestGate!.ensureAccepted();
    });

    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await expect(cancelPromise).resolves.toBe(false);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(window.localStorage.getItem(LEGAL_ACK_STORAGE_KEY)).toBeNull();
    expect(latestGate?.status).toBe('unaccepted');

    let escapePromise!: Promise<boolean>;
    act(() => {
      escapePromise = latestGate!.ensureAccepted();
    });
    expect(screen.getByRole('dialog')).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });

    await expect(escapePromise).resolves.toBe(false);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(window.localStorage.getItem(LEGAL_ACK_STORAGE_KEY)).toBeNull();
  });

  it('shares one pending promise and renders one dialog for concurrent ensureAccepted calls', async () => {
    renderProvider('en');

    let p1!: Promise<boolean>;
    let p2!: Promise<boolean>;
    act(() => {
      p1 = latestGate!.ensureAccepted();
      p2 = latestGate!.ensureAccepted();
    });

    expect(p1).toBe(p2);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);

    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByLabelText(/Terms of Service/i));
    fireEvent.click(within(dialog).getByLabelText(/Risk Disclosure/i));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agree & Continue' }));

    await expect(Promise.all([p1, p2])).resolves.toEqual([true, true]);
  });

  it('syncs multi-tab acceptance from localStorage before prompting and via storage events while ignoring stale versions', async () => {
    renderProvider('en');

    window.localStorage.setItem(
      LEGAL_ACK_STORAGE_KEY,
      JSON.stringify({ version: LEGAL_TERMS_VERSION, acceptedAt: '2027-01-02T09:00:00.000Z' }),
    );

    let syncedPromise!: Promise<boolean>;
    act(() => {
      syncedPromise = latestGate!.ensureAccepted();
    });

    await expect(syncedPromise).resolves.toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(latestGate?.status).toBe('accepted');

    // Fresh mount: active prompt ignores stale storage events and resolves on current-version sync.
    cleanup();
    window.localStorage.clear();
    renderProvider('en');

    let livePromise!: Promise<boolean>;
    act(() => {
      livePromise = latestGate!.ensureAccepted();
    });
    expect(screen.getByRole('dialog')).toBeTruthy();

    // Stale version written by another tab must NOT dismiss active prompt.
    window.localStorage.setItem(
      LEGAL_ACK_STORAGE_KEY,
      JSON.stringify({ version: '0.9', acceptedAt: '2026-01-01T00:00:00.000Z' }),
    );
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: LEGAL_ACK_STORAGE_KEY }));
    });
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(latestGate?.status).toBe('prompting');

    // Current version written by another tab resolves pending prompt and closes dialog.
    window.localStorage.setItem(
      LEGAL_ACK_STORAGE_KEY,
      JSON.stringify({ version: LEGAL_TERMS_VERSION, acceptedAt: '2027-01-02T10:00:00.000Z' }),
    );
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: LEGAL_ACK_STORAGE_KEY }));
    });
    await expect(livePromise).resolves.toBe(true);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(latestGate?.status).toBe('accepted');
  });

  it('shows the updated-version notice on version bump and overwrites storage with the current version', async () => {
    window.localStorage.setItem(
      LEGAL_ACK_STORAGE_KEY,
      JSON.stringify({ version: '0.9', acceptedAt: '2026-01-01T00:00:00.000Z' }),
    );

    renderProvider('en');
    expect(latestGate?.status).toBe('unaccepted');

    let gatePromise!: Promise<boolean>;
    act(() => {
      gatePromise = latestGate!.ensureAccepted();
    });

    const dialog = screen.getByRole('dialog');
    const notice = within(dialog).getByRole('status');
    expect(notice.textContent).toContain('0.9');
    expect(notice.textContent).toContain(LEGAL_TERMS_VERSION);

    fireEvent.click(within(dialog).getByLabelText(/Terms of Service/i));
    fireEvent.click(within(dialog).getByLabelText(/Risk Disclosure/i));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agree & Continue' }));

    await expect(gatePromise).resolves.toBe(true);
    expect(readStoredLegalAck(window.localStorage)?.version).toBe(LEGAL_TERMS_VERSION);
  });

  it('falls back to in-memory acceptance when localStorage.setItem throws in private mode', async () => {
    renderProvider('en');

    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });

    let firstPromise!: Promise<boolean>;
    act(() => {
      firstPromise = latestGate!.ensureAccepted();
    });

    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByLabelText(/Terms of Service/i));
    fireEvent.click(within(dialog).getByLabelText(/Risk Disclosure/i));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agree & Continue' }));

    await expect(firstPromise).resolves.toBe(true);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(setItemSpy).toHaveBeenCalled();
    expect(latestGate?.status).toBe('accepted');
    expect(window.localStorage.getItem(LEGAL_ACK_STORAGE_KEY)).toBeNull();

    // Second call in the same session resolves true without re-prompting.
    let secondPromise!: Promise<boolean>;
    act(() => {
      secondPromise = latestGate!.ensureAccepted();
    });
    await expect(secondPromise).resolves.toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('returns an accepted default context when useComplianceGate is called outside a provider', async () => {
    render(createElement(GateProbe));
    expect(latestGate?.status).toBe('accepted');
    await expect(latestGate!.ensureAccepted()).resolves.toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('mounts ComplianceGateProvider inside Web3Providers for zh and en locales', async () => {
    render(
      createElement(Web3Providers, {
        locale: 'zh',
        children: createElement(GateProbe),
      }),
    );

    expect(latestGate?.status).toBe('unaccepted');

    let gatePromise!: Promise<boolean>;
    act(() => {
      gatePromise = latestGate!.ensureAccepted();
    });

    const dialog = screen.getByRole('dialog');
    const termsLink = within(dialog).getByRole('link', { name: '服务条款' });
    expect(termsLink.getAttribute('href')).toBe(`/zh${LEGAL_PATHS.terms}`);

    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await expect(gatePromise).resolves.toBe(false);
  });

  it('starts deterministically as unaccepted for SSR parity, hydrates via mount effect, and resolves ensureAccepted synchronously before effect runs', async () => {
    window.localStorage.setItem(
      LEGAL_ACK_STORAGE_KEY,
      JSON.stringify({ version: LEGAL_TERMS_VERSION, acceptedAt: '2027-01-02T09:00:00.000Z' }),
    );

    const observedStatuses: ComplianceGateContextValue['status'][] = [];
    function StatusRecorderProbe(): null {
      const gate = useComplianceGate();
      latestGate = gate;
      observedStatuses.push(gate.status);
      return null;
    }

    render(
      createElement(ComplianceGateProvider, {
        locale: 'en',
        children: createElement(StatusRecorderProbe),
      }),
    );

    expect(observedStatuses[0]).toBe('unaccepted');
    expect(latestGate?.status).toBe('accepted');
    expect(screen.queryByRole('dialog')).toBeNull();

    // Even before the parent mount useEffect runs (during a child useLayoutEffect),
    // ensureAccepted() re-reads localStorage synchronously and resolves true without prompting.
    cleanup();
    let statusBeforeEarlyCall: ComplianceGateContextValue['status'] | undefined;
    let earlyPromise: Promise<boolean> | undefined;
    let dialogOpenDuringEarlyCall = false;

    function EarlyCallerProbe(): null {
      const gate = useComplianceGate();
      latestGate = gate;
      useLayoutEffect(() => {
        statusBeforeEarlyCall = gate.status;
        earlyPromise = gate.ensureAccepted();
        dialogOpenDuringEarlyCall = document.querySelector('[role="dialog"]') !== null;
      }, []);
      return null;
    }

    render(
      createElement(ComplianceGateProvider, {
        locale: 'en',
        children: createElement(EarlyCallerProbe),
      }),
    );

    expect(statusBeforeEarlyCall).toBe('unaccepted');
    expect(dialogOpenDuringEarlyCall).toBe(false);
    await expect(earlyPromise).resolves.toBe(true);
    expect(latestGate?.status).toBe('accepted');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not show a stale updatedFromVersion banner after localStorage is cleared', async () => {
    window.localStorage.setItem(
      LEGAL_ACK_STORAGE_KEY,
      JSON.stringify({ version: '0.9', acceptedAt: '2026-01-01T00:00:00.000Z' }),
    );

    renderProvider('en');
    expect(latestGate?.status).toBe('unaccepted');

    // Clear storage between mount and ensureAccepted(): must NOT show a stale banner.
    window.localStorage.clear();

    let firstPromise!: Promise<boolean>;
    act(() => {
      firstPromise = latestGate!.ensureAccepted();
    });

    let dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByRole('status')).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await expect(firstPromise).resolves.toBe(false);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    // Show stale banner once, dismiss, then clear storage: subsequent prompt must not retain the old banner.
    window.localStorage.setItem(
      LEGAL_ACK_STORAGE_KEY,
      JSON.stringify({ version: '0.9', acceptedAt: '2026-01-01T00:00:00.000Z' }),
    );

    let secondPromise!: Promise<boolean>;
    act(() => {
      secondPromise = latestGate!.ensureAccepted();
    });

    dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('status').textContent).toContain('0.9');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await expect(secondPromise).resolves.toBe(false);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    window.localStorage.clear();

    let thirdPromise!: Promise<boolean>;
    act(() => {
      thirdPromise = latestGate!.ensureAccepted();
    });

    dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByRole('status')).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await expect(thirdPromise).resolves.toBe(false);
  });
});
