// @vitest-environment jsdom
// Click-path budget for the genesis participation form (docs/engineering/performance.md · 点击链路
// RPC 预算). The form's first hover/focus warms the write's session, and a draft that sits still is
// prewarmed whole; the click aligns the wallet, resolves that product — or builds right behind the
// alignment's chain hand-off — and stages the review. Standard mode, the raise uAsset paid direct:
// the write pulls one token, so the click's own read is that leg's allowance.
import {
  CLICK,
  VERSE_ADDRESSES,
  accountCenterMock,
  browserReadClient,
  chainConfigMock,
  clickPathChain,
  silentComponentsMock,
  snapshotAtRequest,
  txCenterMock,
  txConfirmMock,
  txSuccessGateMock,
  verseRegistryRoute,
  walletOnOtherChain,
} from '../support/click-path';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { ClickPathChain } from '../support/click-path';
import { arbitrumSepolia } from 'viem/chains';
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  toFunctionSelector,
  type Hex,
  type PublicClient,
} from 'viem';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { erc20ReadAbi, outrunRouterAbi, polendAbi } from '../../lib/web3/abis';
import { ParticipationPanel } from '../../components/verse/participation-panel';
import { approvalCall, type BatchExecution } from '../../lib/web3/session-actions';
import { getCopy } from '../../components/global/copy';
import type { Asset, Locale } from '@/lib/data/site-data';

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
  onRequest: null as null | (() => void),
  renderConfirmFooter: false,
  /** Runs when the click's alignment moves the wallet: the off-chain case flips its provider. */
  onSwitchChain: null as null | (() => void),
  // Per-case verse id: the session cache is module state keyed on it.
  verseId: '381',
  // The case's raise uAsset: the deployment table's `UAsset.UUSD` and the verse tuple follow
  // it, so the decimals cache (module state keyed on chain + token) is as cold as the case says.
  uAsset: `0x${'22'.repeat(20)}` as `0x${string}`,
  credit: `0x${'44'.repeat(20)}` as `0x${string}`,
  // The browser read client over the case's own fake chain, handed out by the module mock.
  browserClient: null as PublicClient | null,
  // The page's live-aggregates seam: no probe to run, no baseline row to override the props.
  live: {
    viewChainId: 421614,
    dataChainId: 421614,
    chainRow: null,
    aggregates: null,
    writeNonce: 0,
    afterWrite: () => undefined,
  },
}));

// Real timers carry the panel's balance read, the prewarm's 400ms debounce and the click's own
// alignment, so a case settles for a second or two — more than vitest's default leaves on a slow
// runner.
vi.setConfig({ testTimeout: 12_000 });

vi.mock('@/components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    ...accountCenterMock().useAccountCenter(),
    switchChainAction: async () => {
      H.onSwitchChain?.();
      return true;
    },
  }),
}));
vi.mock('@/components/global/use-tx-center', () => txCenterMock());
vi.mock('@/components/global/tx-confirm-dialog', () =>
  txConfirmMock(H.request, { renderFooter: () => H.renderConfirmFooter }),
);
vi.mock('@/components/global/use-tx-success', () => txSuccessGateMock());
vi.mock('@/components/global/tx-progress-dialog', () => silentComponentsMock('TxProgressDialog'));
vi.mock('@/components/global/tx-success-dialog', () => silentComponentsMock('TxSuccessDialog'));
vi.mock('next/navigation', () => ({ useParams: () => ({ verseId: H.verseId }) }));
vi.mock('../../components/verse/genesis-live', () => ({ useVerseLive: () => H.live }));
vi.mock('@/lib/web3/chains', async () => {
  const actual = await chainConfigMock({
    ...VERSE_ADDRESSES,
    OutrunRouter: `0x${'cd'.repeat(20)}`,
    POLend: `0x${'ab'.repeat(20)}`,
  });
  const base = actual.getClientChainConfig;
  return {
    ...actual,
    // On a real chain the deployment table and the verse tuple name the same uAsset.
    getClientChainConfig: (chainId: number) => {
      const resolved = base(chainId);
      if (resolved.status !== 'ok') return resolved;
      const contracts = resolved.config.contracts;
      if (!('addresses' in contracts)) return resolved;
      return {
        ...resolved,
        config: {
          ...resolved.config,
          contracts: {
            ...contracts,
            addresses: {
              ...contracts.addresses,
              'UAsset.UUSD': H.uAsset,
              'GenesisCredit.UUSD': H.credit,
            },
          },
        },
      };
    },
  };
});
vi.mock('@/lib/web3/browser-rpc', () => ({
  getBrowserReadClient: () => H.browserClient,
}));

