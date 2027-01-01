// @vitest-environment jsdom
// Symbol occupancy wiring: the debounced probe effect and the submit-time fail-closed gate. The
// pure-function seams are pinned in create-symbol-occupancy.test.ts; this file pins the branches
// those seams feed — including the one the high-risk tier rests on: buildAndStart must neither
// price nor send a registration whose symbol the hub reports as taken. Submit runs the whole
// chain in one click (there is no review station), so every gate below is observed end-to-end.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StrictMode, createElement } from 'react';
import ts from 'typescript';
import { toHex } from 'viem';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { CreateForm } from '../../components/create/create-form';
import type { Asset, ChainInfo, CreateConfig, Locale } from '@/lib/data/site-data';

// Ethereum Sepolia is the deployment carrying the MemeverseRegistrationCenter (the
// registration hub), so the governance chain resolves to its own testnet twin and the real
// client chain config stays usable (no ENV dependence, no mocked chain registry).
const GOV_CHAIN_ID = 11155111;

const probeState = vi.hoisted(() => ({
  readSymbolAvailable: vi.fn(async (_symbol: string) => null as boolean | null),
  // bigint | null: the submit-time re-quote leg feeds totalFee == null fail-closed, so tests
  // must be able to stage a null quote without fighting the mock's type.
  quoteRegistrationFanOut: vi.fn(async (): Promise<bigint | null> => 1n),
  quoteSpokeRegisterFee: vi.fn(
    async (..._args: readonly unknown[]): Promise<bigint | null> => 9000000000000000n,
  ),
  executeSession: vi.fn(async (_spec: unknown): Promise<unknown> => undefined),
}));

// Server-side hub reads for the spoke-origin path: the fan-out value quote and the occupancy
// verdict, both string/boolean|null shaped exactly like the real actions' returns.
const hubState = vi.hoisted(() => ({
  fanOutFee: '8000000000000000' as string | null,
  availability: vi.fn(async (_symbol: string) => null as boolean | null),
}));

// The form navigates to the new Verse from the status dialog; jsdom has no App Router.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/memeverse/launch',
  useSearchParams: () => new URLSearchParams(),
}));

// Mutable wallet shape so the launch-gate variants below can arm/disarm the submit slot;
// defaults match the armed happy path the older tests were written against.
const centerState = vi.hoisted(() => ({
  source: 'real' as 'real' | 'harness',
  connected: true,
}));

// The global page chain drives the submit chain (venue-equipped page chain wins, otherwise
// the governance exec chain); tests move it to stage hub-direct vs spoke-origin rounds.
const pageChain = vi.hoisted(() => ({
  pageChainId: 11155111,
  setPageChain: vi.fn(),
}));
vi.mock('@/components/global/page-chain-provider', () => ({
  usePageChain: () => pageChain,
}));

// Submission-time alignment: buildAndStart awaits the silent wallet follow before staging
// the send; the hoisted fn lets tests assert the alignment target.
const ensureState = vi.hoisted(() => ({
  ensure: vi.fn(async (_chainId: number) => true),
}));
vi.mock('@/components/global/use-execution-chain', () => ({
  useEnsureExecutionChain: () => ensureState.ensure,
}));

vi.mock('../../lib/web3/execution-reads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/web3/execution-reads')>();
  return {
    ...actual,
    readSymbolAvailable: (
      _reader: unknown,
      _center: unknown,
      symbol: string,
    ): Promise<boolean | null> => probeState.readSymbolAvailable(symbol),
    quoteRegistrationFanOut: (): Promise<bigint | null> => probeState.quoteRegistrationFanOut(),
    quoteSpokeRegisterFee: (...args: readonly unknown[]): Promise<bigint | null> =>
      probeState.quoteSpokeRegisterFee(...args),
  };
});

vi.mock('@/lib/data/hub-registration-reads', () => ({
  quoteHubRegistrationFanOutFee: () => Promise.resolve(hubState.fanOutFee),
  readHubSymbolAvailability: (symbol: string): Promise<boolean | null> =>
    hubState.availability(symbol),
}));

// Launch status dialog poller: no hub record in this harness, so the dialog stays in its
// "waiting for the registration center" state instead of reaching for a real RPC.
vi.mock('@/lib/data/registration-spread', () => ({
  readHubSymbolRegistration: () => Promise.resolve(null),
  readRegistrationSpread: (verseId: string, chainIds: number[]) =>
    Promise.resolve(chainIds.map((chainId) => ({ chainId, registered: false }))),
}));

vi.mock('../../components/global/use-account-center', () => ({
  useAccountCenter: () => ({
    source: centerState.source,
    connected: centerState.connected,
    address: '0x1111111111111111111111111111111111111111',
    connectAction: () => undefined,
  }),
}));

vi.mock('@/components/global/use-tx-center', () => ({
  useTxCenter: () => ({
    display: 'idle',
    running: false,
    reviewing: false,
    active: false,
    context: { txHash: null, review: null },
    reset: () => undefined,
    executeSession: probeState.executeSession,
    // External wallet: the shared confirm executes straight through to executeSession.
    walletKind: 'external',
  }),
}));

// The hub reads ride the wallet provider, so a bare transport is enough here — the reader seam is
// mocked above and never reaches the network.
vi.mock('@/lib/web3/active-provider', () => ({
  getActiveEip1193Provider: () => ({ request: async () => undefined }),
  useActiveEip1193Provider: () => ({ request: async () => undefined }),
  isWeb3Configured: () => true,
}));

