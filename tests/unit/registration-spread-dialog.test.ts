// @vitest-environment jsdom
// The retry entry only exists after BOTH gates hold: the stalled clock (3 minutes since the
// wallet prompt) and a confirmed source hash. Pinned here with Date.now mocked (the poll's
// setTimeout stays real, so waitFor keeps working).
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';

import { RegistrationSpreadDialog } from '../../components/create/registration-spread-dialog';
import type { ChainInfo } from '../../lib/data/fixture-repository';

const mocks = vi.hoisted(() => ({
  readHubSymbolRegistration: vi.fn(async () => null),
  readRegistrationSpread: vi.fn(async (_id: string, chainIds: number[]) =>
    chainIds.map((chainId) => ({ chainId, registered: false })),
  ),
  retryStuckRegistrationDelivery: vi.fn(
    async (): Promise<{ ok: boolean; relayed: number; errors: string[] } | null> => ({
      ok: true,
      relayed: 1,
      errors: [],
    }),
  ),
}));

vi.mock('@/lib/data/registration-spread', () => ({
  readHubSymbolRegistration: mocks.readHubSymbolRegistration,
  readRegistrationSpread: mocks.readRegistrationSpread,
}));
vi.mock('@/lib/data/registration-retry', () => ({
  retryStuckRegistrationDelivery: mocks.retryStuckRegistrationDelivery,
}));

const STARTED_AT = 1_700_000_000;
const SOURCE_HASH = '0x' + 'ab'.repeat(32);
const CHAINS: ChainInfo[] = [
  {
    chainId: 97,
    name: 'BNB Smart Chain Testnet',
    env: 'testnet',
    nativeSymbol: 'BNB',
    sourceRef: 't',
  },
  { chainId: 84532, name: 'Base Sepolia', env: 'testnet', nativeSymbol: 'ETH', sourceRef: 't' },
];

function renderDialog(sourceTxHash: string | null) {
  return render(
    createElement(RegistrationSpreadDialog, {
      locale: 'en',
      open: true,
      symbol: 'MOON',
      startedAt: STARTED_AT,
      chainIds: [97, 84532],
      governanceChainId: 97,
      chains: CHAINS,
      txState: 'confirming',
      sourceChainId: 97,
      sourceTxHash,
      onClose: vi.fn(),
      onViewVerse: vi.fn(),
    }),
  );
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue((STARTED_AT + 60) * 1000); // 1 min in: not stalled
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('RegistrationSpreadDialog retry entry', () => {
  it('shows no retry entry while the stalled clock has not elapsed', () => {
    renderDialog(SOURCE_HASH);
    expect(screen.queryByText('Retry delivery')).toBeNull();
  });

  it('shows the retry entry once stalled and calls the relay with the confirmed source', async () => {
    vi.mocked(Date.now).mockReturnValue((STARTED_AT + 200) * 1000); // 3+ min: stalled
    renderDialog(SOURCE_HASH);

    // the stall flag lands after the first async poll tick — wait, do not assert synchronously
    await waitFor(() =>
      expect(screen.getByText(/Cross-chain sync is taking longer than usual/)).toBeTruthy(),
    );
    const button = await waitFor(() => {
      const el = screen.getByText('Retry delivery');
      expect(el).toBeTruthy();
      return el;
    });
    fireEvent.click(button);
    await waitFor(() =>
      expect(mocks.retryStuckRegistrationDelivery).toHaveBeenCalledWith(97, SOURCE_HASH),
    );
  });

  it('hides the retry entry when no confirmed source hash exists', () => {
    vi.mocked(Date.now).mockReturnValue((STARTED_AT + 200) * 1000);
    renderDialog(null);
    expect(screen.queryByText('Retry delivery')).toBeNull();
  });
});