const E18 = 10n ** 18n;
const RAISE: Asset = { id: 'uasset:UUSD', symbol: 'UUSD', name: 'Mock UUSD', sourceRef: 'test' };
const POLEND = `0x${'ab'.repeat(20)}` as Hex;
const CREDIT_ROUTER = `0x${'cd'.repeat(20)}` as Hex;
const ZERO = `0x${'00'.repeat(20)}` as Hex;

function buttonByText(label: string): HTMLButtonElement {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent?.trim() === label,
  );
  if (button == null) throw new Error(`button not found: ${label}`);
  return button;
}

/** The reads the panel issues, served from one selector table: the verse tuple, token decimals,
 *  the wallet's uAsset balance and the pull leg's allowance (zero: the send needs an approval).
 *  Each case brings its own verse and uAsset: the session and decimals caches are module state
 *  keyed on both, so a later case must not be warmed by an earlier one. */
function participationChain(verseId: string, uAsset: `0x${string}`) {
  H.verseId = verseId;
  H.uAsset = uAsset;
  const chain = clickPathChain(CLICK.CHAIN, [
    verseRegistryRoute({ uAsset }),
    { abi: erc20ReadAbi, name: 'decimals', result: 18 },
    { abi: erc20ReadAbi, name: 'balanceOf', result: 100n * E18 },
    { abi: erc20ReadAbi, name: 'allowance', result: 0n },
  ]);
  H.browserClient = browserReadClient(chain);
  const snap = snapshotAtRequest(chain);
  H.onRequest = snap.onRequest;
  return { chain, snap };
}

const DECIMALS_SELECTOR = toFunctionSelector('decimals()');

/** A browser read client whose `decimals` calls never answer — an endpoint degrading — over the
 *  case's own chain: every other read lands in the ledger as usual. */
function stallingDecimalsClient(chain: ClickPathChain): PublicClient {
  return createPublicClient({
    chain: arbitrumSepolia,
    transport: custom({
      request: (args: { method: string; params?: readonly unknown[] }) => {
        const call = args.params?.[0] as { data?: string } | undefined;
        const stalled = args.method === 'eth_call' && call?.data?.startsWith(DECIMALS_SELECTOR);
        return stalled ? new Promise<never>(() => undefined) : chain.provider.request(args);
      },
    }),
  });
}

function amountInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('#participation-amount');
  if (input == null) throw new Error('amount input not mounted');
  return input;
}

function cta(): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>(
    '.participation-form button[type="submit"]',
  );
  if (button == null) throw new Error('submit CTA not mounted');
  return button;
}

/** Mount the form and give it its first focus — the use that warms the session. */
async function openFocused(
  chain: ClickPathChain,
  overrides: Partial<Parameters<typeof ParticipationPanel>[0]> = {},
) {
  render(
    createElement(ParticipationPanel, {
      locale: 'en' as Locale,
      viewChain: CLICK.CHAIN,
      raiseAsset: RAISE,
      reserves: [],
      yieldSourceRegistry: [],
      creditAsset: null,
      normalRaised: 0,
      preorderRaised: 0,
      preorderCapacityRatio: null,
      leverageInterestRate: null,
      leverageDebtCap: null,
      leverageInterestRateWad: null,
      preorderCapRatioBps: null,
      preorderRemainingBase: null,
      leverageInterestRaised: 0,
      walletBalances: {},
      sourceRef: 'test',
      ...overrides,
    }),
  );
  await waitFor(() => expect(amountInput()).toBeTruthy());
  const input = amountInput();
  fireEvent.focusIn(input);
  // The warm-up's chain probe, tuple and decimals land before the click starts its own ledger.
  await chain.idle();
  return { input, button: cta() };
}

function creditComboChain(verseId: string, uAsset: Hex, credit: Hex, cachedCredit: Hex) {
  H.verseId = verseId;
  H.uAsset = uAsset;
  H.credit = credit;
  const chain = clickPathChain(CLICK.CHAIN, [
    verseRegistryRoute({ uAsset }),
    {
      abi: polendAbi,
      name: 'getLendMarket',
      result: [uAsset, ZERO, E18 / 10n, 0n, 0n, 0n, 0, cachedCredit],
    },
    { abi: erc20ReadAbi, name: 'decimals', result: 18 },
    { abi: erc20ReadAbi, name: 'balanceOf', result: 100n * E18 },
    { abi: erc20ReadAbi, name: 'allowance', result: 0n },
  ]);
  H.browserClient = browserReadClient(chain);
  return chain;
}

