// @vitest-environment jsdom
// VaultActions stake-side balance chain wiring: cross-chain staking sends the memecoin from
// the PAGE chain into the governance-chain vault, so Stake's Balance/Max/over-balance gate
// must read the page chain. The vault's own account state (shares/claimable/queue/rate) only
// exists on the governance chain and keeps that probe. A failed page-chain probe reads as
// the unknown slot ('--'), never as the governance chain's zero.
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { buildPacketLog } from '../support/lz-packet-fixture';

import type { Locale } from '@/lib/data/site-data';
import { getCopy } from '../../components/global/copy';
import { VaultActions } from '../../components/verse/vault-actions';
import { watchVaultPlacement } from '../../components/verse/vault-placement';
import type { VerseBalances } from '../../components/verse/trade-balances';

const EOA = '0x0000000000000000000000000000000000000000' as const;
const E18 = 10n ** 18n;
const GOVERNANCE = 11155111;
const SPOKE = 84532;

const state = vi.hoisted(() => ({
  display: 'idle',
  logs: [] as unknown[],
  read: vi.fn(),
  govBalances: null as unknown,
  pageBalances: null as unknown,
  /** Every probe request the component made: (chainId, verseId) pairs */
  probes: [] as Array<{ chainId: number; verseId: string | null }>,
}));

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: 'real',
    connected: true,
    address: EOA,
    chainId: SPOKE,
    chainSupported: true,
    connectAction: () => undefined,
    switchChainAction: async () => true,
  }),
}));

// No browser read channel in unit tests: the cross-chain fee quote resolves to null and the
// send shape stays unquotable, like a chain with no deployed contracts.
vi.mock('@/lib/web3/browser-rpc', () => ({
  getBrowserReadClient: (chainId: number) =>
    chainId === GOVERNANCE && state.display !== 'idle' ? { readContract: state.read } : null,
  browserReadChainIds: () => [],
}));

vi.mock('../../components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async () => true,
}));

vi.mock('../../components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    display: state.display,
    active: false,
    running: false,
    context: {
      txHash: null,
      chainId: SPOKE,
      errorKind: null,
      submitted: false,
      receiptLogs: state.logs,
      crossChain:
        state.display === 'confirmed' ? { sourceHash: '0xab', destinationConfirmed: false } : null,
    },
    reset: () => undefined,
  }),
  useClearOnConfirmed: () => undefined,
}));

vi.mock('../../components/global/tx-confirm-dialog', () => ({
  useTxConfirm: () => ({
    open: false,
    preparing: false,
    request: async () => undefined,
    reset: () => undefined,
  }),
  TxConfirmDialog: () => null,
}));

vi.mock('../../components/global/tx-progress-dialog', () => ({
  TxProgressDialog: () => null,
}));

vi.mock('../../components/global/tx-success-dialog', () => ({
  TxSuccessDialog: () => null,
}));

vi.mock('../../components/global/use-tx-success', () => ({
  useTxSuccessGate: () => ({ successOpen: false, setSuccessOpen: () => undefined, receipt: null }),
}));

vi.mock('next/navigation', () => ({
  useParams: () => ({ verseId: '1' }),
}));

// Dispatches by chain: governance answers the vault-account probe, every other chain is the
// page-chain stake probe. Inactive probes (verseId null) answer null, like the real hook.
vi.mock('../../components/verse/trade-balances', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../components/verse/trade-balances')>();
  return {
    ...actual,
    useVerseBalances: (input: { chainId: number; verseId: string | null; refreshKey?: number }) => {
      state.probes.push({ chainId: input.chainId, verseId: input.verseId });
      if (input.verseId == null) return null;
      if (state.logs.length && input.chainId === GOVERNANCE && (input.refreshKey ?? 0) >= 2) {
        return { ...balances(0), vault: { shares: 17 } };
      }
      return input.chainId === GOVERNANCE ? state.govBalances : state.pageBalances;
    },
  };
});