const ASSETS: Asset[] = [{ id: 'ueth', sourceRef: 'test', symbol: 'UETH' }];
const CHAINS: ChainInfo[] = [
  {
    chainId: GOV_CHAIN_ID,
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

// Both debounced effects in the form (symbol probe + fee quote) run on 400ms timers. Virtual
// time keeps that window exact: a loaded host cannot starve the timers, and every wait below
// advances the clock explicitly instead of racing wall time.
const DEBOUNCE_MS = 400;
// The token-logo upload relay returns this HTTPS url; it rides the registration uri on-chain.
const LOGO_UPLOAD_URL = 'https://cdn.example.com/token-logos/logo-moon.webp';

/** Advances the fake clock and drains the work it wakes: advanceTimersByTimeAsync awaits each
 *  timer's promise chain, and act flushes the renders those updates schedule. The default 0
 *  advances no timer and only flushes pending microtasks (decode/encode promises, submit rounds). */
async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

function renderForm() {
  return render(
    createElement(CreateForm, {
      locale: 'en' as Locale,
      assets: ASSETS,
      chains: CHAINS,
      walletChains: CHAINS,
      config: CONFIG,
      occupiedSymbols: [],
    }),
  );
}

const SPOKE_CHAINS: ChainInfo[] = [
  {
    chainId: 84532,
    name: 'Base Sepolia',
    env: 'testnet',
    nativeSymbol: 'ETH',
    sourceRef: 'test',
  },
];
// The declared spoke chain's deployment table carries MemeverseRegistrarOmnichain — the real
// spoke table the venue branch reads. Live-tested: delivery WITH the headroomed drop lands
// (Registration event on the hub), delivery WITHOUT value reverts InsufficientLzFee — the drop
// must ride as the lzReceive msg.value. Registrar/center follow deployments/*.json so fixtures
// never drift from the deployed addresses.
const SPOKE_REGISTRAR = (
  JSON.parse(
    readFileSync(
      path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        `../../deployments/testnet/${SPOKE_CHAINS[0]!.chainId}.json`,
      ),
      'utf8',
    ),
  ).contracts as Record<string, string>
).MemeverseRegistrarOmnichain.toLowerCase();

function renderSpokeForm() {
  return render(
    createElement(CreateForm, {
      locale: 'en' as Locale,
      assets: ASSETS,
      chains: SPOKE_CHAINS,
      walletChains: SPOKE_CHAINS,
      config: CONFIG,
      occupiedSymbols: [],
    }),
  );
}

/** A complete, valid registration shape — everything the submit gate reads except the symbol. */
async function fillForm(container: HTMLElement, symbol: string) {
  fireEvent.change(container.querySelector('#create-logo') as HTMLInputElement, {
    target: {
      files: [new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' })],
    },
  });
  // The pick opens the crop station: complete the square crop so the preview (and hasLogo) lands.
  // The confirm click must wait for the enabled flush — the onCropComplete callback runs outside
  // act, and React filters synthetic clicks on still-disabled buttons.
  await settle();
  expect(cropperState.latest).not.toBeNull();
  cropperState.latest!.onCropComplete({}, { x: 0, y: 0, width: 512, height: 512 });
  await settle();
  expect((screen.getByRole('button', { name: 'Confirm' }) as HTMLButtonElement).disabled).toBe(
    false,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  await settle();
  expect(container.querySelector('.create-logo__box img')).toBeTruthy();
  // The preview commit lands through a promise: drain its passive effects here so late effect
  // work cannot interleave with the submit assertions below.
  await settle();
  fireEvent.change(screen.getByPlaceholderText('Enter token name…'), {
    target: { value: 'Moon Verse' },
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

// The interactive crop UI needs layout/pointer events jsdom lacks; the stub hands the dialog's
// onCropComplete to the test so the confirm path can be driven deterministically.
const cropperState = vi.hoisted(() => ({
  latest: null as { onCropComplete: (area: unknown, pixels: unknown) => void } | null,
}));

vi.mock('react-easy-crop', () => ({
  default: (props: { onCropComplete: (area: unknown, pixels: unknown) => void }) => {
    cropperState.latest = props;
    return null;
  },
}));

// Dimension decode runs on real pixels in a browser; jsdom has no codec — the stub pins a
// passing 512×512 unless a test stages a different intrinsic size (null = undecodable bytes).
let decodedLogoSize: { width: number; height: number } | null = { width: 512, height: 512 };
// Flipped per-test to stage an encode failure (both toBlob attempts return null).
let logoEncodeOk = true;
// Relay controls: `uploadGate` holds the POST in flight (uploading-state assertions);
// `uploadStatus` flips the relay outcome between success and fail-closed for retry coverage.
let uploadGate: Promise<void> | null = null;
let uploadStatus = 200;
// Module-level so the rect-mapping assertion can inspect what the crop pipeline drew.
const drawImageMock = vi.fn();
let createdLogoUrls: string[] = [];
let revokedLogoUrls: string[] = [];

beforeAll(() => {
  // jsdom ships neither; the logo picker creates an object URL on every accepted file.
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:test-logo-${createdLogoUrls.length + 1}`;
    createdLogoUrls.push(url);
    return url;
  });
  URL.revokeObjectURL = vi.fn((url: string) => {
    revokedLogoUrls.push(url);
  });
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => {
      if (!decodedLogoSize) throw new DOMException('undecodable');
      return { ...decodedLogoSize, close: () => undefined };
    }),
  );
  // The crop output render is canvas-based: jsdom's canvas has no 2d context, so the test pins a
  // recording stub and a toBlob gated by logoEncodeOk.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: drawImageMock,
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(
    (callback: (blob: Blob | null) => void) =>
      callback(logoEncodeOk ? new Blob(['logo'], { type: 'image/webp' }) : null),
  );
  // Token-logo upload relay: the form POSTs the crop to /api/upload/logo and rides the returned
  // HTTPS url as the registration uri. Stub a successful relay so the Launch gate opens; tests
  // can hold or fail it through the mutable relay controls above.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      if (uploadGate) await uploadGate;
      return uploadStatus === 200
        ? new Response(JSON.stringify({ url: LOGO_UPLOAD_URL }), {
            headers: { 'content-type': 'application/json' },
          })
        : new Response(JSON.stringify({ error: 'storage_unavailable' }), {
            status: uploadStatus,
            headers: { 'content-type': 'application/json' },
          });
    }),
  );
});

beforeEach(() => {
  // Install before the first render so the component's debounce timers are faked from mount.
  vi.useFakeTimers();
  decodedLogoSize = { width: 512, height: 512 };
  logoEncodeOk = true;
  uploadGate = null;
  uploadStatus = 200;
  createdLogoUrls = [];
  revokedLogoUrls = [];
  drawImageMock.mockClear();
  cropperState.latest = null;
  centerState.source = 'real';
  centerState.connected = true;
  pageChain.pageChainId = GOV_CHAIN_ID;
  ensureState.ensure.mockClear();
  ensureState.ensure.mockResolvedValue(true);
  probeState.readSymbolAvailable.mockReset();
  probeState.readSymbolAvailable.mockResolvedValue(null);
  probeState.quoteRegistrationFanOut.mockClear();
  probeState.quoteSpokeRegisterFee.mockClear();
  probeState.executeSession.mockClear();
  hubState.fanOutFee = '8000000000000000';
  hubState.availability.mockReset();
  hubState.availability.mockResolvedValue(null);
});

afterEach(() => {
  // Unmount under fake timers first so cleanup effects clear their timers on the faked clock.
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('symbol occupancy probe (debounced inline hint)', () => {
  it('reports an occupied symbol inline once the probe answers false', async () => {
    probeState.readSymbolAvailable.mockResolvedValue(false);
    renderForm();

    fireEvent.change(screen.getByPlaceholderText('Enter token symbol'), {
      target: { value: 'MOON' },
    });

    await settle(DEBOUNCE_MS);
    expect(screen.getByText('Symbol is temporarily taken. Please try again later.')).toBeTruthy();
    // The probe is per-candidate: it must be asked about the symbol actually being typed.
    expect(probeState.readSymbolAvailable).toHaveBeenCalledWith('MOON');
  });

  it('stays silent while the probe is unresolved', async () => {
    probeState.readSymbolAvailable.mockResolvedValue(null);
    renderForm();

    fireEvent.change(screen.getByPlaceholderText('Enter token symbol'), {
      target: { value: 'MOON' },
    });
    await settle(DEBOUNCE_MS);
    expect(probeState.readSymbolAvailable).toHaveBeenCalledWith('MOON');

    expect(screen.queryByText('Symbol is temporarily taken. Please try again later.')).toBeNull();
  });

  // previewRegistration mirrors registration's InvalidLength gate (.sol:115) and answers false for
  // an empty symbol — the byte-limit error owns that state, not the occupancy hint.
  it('never probes outside the contract length window', async () => {
    probeState.readSymbolAvailable.mockResolvedValue(false);
    const { container } = renderForm();
    fireEvent.change(screen.getByPlaceholderText('Enter token symbol'), {
      target: { value: 'M' },
    });
    await settle(DEBOUNCE_MS);
    expect(probeState.readSymbolAvailable).toHaveBeenCalledWith('M');
    probeState.readSymbolAvailable.mockClear();

    fireEvent.change(screen.getByPlaceholderText('Enter token symbol'), { target: { value: '' } });
    await settle(DEBOUNCE_MS * 2);

    expect(probeState.readSymbolAvailable).not.toHaveBeenCalled();
    expect(container.querySelector('#create-symbol')).toBeTruthy();
  });

  // Same guard, over-long end of the window: >31 bytes is InvalidLength territory that the
  // byte-limit error owns — the probe must not spend an RPC the derivation will discard.
  it('never probes an over-long symbol either', async () => {
    probeState.readSymbolAvailable.mockResolvedValue(false);
    const { container } = renderForm();
    fireEvent.change(screen.getByPlaceholderText('Enter token symbol'), {
      target: { value: 'M' },
    });
    await settle(DEBOUNCE_MS);
    expect(probeState.readSymbolAvailable).toHaveBeenCalledWith('M');
    probeState.readSymbolAvailable.mockClear();

    fireEvent.change(screen.getByPlaceholderText('Enter token symbol'), {
      target: { value: 'M'.repeat(32) },
    });
    await settle(DEBOUNCE_MS * 2);

    expect(probeState.readSymbolAvailable).not.toHaveBeenCalled();
    expect(container.querySelector('#create-symbol')).toBeTruthy();
  });

  // Per-candidate freshness: the moment the symbol moves, the previous candidate's verdict must
  // stop gating — a stale "taken" would pin the hint to an input the user already left.
  it('drops a stale verdict once the symbol moves and re-probes the new candidate', async () => {
    let resolveNext: (value: boolean | null) => void = () => undefined;
    probeState.readSymbolAvailable.mockImplementation((symbol: string) => {
      if (symbol === 'MOON') return Promise.resolve(false);
      return new Promise<boolean | null>((resolve) => {
        resolveNext = resolve;
      });
    });
    renderForm();

    fireEvent.change(screen.getByPlaceholderText('Enter token symbol'), {
      target: { value: 'MOON' },
    });
    await settle(DEBOUNCE_MS);
    expect(screen.getByText('Symbol is temporarily taken. Please try again later.')).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('Enter token symbol'), {
      target: { value: 'NOON' },
    });
    await settle(DEBOUNCE_MS);
    expect(probeState.readSymbolAvailable).toHaveBeenCalledWith('NOON');
    // NOON's probe is still pending, so the hint must be gone: MOON's verdict is stale.
    expect(screen.queryByText('Symbol is temporarily taken. Please try again later.')).toBeNull();

    // Only the fresh NOON verdict may bring the hint back.
    resolveNext(false);
    await settle();
    expect(screen.getByText('Symbol is temporarily taken. Please try again later.')).toBeTruthy();
  });
});

/** Advances both debounced effects (probe + fee quote) landing in one virtual window, so a late
 *  timer cannot consume a queued mock answer or break a "not called" assertion after the
 *  submit-time clear. */
async function settleEffects(symbol: string) {
  await settle(DEBOUNCE_MS);
  expect(probeState.readSymbolAvailable).toHaveBeenCalledWith(symbol);
  expect(probeState.quoteRegistrationFanOut).toHaveBeenCalled();
}

describe('submit-time re-probe (fail-closed gate)', () => {
  it('prices and sends nothing when the re-probe answers false', async () => {
    probeState.readSymbolAvailable.mockResolvedValueOnce(null); // debounced hint: unresolved
    probeState.readSymbolAvailable.mockResolvedValue(false); // submit-time re-probe: taken
    const { container } = renderForm();

    await fillForm(container, 'MOON');
    // Let the debounced probe and quote land first, so the submit read is unambiguously the
    // second call and no timer outlives the mock clear below.
    await settleEffects('MOON');

    probeState.quoteRegistrationFanOut.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Launch' }));

    // The form names the deterministic cause: an occupied block shows the symbolTaken copy at
    // the symbol field, not the generic transient-failure degrade copy.
    await settle();
    expect(screen.getByText('Symbol is temporarily taken. Please try again later.')).toBeTruthy();
    // The gate sits before the quote, so an occupied symbol is never priced...
    expect(probeState.quoteRegistrationFanOut).not.toHaveBeenCalled();
    // ...and never funds or broadcasts a transaction.
    expect(probeState.executeSession).not.toHaveBeenCalled();
  });

  it('proceeds to the quote when the re-probe answers true', async () => {
    probeState.readSymbolAvailable.mockResolvedValue(true);
    const { container } = renderForm();

    await fillForm(container, 'MOON');
    await settleEffects('MOON');

    probeState.quoteRegistrationFanOut.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Launch' }));

    await settle();
    expect(probeState.quoteRegistrationFanOut).toHaveBeenCalled();
    expect(screen.queryByText(/the request failed/i)).toBeNull();
  });

  it('lets an unreadable re-probe pass through to the quote', async () => {
    probeState.readSymbolAvailable.mockResolvedValueOnce(null); // debounced hint: unresolved
    probeState.readSymbolAvailable.mockResolvedValueOnce(null); // submit-time re-probe: unreadable
    const { container } = renderForm();

    await fillForm(container, 'MOON');
    await settleEffects('MOON');

    probeState.quoteRegistrationFanOut.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Launch' }));

    // The gate only blocks a definite `false`: null is an unresolved verdict, and tightening the
    // check to `!== true` would strand creation on every RPC hiccup. Drain the full submit chain
    // (executeSession is buildAndStart's last call) before asserting error-absence, so a
    // post-quote throw cannot dodge the snapshot check through a render race.
    await settle();
    expect(probeState.quoteRegistrationFanOut).toHaveBeenCalled();
    expect(probeState.executeSession).toHaveBeenCalled();
    expect(screen.queryByText(/the request failed/i)).toBeNull();
  });

  it('keeps the generic failure copy when the re-quote answers null', async () => {
    probeState.readSymbolAvailable.mockResolvedValue(true); // submit-time re-probe: free
    const { container } = renderForm();

    await fillForm(container, 'MOON');
    await settleEffects('MOON');

    // Clear the debounced fee-card quote so the null below can only reach buildAndStart's
    // submit-time re-quote.
    probeState.quoteRegistrationFanOut.mockClear();
    probeState.quoteRegistrationFanOut.mockResolvedValueOnce(null);
    fireEvent.click(screen.getByRole('button', { name: 'Launch' }));

    await settle();
    expect(screen.getByText(/the request failed/i)).toBeTruthy();
    expect(probeState.executeSession).not.toHaveBeenCalled();
  });

  it('ignores a second Launch while the first is preparing — and never cancels the first', async () => {
    // The alignment is a chain round trip: hold it open so the first launch sits mid-flight,
    // its button lit and busy instead of natively disabled (a second press reaches the handler).
    let release!: () => void;
    ensureState.ensure.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          release = () => resolve(true);
        }),
    );
    probeState.readSymbolAvailable.mockResolvedValue(true);
    const { container } = renderForm();

    await fillForm(container, 'MOON');
    await settleEffects('MOON');

    probeState.quoteRegistrationFanOut.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Launch' }));
    await settle();
    const launch = screen.getByRole('button', { name: /Launch/ });
    expect(launch.getAttribute('aria-busy')).toBe('true');
    expect(ensureState.ensure).toHaveBeenCalledTimes(1);

    // A second press and a second submit (the Enter path): neither starts a round nor — through
    // the handler's epoch bump — retires the one in flight.
    fireEvent.click(launch);
    fireEvent.submit(container.querySelector('form')!);
    await settle();
    expect(ensureState.ensure).toHaveBeenCalledTimes(1);

    release();
    await settle();
    // The first round ran through to its quote exactly once; had the second submit bumped the
    // resolve epoch, this round would have bailed before quoting anything.
    expect(probeState.quoteRegistrationFanOut).toHaveBeenCalledTimes(1);
    expect(probeState.executeSession).toHaveBeenCalledTimes(1);
  });
});

describe('communities disclosure validation', () => {
  it('reveals the collapsed Communities panel when Launch is blocked by an invalid link', async () => {
    const { container } = renderForm();

    await fillForm(container, 'MOON');
    const trigger = () => screen.getByRole('button', { name: /Communities/ });
    fireEvent.click(trigger());
    fireEvent.change(screen.getByPlaceholderText('Website URL'), {
      target: { value: 'http://x.com' },
    });
    fireEvent.click(trigger());

    const launch = screen.getByRole<HTMLButtonElement>('button', { name: 'Launch' });
    expect(launch.disabled).toBe(false);
    fireEvent.click(launch);
    await settle();

    expect(screen.getByText('Fix the highlighted community link before launching.')).toBeTruthy();
    expect(probeState.executeSession).not.toHaveBeenCalled();
  });
});

describe('re-launch after a failed round (stale resolve verdict hygiene)', () => {
  // The launch foot renders the unavailable slot unconditionally, so a new launch must show only
  // the current round's verdict: handleSubmit's clear (create-form.tsx, setResolveFailed(null)
  // before buildAndStart) plus the epoch bump retiring any in-flight round must let the second
  // launch run to completion instead of inheriting round one's failure.
  it('runs a fresh round end-to-end after an occupied block', async () => {
    probeState.readSymbolAvailable.mockResolvedValueOnce(null); // debounced hint: unresolved
    probeState.readSymbolAvailable.mockResolvedValue(false); // submit-time re-probe: taken
    const { container } = renderForm();

    await fillForm(container, 'MOON');
    await settleEffects('MOON');

    fireEvent.click(screen.getByRole('button', { name: 'Launch' }));
    await settle();
    expect(screen.getByText('Symbol is temporarily taken. Please try again later.')).toBeTruthy();

    // The occupied fail path also writes the probe verdict for the unchanged symbol, so
    // relaunching as-is would be blocked by the submit gate — retype a fresh candidate and let
    // its free verdict land before relaunching.
    probeState.readSymbolAvailable.mockResolvedValue(true);
    fireEvent.change(screen.getByPlaceholderText('Enter token symbol'), {
      target: { value: 'NOON' },
    });
    await settleEffects('NOON');
    expect(screen.queryByText('Symbol is temporarily taken. Please try again later.')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Launch' }));
    // The second launch drives the full chain: the stale occupied verdict neither gates nor
    // displays, and exactly one write (this round) is staged.
    await settle();
    expect(probeState.executeSession).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/the request failed/i)).toBeNull();
  });
});

describe('spoke-origin launch (governance chain without the hub)', () => {
  it('composes the quote from the server value and sends registerAtCenter', async () => {
    pageChain.pageChainId = 84532;
    probeState.readSymbolAvailable.mockResolvedValue(true);
    const { container } = renderSpokeForm();

    await fillForm(container, 'MOON');
    // Debounced hint rides the server action on this venue; one virtual window settles both
    // debounced legs so the call captured below is a complete one
    await settle(DEBOUNCE_MS);
    expect(hubState.availability).toHaveBeenCalledWith('MOON');
    expect(probeState.quoteSpokeRegisterFee).toHaveBeenCalled();

    // nativeDrop = 1.1 × the server-quoted hub fan-out fee (args: reader, registrar, param, drop)
    const [, registrar, , nativeDrop] = probeState.quoteSpokeRegisterFee.mock.calls[0];
    expect(String(registrar).toLowerCase()).toBe(SPOKE_REGISTRAR);
    expect(nativeDrop).toBe(8800000000000000n);

    fireEvent.click(screen.getByRole('button', { name: 'Launch' }));
    await settle();
    expect(probeState.executeSession).toHaveBeenCalled();

    const spec = probeState.executeSession.mock.calls[0][0] as {
      review: { functionName: string; targetContract: string };
      value: bigint;
      calls: readonly { callData: string }[];
    };
    expect(spec.review.functionName).toBe('registerAtCenter');
    expect(spec.review.targetContract?.toLowerCase()).toBe(SPOKE_REGISTRAR);
    // tx msg.value = the registrar quote (delivery fee + the native drop, one payment) × 11/10
    // — the signing-window headroom; the endpoint refunds the unused excess to the sender
    expect(spec.value).toBe(9900000000000000n);
    // the persisted logo url (R2) rides the payload as the registration uri; the contract only
    // enforces a non-empty length, and an https url is well inside the 512-byte budget
    expect(spec.calls.some((call) => call.callData.includes(toHex(LOGO_UPLOAD_URL).slice(2)))).toBe(
      true,
    );
    expect(screen.queryByText(/the request failed/i)).toBeNull();
  });

  it('fails closed on an occupied symbol without pricing the send', async () => {
    pageChain.pageChainId = 84532;
    hubState.availability.mockResolvedValue(false);
    const { container } = renderSpokeForm();

    await fillForm(container, 'MOON');
    await settle(DEBOUNCE_MS);
    expect(hubState.availability).toHaveBeenCalledWith('MOON');
    // The same window settles the debounced fee quote, so the clear below only excludes
    // submit-time calls
    expect(probeState.quoteSpokeRegisterFee).toHaveBeenCalled();

    probeState.quoteSpokeRegisterFee.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Launch' }));

    await settle();
    expect(screen.getByText('Symbol is temporarily taken. Please try again later.')).toBeTruthy();
    expect(probeState.quoteSpokeRegisterFee).not.toHaveBeenCalled();
    expect(probeState.executeSession).not.toHaveBeenCalled();
  });

  it('keeps the generic failure copy when the server-side value quote fails', async () => {
    pageChain.pageChainId = 84532;
    hubState.fanOutFee = null;
    const { container } = renderSpokeForm();

    await fillForm(container, 'MOON');
    await settle(DEBOUNCE_MS);
    expect(hubState.availability).toHaveBeenCalledWith('MOON');

    fireEvent.click(screen.getByRole('button', { name: 'Launch' }));

    await settle();
    expect(screen.getByText(/the request failed/i)).toBeTruthy();
    expect(probeState.executeSession).not.toHaveBeenCalled();
  });

  it('hides the fee block when a spoke re-quote becomes unavailable', async () => {
    pageChain.pageChainId = 84532;
    const { container } = renderSpokeForm();

    await settle(DEBOUNCE_MS);
    expect(container.querySelector('.create-fee')).toBeTruthy();

    hubState.fanOutFee = null;
    fireEvent.change(screen.getByPlaceholderText('Enter token name…'), {
      target: { value: 'Moon Verse' },
    });
    await settle(DEBOUNCE_MS);

    expect(container.querySelector('.create-fee')).toBeNull();
  });
});

describe('launch gate (disabled state mirrors the handler guard)', () => {
  it('keeps Launch disabled for a harness wallet (prototype baseline)', async () => {
    centerState.source = 'harness';
    probeState.readSymbolAvailable.mockResolvedValue(true);
    const { container } = renderForm();

    await fillForm(container, 'MOON');
    await settle(DEBOUNCE_MS);

    expect((screen.getByRole('button', { name: 'Launch' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.submit(container.querySelector('#create-form') as HTMLFormElement);
    await settle();
    expect(probeState.executeSession).not.toHaveBeenCalled();
    expect(ensureState.ensure).not.toHaveBeenCalled();
  });

  it('arms Launch for a real connected wallet — the wallet chain no longer gates it', async () => {
    const { container } = renderForm();

    await fillForm(container, 'MOON');

    expect((screen.getByRole('button', { name: 'Launch' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    // The submit-time alignment is silent: the wallet follows the submit chain through
    // ensureExecutionChain, and no in-place switch CTA replaces the Launch button.
    expect(screen.queryByRole('button', { name: /switch/i })).toBeNull();
  });

  it('shows the foot failure line when submission-time wallet alignment fails', async () => {
    ensureState.ensure.mockResolvedValueOnce(false);
    probeState.readSymbolAvailable.mockResolvedValue(true);
    const { container } = renderForm();

    await fillForm(container, 'MOON');
    await settleEffects('MOON');

    probeState.quoteRegistrationFanOut.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Launch' }));
    await settle();

    expect(ensureState.ensure).toHaveBeenCalledTimes(1);
    expect(probeState.quoteRegistrationFanOut).not.toHaveBeenCalled();
    expect(probeState.executeSession).not.toHaveBeenCalled();
    expect(screen.getByText('The request failed. Retry here.')).toBeTruthy();
  });
});

// The governance chain is only `omnichainIds[0]` (the YieldVault/Governor venue); neither
// `registration()` nor `registerAtCenter()` constrains the origin chain. The submit chain
// follows the PAGE chain when its deployment table carries a venue, and the wallet is
// aligned silently at submission (useEnsureExecutionChain) — no switch prompt.
describe('cross-chain launch (submit chain follows the page chain)', () => {
  // deployments/testnet/11155111.json MemeverseRegistrationCenter — the real hub table the venue branch reads
  const CENTER = (
    JSON.parse(
      readFileSync(
        path.resolve(
          path.dirname(fileURLToPath(import.meta.url)),
          '../../deployments/testnet/11155111.json',
        ),
        'utf8',
      ),
    ).contracts as Record<string, string>
  ).MemeverseRegistrationCenter;
  const HUB_CHAIN: ChainInfo = {
    chainId: GOV_CHAIN_ID,
    name: 'Base Sepolia',
    env: 'testnet',
    nativeSymbol: 'ETH',
    sourceRef: 'test',
  };

  function renderTwoChainForm(chainOrder: ChainInfo[]) {
    return render(
      createElement(CreateForm, {
        locale: 'en' as Locale,
        assets: ASSETS,
        chains: chainOrder,
        walletChains: chainOrder,
        config: CONFIG,
        occupiedSymbols: [],
      }),
    );
  }

  it('submits through the spoke registrar while the page chain is the spoke', async () => {
    // Governance chain = the first option (Ethereum Sepolia, hub); the page chain (the submit
    // target) is Base Sepolia — its deployment table carries the registrar venue.
    pageChain.pageChainId = 84532;
    probeState.readSymbolAvailable.mockResolvedValue(true);
    const { container } = renderTwoChainForm([HUB_CHAIN, SPOKE_CHAINS[0]!]);

    await fillForm(container, 'MOON');
    await settle(DEBOUNCE_MS);
    expect(hubState.availability).toHaveBeenCalledWith('MOON');
    expect(probeState.quoteSpokeRegisterFee).toHaveBeenCalled();

    const launch = screen.getByRole('button', { name: 'Launch' }) as HTMLButtonElement;
    expect(launch.disabled).toBe(false);
    fireEvent.click(launch);
    await settle();
    expect(probeState.executeSession).toHaveBeenCalled();
    // The wallet silently aligned onto the page/submit chain before staging the send.
    expect(ensureState.ensure).toHaveBeenCalledWith(84532);

    const spec = probeState.executeSession.mock.calls[0]![0] as {
      review: { functionName: string; targetContract: string; chainId: number };
      expectedChainId: number;
    };
    expect(spec.review.functionName).toBe('registerAtCenter');
    expect(spec.review.targetContract?.toLowerCase()).toBe(SPOKE_REGISTRAR);
    expect(spec.review.chainId).toBe(84532);
    expect(spec.expectedChainId).toBe(84532);
  });

  it('submits hub-direct while the page chain is the hub and the governance chain is a spoke', async () => {
    // Governance chain = the first option (Base Sepolia); the page chain is the hub — its
    // deployment table carries the registration center venue.
    pageChain.pageChainId = GOV_CHAIN_ID;
    probeState.readSymbolAvailable.mockResolvedValue(true);
    const { container } = renderTwoChainForm([SPOKE_CHAINS[0]!, HUB_CHAIN]);

    await fillForm(container, 'MOON');
    await settle(DEBOUNCE_MS);
    expect(probeState.readSymbolAvailable).toHaveBeenCalled();

    const launch = screen.getByRole('button', { name: 'Launch' }) as HTMLButtonElement;
    expect(launch.disabled).toBe(false);
    fireEvent.click(launch);
    await settle();
    expect(probeState.executeSession).toHaveBeenCalled();
    expect(ensureState.ensure).toHaveBeenCalledWith(GOV_CHAIN_ID);

    const spec = probeState.executeSession.mock.calls[0]![0] as {
      review: { functionName: string; targetContract: string; chainId: number };
      expectedChainId: number;
      value: bigint;
    };
    expect(spec.review.functionName).toBe('registration');
    expect(spec.review.targetContract).toBe(CENTER);
    expect(spec.review.chainId).toBe(GOV_CHAIN_ID);
    expect(spec.expectedChainId).toBe(GOV_CHAIN_ID);
    // msg.value = the page-chain quoteSend total (mock: 1n) — the hub fan-out cost as quoted
    // on the submit chain, never the spoke-side server quote
    expect(spec.value).toBe(1n);
  });
});

describe('logo crop pipeline (input floors, dialog handoff)', () => {
  const pickLogo = (container: HTMLElement) =>
    fireEvent.change(container.querySelector('#create-logo') as HTMLInputElement, {
      target: {
        files: [new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' })],
      },
    });

  it('rejects a pick below the 96px floor with the field error and no crop station', async () => {
    decodedLogoSize = { width: 1, height: 512 };
    const { container } = renderForm();

    pickLogo(container);

    await settle();
    expect(screen.getByText('That image is under 96×96px. Choose a larger one.')).toBeTruthy();
    expect(container.querySelector('.create-logo__box img')).toBeNull();
    expect(screen.queryByText('Adjust Image')).toBeNull();
  });

  it('maps undecodable bytes to the bad-type error', async () => {
    decodedLogoSize = null;
    const { container } = renderForm();

    pickLogo(container);

    await settle();
    expect(screen.getByText('Use a PNG, JPG, or WebP image.')).toBeTruthy();
    expect(screen.queryByText('Adjust Image')).toBeNull();
  });

  it('rejects a non-whitelisted MIME type without decoding or opening the crop station', async () => {
    const { container } = renderForm();

    fireEvent.change(container.querySelector('#create-logo') as HTMLInputElement, {
      target: {
        files: [new File([new Uint8Array([1, 2, 3])], 'logo.gif', { type: 'image/gif' })],
      },
    });

    await settle();
    expect(screen.getByText('Use a PNG, JPG, or WebP image.')).toBeTruthy();
    expect(screen.queryByText('Adjust Image')).toBeNull();
    expect(container.querySelector('.create-logo__box img')).toBeNull();
  });

  it('rejects a pick over the 10 MB input ceiling before any decode', async () => {
    const { container } = renderForm();

    fireEvent.change(container.querySelector('#create-logo') as HTMLInputElement, {
      target: {
        files: [new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' })],
      },
    });

    await settle();
    expect(screen.getByText('That image is over 10 MB. Choose a smaller one.')).toBeTruthy();
    expect(screen.queryByText('Adjust Image')).toBeNull();
    expect(container.querySelector('.create-logo__box img')).toBeNull();
  });

  it('maps a double encode failure to its own field error, not the bad-type copy', async () => {
    logoEncodeOk = false;
    const { container } = renderForm();

    fireEvent.change(container.querySelector('#create-logo') as HTMLInputElement, {
      target: {
        files: [new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' })],
      },
    });
    await settle();
    expect(screen.getByText('Adjust Image')).toBeTruthy();
    cropperState.latest!.onCropComplete({}, { x: 0, y: 0, width: 512, height: 512 });
    await settle();
    expect((screen.getByRole('button', { name: 'Confirm' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await settle();
    expect(screen.getByText('That image could not be processed. Try again.')).toBeTruthy();
    expect(screen.queryByText('Adjust Image')).toBeNull();
    expect(container.querySelector('.create-logo__box img')).toBeNull();
  });

  it('opens the crop station for a passing pick and accepts the confirmed crop', async () => {
    const { container } = renderForm();

    pickLogo(container);

    await settle();
    expect(screen.getByText('Adjust Image')).toBeTruthy();
    cropperState.latest!.onCropComplete({}, { x: 10, y: 20, width: 480, height: 480 });
    // Same enabled-flush wait as fillForm: the callback lands outside act
    await settle();
    expect((screen.getByRole('button', { name: 'Confirm' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await settle();
    expect(container.querySelector('.create-logo__box img')).toBeTruthy();
    expect(screen.queryByText('Adjust Image')).toBeNull();
    // The one coordinate seam between the cropper and the output canvas: the confirmed rect
    // passes through in source-pixel space, the destination window is the fixed 512² square
    expect(drawImageMock).toHaveBeenCalledWith(
      expect.objectContaining({ width: 512, height: 512 }),
      10,
      20,
      480,
      480,
      0,
      0,
      512,
      512,
    );
  });

  it('returns without a preview when the crop is discarded via the head close button', async () => {
    const { container } = renderForm();

    pickLogo(container);
    await settle();
    expect(screen.getByText('Adjust Image')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    await settle();
    expect(screen.queryByText('Adjust Image')).toBeNull();
    expect(container.querySelector('.create-logo__box img')).toBeNull();
  });

  it('mints exactly one output blob URL per accepted crop under StrictMode', async () => {
    const { container } = render(
      createElement(
        StrictMode,
        null,
        createElement(CreateForm, {
          locale: 'en' as Locale,
          assets: ASSETS,
          chains: CHAINS,
          walletChains: CHAINS,
          config: CONFIG,
          occupiedSymbols: [],
        }),
      ),
    );

    pickLogo(container);
    await settle();
    expect(screen.getByText('Adjust Image')).toBeTruthy();
    cropperState.latest!.onCropComplete({}, { x: 0, y: 0, width: 512, height: 512 });
    await settle();
    expect((screen.getByRole('button', { name: 'Confirm' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await settle();

    // 1 URL for the crop station's source preview + 1 URL for the accepted crop output.
    expect(createdLogoUrls).toHaveLength(2);
    // The dropped URL must not leak: every created URL is either rendered or revoked.
    const renderedSrc = container.querySelector('.create-logo__box img')?.getAttribute('src');
    for (const url of createdLogoUrls) {
      expect(url === renderedSrc || revokedLogoUrls.includes(url), `leaked ${url}`).toBe(true);
    }
  });

  it('keeps LogoCropDialog and react-easy-crop out of static value imports in create-form.tsx', () => {
    const sourcePath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../components/create/create-form.tsx',
    );
    const sourceText = readFileSync(sourcePath, 'utf8');
    const sourceFile = ts.createSourceFile('create-form.tsx', sourceText, ts.ScriptTarget.Latest);
    const staticValueImports: string[] = [];

    ts.forEachChild(sourceFile, (node) => {
      if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) return;
      const clause = node.importClause;
      if (clause?.isTypeOnly) return;
      const bindings = clause?.namedBindings;
      if (
        bindings &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length > 0 &&
        bindings.elements.every((el) => el.isTypeOnly) &&
        !clause?.name
      ) {
        return;
      }
      staticValueImports.push(node.moduleSpecifier.text);
    });

    expect(staticValueImports).not.toContain('./logo-crop-dialog');
    expect(staticValueImports).not.toContain('react-easy-crop');
    expect(sourceText).toMatch(/dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\/logo-crop-dialog['"]\)/);
  });
});

describe('logo upload gate (Launch parked until the persisted uri lands)', () => {
  const launchButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Launch' });

  it('disables Launch while the upload is in flight and unlocks when the uri lands', async () => {
    let release!: () => void;
    uploadGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { container } = renderForm();

    await fillForm(container, 'MOON');
    expect(container.querySelector('.create-logo__status')).toBeTruthy();
    expect(launchButton().disabled).toBe(true);

    release();
    await settle();
    expect(container.querySelector('.create-logo__status')).toBeNull();
    expect(launchButton().disabled).toBe(false);
  });

  it('keeps Launch disabled on a failed upload until the retry succeeds', async () => {
    uploadStatus = 503;
    const { container } = renderForm();

    await fillForm(container, 'MOON');
    expect(screen.getByText('Logo upload failed. Try again.')).toBeTruthy();
    expect(launchButton().disabled).toBe(true);

    uploadStatus = 200;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await settle();
    expect(launchButton().disabled).toBe(false);
  });
});