async function submit(button: HTMLButtonElement): Promise<void> {
  fireEvent.click(button);
  await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));
}

beforeEach(() => {
  H.request.mockClear();
  H.request.mockImplementation(async () => {
    H.onRequest?.();
  });
});

afterEach(() => {
  // The panel keeps background work of its own: a form left mounted would follow the next
  // case's provider and land its reads inside that case's click window.
  cleanup();
  setActiveEip1193Provider(null);
  H.onRequest = null;
  H.onSwitchChain = null;
  H.browserClient = null;
});

describe('ParticipationPanel: click → confirm.request', () => {
  it('a prewarmed draft costs one probe and no read round', async () => {
    const { chain, snap } = participationChain('381', `0x${'22'.repeat(20)}`);
    setActiveEip1193Provider(chain.provider as never);
    const { input, button } = await openFocused(chain);
    fireEvent.change(input, { target: { value: '1' } });

    // The background build of this draft reads the allowance; once it has landed the click
    // reuses the product. The ledger must then stay still for a debounce window: the build's
    // own timer can fire late under load.
    await waitFor(() => expect(chain.count('call:allowance')).toBeGreaterThan(0), {
      timeout: 4_000,
    });
    await chain.quiet(600);
    chain.reset();
    await submit(button);

    // probe only: the product was built and checked against this draft while the form was open,
    // so the click resolves it behind the alignment's hand-off and reads nothing.
    expect(snap.seen[0]).toEqual({ probes: 1, rounds: 1, calls: ['eth_chainId'] });
  });

  it('a warm session with no prewarmed draft costs one probe and the allowance round', async () => {
    const { chain, snap } = participationChain('382', `0x${'e6'.repeat(20)}`);
    setActiveEip1193Provider(chain.provider as never);
    const { input, button } = await openFocused(chain);
    fireEvent.change(input, { target: { value: '1' } });

    // Clicked at once: the prewarm has a debounce of its own and never builds this draft, so
    // the click builds behind the alignment's hand-off — on the session the focus warmed.
    chain.reset();
    await submit(button);

    // probe · allowance: the verse tuple and the uAsset decimals came with the warmed session,
    // so the one read the send waits for is the pull leg's allowance.
    expect(snap.seen[0]).toEqual({
      probes: 1,
      rounds: 2,
      calls: ['eth_chainId', 'call:allowance'],
    });
  });

  it('a cold session after the alignment costs one probe, the tuple and the allowance round', async () => {
    const { chain, snap } = participationChain('383', `0x${'e7'.repeat(20)}`);
    // The wallet sits on another chain until the click's alignment moves it, so the focus
    // warm-up meets the wrong-chain gate and leaves the session cold.
    const wallet = walletOnOtherChain(chain, 84532);
    H.onSwitchChain = wallet.align;
    setActiveEip1193Provider(wallet.provider as never);
    const { input, button } = await openFocused(chain);
    fireEvent.change(input, { target: { value: '1' } });

    chain.reset();
    await submit(button);

    // probe · tuple · allowance: the session the alignment's hand-off resolves reads the verse
    // tuple. The uAsset decimals it would read next are already in the shared cache — the
    // form's own balance read put them there when it mounted — so the pull leg's allowance is
    // the only read left, its own round behind the tuple it depends on.
    expect(snap.seen[0]).toEqual({
      probes: 1,
      rounds: 3,
      calls: ['eth_chainId', 'call:getMemeverseByVerseId', 'call:allowance'],
    });
  });

  it('a browser decimals read still in flight does not hold the click', async () => {
    const { chain, snap } = participationChain('384', `0x${'e8'.repeat(20)}`);
    // The browser channel stalls on decimals, so the form's own balance read never lands: it
    // has nothing it can hand the click.
    H.browserClient = stallingDecimalsClient(chain);
    setActiveEip1193Provider(chain.provider as never);
    const { input, button } = await openFocused(chain);
    fireEvent.change(input, { target: { value: '1' } });

    chain.reset();
    await submit(button);

    // The click reads its decimals over the wallet provider, never behind the browser read: the
    // session the focus warmed is an ordinary warm one, so the click is the ordinary one round.
    expect(snap.seen[0]).toEqual({
      probes: 1,
      rounds: 2,
      calls: ['eth_chainId', 'call:allowance'],
    });
  });
});

