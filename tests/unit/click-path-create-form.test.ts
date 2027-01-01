// @vitest-environment jsdom
// Click-path budget for a launch submission (docs/engineering/performance.md · 点击链路 RPC 预算).
// Submitting on the governance chain prices the registration on the hub itself: the symbol gate
// runs first — an occupied symbol is never priced — then the fan-out quote funds msg.value.
import {
  accountCenterMock,
  clickPathChain,
  installClickPathHooks,
  silentComponentsMock,
  snapshotAtRequest,
  txCenterMock,
  txConfirmMock,
  txSuccessGateMock,
  walletOnOtherChain,
} from '../support/click-path';
import { createElement } from 'react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { setActiveEip1193Provider } from '../../lib/web3/active-provider';
import { registrationCenterAbi } from '../../lib/web3/abis';
import { CreateForm } from '../../components/create/create-form';
import type { Asset, ChainInfo, CreateConfig } from '@/lib/data/site-data';

// Ethereum Sepolia carries the MemeverseRegistrationCenter (the hub): the governance chain is its
// own execution twin and the real client chain config stays usable.
const GOV = 11155111;

const H = vi.hoisted(() => ({
  request: vi.fn(async (_spec: unknown) => undefined),
  onRequest: null as null | (() => void),
  /** Runs when the click's alignment moves the wallet: the off-chain case flips its provider. */
  onSwitchChain: null as null | (() => void),
  // The crop station's callback, handed over by the component stub below.
  cropper: null as null | { onCropComplete: (area: unknown, pixels: unknown) => void },
}));

// Real timers carry the form's debounced display effects, the crop station's promise chain and
// the background build, so a case settles for a second or two — more than vitest's default
// leaves on a slow runner.
vi.setConfig({ testTimeout: 12_000 });

// The form navigates to the new Verse from the status dialog; jsdom has no App Router.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/memeverse/launch',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => ({ pageChainId: GOV, setPageChain: () => undefined }),
}));
// The server-side hub reads and the status poller are not on the click path of a hub submission.
vi.mock('@/lib/data/hub-registration-reads', () => ({
  quoteHubRegistrationFanOutFee: () => Promise.reject(new Error('spoke venue only')),
  readHubSymbolAvailability: () => Promise.reject(new Error('spoke venue only')),
}));
vi.mock('@/lib/data/registration-spread', () => ({
  readHubSymbolRegistration: () => Promise.resolve(null),
  readRegistrationSpread: (verseId: string, chainIds: number[]) =>
    Promise.resolve(chainIds.map((chainId) => ({ chainId, registered: false }))),
}));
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
vi.mock('@/components/global/tx-confirm-dialog', () => txConfirmMock(H.request));
vi.mock('@/components/global/use-tx-success', () => txSuccessGateMock());
vi.mock('@/components/global/tx-progress-dialog', () => silentComponentsMock('TxProgressDialog'));
vi.mock('@/components/global/tx-success-dialog', () => silentComponentsMock('TxSuccessDialog'));
// The interactive crop UI needs layout and pointer events jsdom lacks: the stub hands the
// station's onCropComplete to the test so the logo commit can be driven.
vi.mock('react-easy-crop', () => ({
  default: (props: { onCropComplete: (area: unknown, pixels: unknown) => void }) => {
    H.cropper = props;
    return null;
  },
}));

const ASSETS: Asset[] = [{ id: 'ueth', sourceRef: 'test', symbol: 'UETH' }];
const CHAINS: ChainInfo[] = [
  {
    chainId: GOV,
    name: 'Ethereum Sepolia',
    env: 'testnet',
    nativeSymbol: 'ETH',
    sourceRef: 'test',
  },
];
const CONFIG: CreateConfig = {
  minDurationDays: 1,
  maxDurationDays: 3,
  lockupDays: 365,
  sourceRef: 'test',
};

/** The reads the form's debounced probe and quote, the prewarm and the click all issue, served
 *  from one selector table on the hub chain: the symbol is free, the fan-out quote has a fee. */
function launchChain() {
  const chain = clickPathChain(GOV, [
    { abi: registrationCenterAbi, name: 'previewRegistration', result: true },
    { abi: registrationCenterAbi, name: 'quoteSend', result: [10n ** 15n, [], []] },
  ]);
  const snap = snapshotAtRequest(chain);
  H.onRequest = snap.onRequest;
  return { chain, snap };
}

