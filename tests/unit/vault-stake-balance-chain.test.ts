// @vitest-environment jsdom
// VaultActions stake-side balance chain wiring: cross-chain staking sends the memecoin from
// the PAGE chain into the governance-chain vault, so Stake's Balance/Max/over-balance gate
// must read the page chain. The vault's own account state (shares/claimable/queue/rate) only
// exists on the governance chain and keeps that probe. A failed page-chain probe reads as
// the unknown slot ('--'), never as the governance chain's zero.
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import type { Locale } from '@/lib/data/site-data';
import { getCopy } from '../../components/global/copy';
import { VaultActions } from '../../components/verse/vault-actions';
import type { VerseBalances } from '../../components/verse/trade-balances';

const EOA = '0x0000000000000000000000000000000000000000' as const;
const E18 = 10n ** 18n;
const GOVERNANCE = 11155111;
const SPOKE = 84532;

const state = vi.hoisted(() => ({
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
  getBrowserReadClient: () => null,
  browserReadChainIds: () => [],
}));

vi.mock('../../components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => async () => true,
}));

vi.mock('../../components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    display: 'idle',
    active: false,
    running: false,
    context: { txHash: null, chainId: null, errorKind: null, submitted: false },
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
    useVerseBalances: (input: { chainId: number; verseId: string | null }) => {
      state.probes.push({ chainId: input.chainId, verseId: input.verseId });
      if (input.verseId == null) return null;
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
      delegatee: null,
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
  state.govBalances = null;
  state.pageBalances = null;
  state.probes = [];
});

afterEach(() => {
  cleanup();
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