describe('req.verse.credit-preorder', () => {
  const CREDIT_ASSET = (credit: Hex): Asset => ({
    id: credit,
    symbol: 'cUUSD',
    name: 'Genesis Credit UUSD',
    sourceRef: 'test',
    decimals: 18,
  });

  async function openCreditCombo(
    chain: ClickPathChain,
    credit: Hex,
  ): Promise<{ button: HTMLButtonElement; copy: ReturnType<typeof getCopy> }> {
    const copy = getCopy('en');
    const { button } = await openFocused(chain, {
      creditAsset: CREDIT_ASSET(credit),
      normalRaised: 0,
      preorderRaised: 0,
      preorderCapacityRatio: 0.25,
      preorderCapRatioBps: 2500,
      preorderRemainingBase: '0',
      leverageInterestRate: 0.1,
      leverageDebtCap: 100,
      leverageInterestRateWad: (E18 / 10n).toString(),
      leverageInterestRaised: 0,
    });
    fireEvent.click(buttonByText(copy.verse.leverageMode));
    await waitFor(() => expect(buttonByText(copy.verse.leverageCreditRoute)).toBeTruthy());
    fireEvent.click(buttonByText(copy.verse.leverageCreditRoute));
    fireEvent.click(buttonByText(copy.verse.oneClickPreorder));
    await chain.idle();
    fireEvent.change(amountInput(), { target: { value: '1' } });
    const preorder = document.querySelector<HTMLInputElement>('#preorder-amount');
    if (preorder == null) throw new Error('preorder input not mounted');
    fireEvent.change(preorder, { target: { value: '1' } });
    await chain.idle();
    return { button, copy };
  }

  it('uses the dedicated entry, sends each leg to its own spender, and ignores stale verse capacity', async () => {
    const uAsset = `0x${'91'.repeat(20)}` as Hex;
    const credit = `0x${'92'.repeat(20)}` as Hex;
    const chain = creditComboChain('390', uAsset, credit, credit);
    setActiveEip1193Provider(chain.provider as never);
    const { button } = await openCreditCombo(chain, credit);

    await submit(button);

    const spec = H.request.mock.calls[0]?.[0] as {
      review?: { functionName?: string; targetContract?: Hex };
      calls?: BatchExecution[];
    };
    expect(spec.review?.functionName).toBe('leveragedGenesisWithCreditAndPreorderByUAsset');
    expect(spec.review?.targetContract).toBe(CREDIT_ROUTER);
    expect(spec.calls).toHaveLength(3);
    expect(spec.calls?.[0]).toEqual(approvalCall(credit, POLEND, E18));
    expect(spec.calls?.[1]).toEqual(approvalCall(uAsset, CREDIT_ROUTER, E18));
    const action = spec.calls?.[2];
    if (action == null) throw new Error('credit combo action missing');
    expect(decodeFunctionData({ abi: outrunRouterAbi, data: action.callData })).toMatchObject({
      functionName: 'leveragedGenesisWithCreditAndPreorderByUAsset',
      args: [390n, E18, E18],
    });
    expect(chain.count('call:getLendMarket')).toBeGreaterThan(0);
  });

  it('fails closed before approvals when the market Credit differs from the deployment table', async () => {
    const uAsset = `0x${'93'.repeat(20)}` as Hex;
    const credit = `0x${'94'.repeat(20)}` as Hex;
    const otherCredit = `0x${'95'.repeat(20)}` as Hex;
    const chain = creditComboChain('391', uAsset, credit, otherCredit);
    setActiveEip1193Provider(chain.provider as never);
    const { button, copy } = await openCreditCombo(chain, credit);
    H.renderConfirmFooter = true;
    chain.reset();

    fireEvent.click(button);
    await waitFor(() => expect(chain.count('call:getLendMarket')).toBeGreaterThan(0));
    await chain.idle();
    await waitFor(() =>
      expect(document.body.textContent).toContain(copy.verse.creditRouteUnavailable),
    );

    expect(H.request).not.toHaveBeenCalled();
    expect(chain.count('call:allowance')).toBe(0);
  });
});