/** Let the logo pipeline's promise chain and its renders land. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  });
}

/** A complete, valid registration shape — everything the submit gate reads. */
async function fillForm(container: HTMLElement, symbol: string): Promise<void> {
  fireEvent.change(container.querySelector('#create-logo') as HTMLInputElement, {
    target: {
      files: [new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' })],
    },
  });
  const cropper = await waitFor(
    () => {
      if (H.cropper == null) throw new Error('crop station did not open');
      return H.cropper;
    },
    { timeout: 3_000 },
  );
  cropper.onCropComplete({}, { x: 0, y: 0, width: 512, height: 512 });
  await settle();
  const confirm = screen.getByRole('button', { name: 'Confirm' }) as HTMLButtonElement;
  if (confirm.disabled) throw new Error('crop confirm not enabled');
  fireEvent.click(confirm);
  await settle();
  fireEvent.change(screen.getByPlaceholderText('Enter token name…'), {
    target: { value: `${symbol} Verse` },
  });
  fireEvent.change(screen.getByPlaceholderText('Enter token symbol'), {
    target: { value: symbol },
  });
  fireEvent.change(container.querySelector('#create-duration') as HTMLInputElement, {
    target: { value: '2' },
  });
  fireEvent.change(screen.getByPlaceholderText('What is this community about…'), {
    target: { value: 'A memeverse' },
  });
}

/** Mount the form, fill it and wait for the debounced probe and quote to arm the submit. */
async function openArmed(symbol: string): Promise<HTMLButtonElement> {
  const { container } = render(
    createElement(CreateForm, {
      locale: 'en',
      assets: ASSETS,
      chains: CHAINS,
      walletChains: CHAINS,
      config: CONFIG,
      occupiedSymbols: [],
    }),
  );
  await fillForm(container, symbol);
  return waitFor(
    () => {
      const launch = screen.getByRole<HTMLButtonElement>('button', { name: 'Launch' });
      if (launch.disabled) throw new Error('launch CTA not armed');
      return launch;
    },
    { timeout: 6_000 },
  );
}

beforeAll(() => {
  // jsdom ships neither; the logo picker creates an object URL on every accepted file.
  URL.createObjectURL = vi.fn(() => 'blob:test-logo');
  URL.revokeObjectURL = vi.fn();
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ width: 512, height: 512, close: () => undefined })),
  );
  // The crop output render is canvas-based and jsdom's canvas has no 2d context.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: () => undefined,
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) =>
    callback(new Blob(['logo'], { type: 'image/webp' })),
  );
  // Token-logo upload relay: the crop is POSTed to /api/upload/logo and the returned HTTPS url
  // becomes the registration uri; stub a success so the Launch gate opens.
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({ url: 'https://cdn.example.com/token-logos/logo-click.webp' }),
          { headers: { 'content-type': 'application/json' } },
        ),
    ),
  );
});

installClickPathHooks(H, {
  after: () => {
    H.onRequest = null;
    H.onSwitchChain = null;
    H.cropper = null;
  },
});

afterAll(() => {
  vi.restoreAllMocks();
});

describe('CreateForm: click → confirm.request', () => {
  it('a prewarmed draft costs one probe and no read round', async () => {
    const { chain, snap } = launchChain();
    setActiveEip1193Provider(chain.provider as never);
    const launch = await openArmed('MOON');

    // The form's symbol probe and fee quote are debounced display effects and the background
    // build has a debounce of its own: the Launch button arms before any of them lands, so the
    // ledger must stay still for a window before the click starts it.
    await chain.quiet(600);
    chain.reset();
    fireEvent.click(launch);
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));

    // probe only: the product was built and checked against this draft while the form was
    // open, so the click resolves it behind the alignment's hand-off and reads nothing.
    expect(snap.seen[0]).toEqual({ probes: 1, rounds: 1, calls: ['eth_chainId'] });
  });

  it('a cold build after the alignment costs one probe, the symbol gate and the quote round', async () => {
    const { chain, snap } = launchChain();
    // The wallet sits on another chain until the click's alignment moves it.
    const wallet = walletOnOtherChain(chain, 84532);
    H.onSwitchChain = wallet.align;
    setActiveEip1193Provider(wallet.provider as never);
    const launch = await openArmed('NOVA');

    // Same stillness as above: a display probe or quote landing inside the click window would
    // be counted as the click's own reads.
    await chain.quiet(600);
    chain.reset();
    fireEvent.click(launch);
    await waitFor(() => expect(H.request).toHaveBeenCalledTimes(1));

    // probe · previewRegistration · quoteSend: an occupied symbol is never priced, so the gate
    // is the quote's dependency and each is its own round.
    expect(snap.seen[0]).toEqual({
      probes: 1,
      rounds: 3,
      calls: ['eth_chainId', 'call:previewRegistration', 'call:quoteSend'],
    });
  });
});