function balances(memecoin: number): VerseBalances {
  return {
    memecoin,
    uAsset: 0,
    pol: 0,
    pt: 0,
    yt: 0,
    lp: { main: null, 'pol-uasset': null, 'pt-uasset': null, 'pt-pol': null },
    lpSupply: { main: null, 'pol-uasset': null, 'pt-uasset': null, 'pt-pol': null },
    vault: null,
    exact: {
      memecoin: { base: BigInt(memecoin) * E18, decimals: 18 },
      uAsset: null,
      pol: null,
      pt: null,
      yt: null,
      lp: { main: null, 'pol-uasset': null, 'pt-uasset': null, 'pt-pol': null },
      vault: null,
    },
  };
}

function renderActions(viewChain: number) {
  render(
    createElement(VaultActions, {
      locale: 'en' as Locale,
      symbol: 'E2E7',
      shareSymbol: 'sE2E7',
      assetsPerShare: 1,
      claimableTotal: null,
      myShares: null,
      myMemecoin: null,
      pendingRedeems: null,
      governanceChain: GOVERNANCE,
      governanceChainName: 'Ethereum Sepolia',
      viewChain,
      uAssetSymbol: 'UUSD',
    }),
  );
  // Stake card is the left column, its Balance row is the first one on screen.
  const stakeBalance = () => document.querySelectorAll<HTMLElement>('.swap-panel__balance')[0];
  const stakeInput = () =>
    Array.from(document.querySelectorAll<HTMLInputElement>('input')).find(
      (el) => el.getAttribute('aria-label') === 'Amount (E2E7)',
    ) as HTMLInputElement;
  return { stakeBalance, stakeInput };
}

beforeEach(() => {
  state.display = 'idle';
  state.logs = [];
  state.read.mockReset();
  state.govBalances = null;
  state.pageBalances = null;
  state.probes = [];
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('VaultActions destination refresh', () => {
  const memecoin = '0x1111111111111111111111111111111111111111';
  const { log, guid } = buildPacketLog({
    nonce: 7,
    srcEid: 40245,
    dstEid: 40161,
    sender: EOA,
    receiver: memecoin,
    message: '0x12',
  });
  function sourceConfirmation() {
    vi.useFakeTimers();
    state.logs = [log];
    state.display = 'confirmed';
    state.govBalances = { ...balances(0), vault: { shares: 4 } };
    renderActions(SPOKE);
    return () => document.querySelectorAll('.swap-panel__balance')[1]?.textContent;
  }
  it('only refreshes the governance probe after compose resolves, never from a send or RPC error', async () => {
    const shares = sourceConfirmation();
    state.read
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(1);
    expect(shares()).toContain('4');
    expect(state.read).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(shares()).toContain('4');
    expect(state.read).toHaveBeenCalledWith(
      expect.objectContaining({ functionName: 'composeStates', args: [memecoin, guid] }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(shares()).toContain('17');
    await act(async () => vi.advanceTimersByTimeAsync(900_000));
    expect(state.read).toHaveBeenCalledTimes(3);
  });
  it('stops checking unresolved placement after a bounded window without inventing a balance', async () => {
    const shares = sourceConfirmation();
    state.read.mockResolvedValue(0);
    await act(async () => vi.advanceTimersByTimeAsync(900_000));
    expect(state.read.mock.calls.length).toBeGreaterThan(0);
    expect(state.read.mock.calls.length).toBeLessThanOrEqual(12);
    expect(shares()).toContain('4');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('selects the sending token on a multi-packet route and skips ambiguous receipts', async () => {
    vi.useFakeTimers();
    state.display = 'confirmed';
    state.read.mockResolvedValue(2);
    const other = buildPacketLog({
      nonce: 3,
      srcEid: 40245,
      dstEid: 40161,
      sender: memecoin,
      receiver: memecoin,
      message: '0x12',
    });
    const logs = [other.log, log].map((entry) => ({ ...entry, address: memecoin }));
    const finish = vi.fn();
    const stop = watchVaultPlacement(SPOKE, GOVERNANCE, logs, finish, EOA);
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect
      .soft(state.read)
      .toHaveBeenCalledWith(expect.objectContaining({ args: [memecoin, guid] }));
    expect(finish).toHaveBeenCalledWith(true);
    stop?.();
    expect(watchVaultPlacement(SPOKE, GOVERNANCE, logs, finish)).toBeNull();
    expect(watchVaultPlacement(SPOKE, GOVERNANCE, [], finish)).toBeNull();
    expect(watchVaultPlacement(GOVERNANCE, SPOKE, logs, finish, EOA)).toBeNull();
  });

  it('does not publish an arrival if the RPC response completes outside the watch window', async () => {
    const shares = sourceConfirmation();
    const late = Promise.withResolvers<number>();
    state.read.mockReturnValueOnce(late.promise);
    await act(async () => vi.advanceTimersByTimeAsync(200_000));
    await act(async () => late.resolve(1));
    expect(shares()).toContain('4');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels the watch when leaving the vault', async () => {
    sourceConfirmation();
    state.read.mockResolvedValue(0);
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    cleanup();
    await act(async () => vi.advanceTimersByTimeAsync(900_000));
    expect(state.read).toHaveBeenCalledTimes(1);
  });
});

describe('VaultActions stake balance chain', () => {
  it("shows and gates on the page chain's memecoin balance on a spoke page", async () => {
    state.govBalances = balances(7);
    state.pageBalances = balances(261_507_817);
    const { stakeBalance, stakeInput } = renderActions(SPOKE);

    await waitFor(() => {
      expect(stakeBalance()?.textContent).toContain('261,507,817');
    });

    fireEvent.change(stakeInput(), { target: { value: '100' } });

    // 100 is above the governance-chain balance (7) but below the page-chain balance:
    // the gate must follow the page chain, so no insufficient-balance error.
    await waitFor(() => {
      expect(document.getElementById('vault-stake-balance-error')).toBeNull();
    });
  });

  it('reads the governance chain when the page chain is the governance chain', async () => {
    state.govBalances = balances(7);
    state.pageBalances = balances(261_507_817);
    const { stakeBalance } = renderActions(GOVERNANCE);

    await waitFor(() => {
      expect(stakeBalance()?.textContent).toContain('Balance: 7');
    });
    expect(stakeBalance()?.textContent).not.toContain('261,507,817');
    // The page-chain probe stays idle: one active probe, on the governance chain.
    expect(state.probes.filter((probe) => probe.verseId != null)).toEqual([
      expect.objectContaining({ chainId: GOVERNANCE }),
    ]);
  });

  it('keeps the unknown slot when the page-chain probe has not landed', async () => {
    state.govBalances = balances(7);
    state.pageBalances = null;
    const { stakeBalance } = renderActions(SPOKE);

    await waitFor(() => {
      expect(stakeBalance()?.textContent).toContain('Balance: --');
    });
  });
});

describe('VaultActions stake CTA delegate gate', () => {
  const CUSTOM = '0xAbAbAbAbAbAbAbAbAbAbAbAbAbAbAbAbAbAbAbAb';
  const stakeCta = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

  function chooseCustomDelegate(viewChain: number, address: string) {
    const copy = getCopy('en').verseDesk;
    renderActions(viewChain);
    fireEvent.change(screen.getByLabelText('Amount (E2E7)'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: copy.delegateCustom }));
    fireEvent.change(screen.getByLabelText(copy.delegateAddressLabel), {
      target: { value: address },
    });
    return copy;
  }

  it('same chain: a valid custom delegate address leaves the Stake CTA enabled', async () => {
    chooseCustomDelegate(GOVERNANCE, CUSTOM);

    await waitFor(() => {
      expect(stakeCta('Stake E2E7').disabled).toBe(false);
    });
  });

  it('same chain: an empty custom delegate address keeps the Stake CTA disabled', () => {
    chooseCustomDelegate(GOVERNANCE, '');

    expect(stakeCta('Stake E2E7').disabled).toBe(true);
  });

  it('same chain: Myself wins over an address left in the field', async () => {
    const copy = chooseCustomDelegate(GOVERNANCE, CUSTOM);
    fireEvent.click(screen.getByRole('button', { name: copy.delegateSelf }));

    await waitFor(() => {
      expect(stakeCta('Stake E2E7').disabled).toBe(false);
    });
  });

  it('cross-chain: a custom delegate address keeps the Stake CTA disabled', () => {
    const copy = chooseCustomDelegate(SPOKE, CUSTOM);

    expect(stakeCta(copy.stakeCrossCta).disabled).toBe(true);
  });
});
