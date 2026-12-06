// 点击链路契约（docs/engineering/performance.md）：写会话按「确认到的实链」缓存，并且每次调用都先确认链——
// 提交前的对齐刚确认过就复用它的结论（对齐交接），否则现探；探链是错链闸门（缓存的 chainId 在钱包内切链
// 后会失真），也是点击链路上唯一不可避免的往返。确认到链之后元组/精度/部署表零往返。失败不缓存，
// 缓存键永远等于数据来源链。
import { describe, expect, it, vi } from 'vitest';
import type { Hex } from 'viem';

import type { VerseSession } from '../../lib/web3/execution-reads';
import {
  ALIGNED_HAND_OFF_TTL_MS,
  getTokenDecimals,
  getVerseSession,
  handOffAlignedChain,
  invalidateUndeployedVerseSession,
  prefetchVerseSession,
  primeTokenDecimals,
  probeVerseChain,
  VerseChainError,
} from '../../components/global/write-session';

const EOA = '0x1111111111111111111111111111111111111111' as Hex;
const UASSET = '0x2222222222222222222222222222222222222222' as Hex;
const TOKEN = '0x3333333333333333333333333333333333333333' as Hex;
const ZERO = '0x0000000000000000000000000000000000000000' as Hex;

const BSC = 97;
const BASE = 84532;

/** Provider stub answering a fixed live chain; records every request it receives. */
function providerOn(chainId: number, methods?: string[]) {
  return {
    request: async ({ method }: { method: string }) => {
      methods?.push(method);
      if (method === 'eth_chainId') return `0x${chainId.toString(16)}`;
      throw new Error(`unexpected ${method}`);
    },
  };
}

function sessionOf(chainId = BSC): VerseSession {
  return {
    client: {} as VerseSession['client'],
    reader: { read: async () => 18n },
    contracts: {},
    verse: {
      uAsset: UASSET,
      memecoin: TOKEN,
      pol: TOKEN,
      yieldVault: TOKEN,
      governor: TOKEN,
    },
    kernel: TOKEN,
    hook: TOKEN,
    launcher: TOKEN,
    eoa: EOA,
    chain: {} as VerseSession['chain'],
    chainId,
    manifestVersion: 'test',
  };
}

function input(provider: ReturnType<typeof providerOn>, eoa: Hex = EOA, verseId = 21n) {
  return { provider, chains: [BSC], eoa, verseId };
}

/** A launch-shaped session: zero governance addresses before `changeStage`, real ones after. */
function sessionWithGovernance(governance: Hex, chainId = BSC): VerseSession {
  const base = sessionOf(chainId);
  return { ...base, verse: { ...base.verse, yieldVault: governance, governor: governance } };
}

describe('probeVerseChain: the only chain truth on the click path', () => {
  it('returns the provider chain when it is one this write may execute on', async () => {
    await expect(probeVerseChain(providerOn(BASE), [BSC, BASE])).resolves.toBe(BASE);
  });

  it('refuses a chain outside the allowed set', async () => {
    await expect(probeVerseChain(providerOn(BASE), [BSC])).rejects.toBeInstanceOf(VerseChainError);
  });
});

describe('getVerseSession: static half resolves once per landed chain', () => {
  it('merges concurrent resolves (two dialogs opening together probe once)', async () => {
    const methods: string[] = [];
    const provider = providerOn(BSC, methods);
    let calls = 0;
    const resolve = async () => {
      calls += 1;
      return sessionOf();
    };
    const [first, second] = await Promise.all([
      getVerseSession(input(provider, EOA, 22n), resolve),
      getVerseSession(input(provider, EOA, 22n), resolve),
    ]);
    expect(calls).toBe(1);
    expect(first).toBe(second);
    expect(first.uAssetDecimals).toBe(18);
    expect(methods).toEqual(['eth_chainId']);
  });

  it('does not merge concurrent resolves across a provider re-registration', async () => {
    // A re-registered provider is a new connection: its request identity must not be
    // served the old connection's in-flight promise (its reader binds the stale request).
    const methods: string[] = [];
    const oldProvider = providerOn(BSC, methods);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const resolve = async () => {
      calls += 1;
      await gate;
      return sessionOf();
    };
    const verseId = 221n;
    const stale = getVerseSession(input(oldProvider, EOA, verseId), resolve);
    const newProvider = providerOn(BSC, methods);
    const fresh = getVerseSession(input(newProvider, EOA, verseId), resolve);
    release();
    const [staleSession, freshSession] = await Promise.all([stale, fresh]);
    expect(calls).toBe(2);
    expect(freshSession).not.toBe(staleSession);
  });

  it('a warm session costs exactly one probe and no static read', async () => {
    const methods: string[] = [];
    const provider = providerOn(BSC, methods);
    let calls = 0;
    const resolve = async () => {
      calls += 1;
      return sessionOf();
    };
    await getVerseSession(input(provider, EOA, 23n), resolve);
    methods.length = 0;
    await getVerseSession(input(provider, EOA, 23n), resolve);
    // the probe is repeated on purpose: it is the gate that notices a wallet switch
    expect(methods).toEqual(['eth_chainId']);
    expect(calls).toBe(1);
  });

  it('keys the entry by the probed chain, not by the requested set', async () => {
    const provider = providerOn(BASE);
    const session = await getVerseSession(
      { provider, chains: [BSC, BASE], eoa: EOA, verseId: 24n },
      async () => sessionOf(BASE),
    );
    expect(session.chainId).toBe(BASE);
  });

  it('keeps accounts apart (an account switch must not reuse the other session)', async () => {
    let calls = 0;
    const resolve = async () => {
      calls += 1;
      return sessionOf();
    };
    const provider = providerOn(BSC);
    await getVerseSession(input(provider, EOA, 25n), resolve);
    await getVerseSession(
      input(provider, '0x9999999999999999999999999999999999999999' as Hex, 25n),
      resolve,
    );
    expect(calls).toBe(2);
  });

  it('never caches a failed resolve (one transient RPC error must not kill the dialog)', async () => {
    const provider = providerOn(BSC);
    await expect(
      getVerseSession(input(provider, EOA, 26n), async () => {
        throw new Error('rpc down');
      }),
    ).rejects.toThrow('rpc down');
    const session = await getVerseSession(input(provider, EOA, 26n), async () => sessionOf());
    expect(session.uAssetDecimals).toBe(18);
  });

  it('refuses a wallet on another chain and caches nothing', async () => {
    const provider = providerOn(BASE);
    let calls = 0;
    const resolve = async () => {
      calls += 1;
      return sessionOf();
    };
    await expect(
      getVerseSession({ provider, chains: [BSC], eoa: EOA, verseId: 27n }, resolve),
    ).rejects.toBeInstanceOf(VerseChainError);
    await expect(
      getVerseSession({ provider, chains: [BSC], eoa: EOA, verseId: 27n }, resolve),
    ).rejects.toBeInstanceOf(VerseChainError);
    expect(calls).toBe(0);
  });
});

describe('prefetchVerseSession: eagerness never surfaces as an error', () => {
  it('swallows a failed warm-up (the click path retries and shows the degrade copy)', () => {
    expect(() =>
      prefetchVerseSession({
        provider: {
          request: async () => Promise.reject(new Error('no provider')),
        },
        chains: [BSC],
        eoa: EOA,
        verseId: 28n,
      }),
    ).not.toThrow();
  });
});

describe('getTokenDecimals: ERC20 precision is a deployment constant', () => {
  it('reads each chain+token once', async () => {
    let calls = 0;
    const reader = {
      read: async () => {
        calls += 1;
        return 6n;
      },
    };
    await expect(getTokenDecimals(reader, 97, TOKEN)).resolves.toBe(6);
    await expect(getTokenDecimals(reader, 97, TOKEN)).resolves.toBe(6);
    expect(calls).toBe(1);
  });

  it('retries after a failed read instead of caching the failure', async () => {
    const reader = {
      read: async () => {
        throw new Error('decode');
      },
    };
    const other = '0x4444444444444444444444444444444444444444' as Hex;
    await expect(getTokenDecimals(reader, 97, other)).rejects.toThrow('decode');
    const healthy = { read: async () => 18n };
    await expect(getTokenDecimals(healthy, 97, other)).resolves.toBe(18);
  });
});

describe('primeTokenDecimals: a value another channel already read seeds the cache', () => {
  it('serves a primed value to the next caller without a read', async () => {
    let calls = 0;
    const reader = {
      read: async () => {
        calls += 1;
        return 6n;
      },
    };
    const token = '0x7777777777777777777777777777777777777777' as Hex;
    primeTokenDecimals(97, token, 6);
    await expect(getTokenDecimals(reader, 97, token)).resolves.toBe(6);
    expect(calls).toBe(0);
  });

  it('leaves an entry already in flight alone: its own caller settles on its own read', async () => {
    let release: (value: bigint) => void = () => undefined;
    const walletReader = {
      read: () =>
        new Promise<bigint>((resolve) => {
          release = resolve;
        }),
    };
    const token = '0x6666666666666666666666666666666666666666' as Hex;
    const inFlight = getTokenDecimals(walletReader, 97, token);
    primeTokenDecimals(97, token, 18);
    release(6n);
    await expect(inFlight).resolves.toBe(6);
    // The settled wallet read holds the slot: a later caller reuses it.
    await expect(getTokenDecimals({ read: async () => 0n }, 97, token)).resolves.toBe(6);
  });
});

describe('aligned-chain hand-off: one chain probe per click', () => {
  // The submit-time alignment (use-execution-chain.ts) reads the live chain and only then
  // hands the write to getVerseSession. That second probe was the same read a moment later.
  it('skips the session probe right after an alignment confirmed the chain on this provider', async () => {
    const methods: string[] = [];
    const provider = providerOn(BSC, methods);
    await getVerseSession(input(provider, EOA, 41n), async () => sessionOf());
    methods.length = 0;

    handOffAlignedChain(provider, BSC);
    const session = await getVerseSession(input(provider, EOA, 41n), async () => sessionOf());

    expect(session.chainId).toBe(BSC);
    expect(methods).toEqual([]);
  });

  it('is spent by the first session read: a later read without a fresh alignment probes again', async () => {
    const methods: string[] = [];
    const provider = providerOn(BSC, methods);
    await getVerseSession(input(provider, EOA, 42n), async () => sessionOf());
    handOffAlignedChain(provider, BSC);
    await getVerseSession(input(provider, EOA, 42n), async () => sessionOf());
    methods.length = 0;

    await getVerseSession(input(provider, EOA, 42n), async () => sessionOf());

    expect(methods).toEqual(['eth_chainId']);
  });

  it('refuses a write whose allowed set does not contain the handed-off chain', async () => {
    const provider = providerOn(BSC);
    handOffAlignedChain(provider, BSC);
    await expect(
      getVerseSession({ provider, chains: [BASE], eoa: EOA, verseId: 43n }, async () =>
        sessionOf(),
      ),
    ).rejects.toBeInstanceOf(VerseChainError);
  });

  it('does not cross providers: a re-registered provider probes for itself', async () => {
    const methods: string[] = [];
    const oldProvider = providerOn(BSC, methods);
    const newProvider = providerOn(BSC, methods);
    handOffAlignedChain(oldProvider, BSC);
    await getVerseSession(input(newProvider, EOA, 44n), async () => sessionOf());
    expect(methods).toEqual(['eth_chainId']);
  });

  it('is dropped once it is older than the click that produced it', async () => {
    // An entry that never aligns (the participation claim dialog opens and resolves on its
    // own) must not inherit an "aligned" verdict from some earlier click on another dialog.
    const methods: string[] = [];
    const provider = providerOn(BSC, methods);
    const now = vi.spyOn(performance, 'now');
    try {
      now.mockReturnValue(1_000);
      handOffAlignedChain(provider, BSC);
      now.mockReturnValue(1_000 + ALIGNED_HAND_OFF_TTL_MS + 1);
      await getVerseSession(input(provider, EOA, 45n), async () => sessionOf());
    } finally {
      now.mockRestore();
    }
    expect(methods).toEqual(['eth_chainId']);
  });

  it('is never used by a warm-up: a warm-up probes for itself', async () => {
    // A warm-up runs at dialog open with no alignment of its own. A hand-off some other
    // entry left behind (Bridge, CDP, USR never consume theirs) must not let it skip the
    // wrong-chain gate — a skipped probe there would cache a session read on another chain.
    const methods: string[] = [];
    const provider = providerOn(BSC, methods);
    await getVerseSession(input(provider, EOA, 46n), async () => sessionOf());
    methods.length = 0;

    handOffAlignedChain(provider, BSC);
    prefetchVerseSession(input(provider, EOA, 46n));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(methods).toEqual(['eth_chainId']);
  });

  it('stays in place for the aligned call when a caller that never aligns opts out', async () => {
    const methods: string[] = [];
    const provider = providerOn(BSC, methods);
    await getVerseSession(input(provider, EOA, 47n), async () => sessionOf());
    methods.length = 0;
    handOffAlignedChain(provider, BSC);

    await getVerseSession(input(provider, EOA, 47n), async () => sessionOf(), {
      useAlignedHandOff: false,
    });
    // The opted-out call probed for itself…
    expect(methods).toEqual(['eth_chainId']);

    await getVerseSession(input(provider, EOA, 47n), async () => sessionOf());
    // …and did not spend the hand-off the aligned call is about to use.
    expect(methods).toEqual(['eth_chainId']);
  });

  it('lands the session uAsset decimals in the same chain+token cache', async () => {
    // The session reads its uAsset decimals once; a dialog's later getTokenDecimals for that
    // token must be a cache hit, not a second read. A token no earlier case touched.
    let reads = 0;
    const session = sessionOf();
    const freshUAsset = '0x5555555555555555555555555555555555555555' as Hex;
    session.verse = { ...session.verse, uAsset: freshUAsset };
    session.reader = {
      read: async () => {
        reads += 1;
        return 18n;
      },
    };
    await getVerseSession(input(providerOn(BSC), EOA, 48n), async () => session);
    await getTokenDecimals(session.reader, BSC, freshUAsset);
    expect(reads).toBe(1);
  });
});

describe('stage advance invalidates the warm session', () => {
  it('re-reads a session warmed before launch once the advance write invalidates it', async () => {
    // getMemeverseByVerseId answers zero yieldVault/governor until changeStage deploys them
    // (MemeverseLaunchImpl.sol:333-337); the warmed entry must not outlive that write.
    const provider = providerOn(BSC);
    let launched = false;
    let calls = 0;
    const resolve = async () => {
      calls += 1;
      return sessionWithGovernance(launched ? TOKEN : ZERO);
    };

    const before = await getVerseSession(input(provider, EOA, 51n), resolve);
    expect(before.verse.yieldVault).toBe(ZERO);

    launched = true;
    invalidateUndeployedVerseSession(51n);
    const after = await getVerseSession(input(provider, EOA, 51n), resolve);

    expect(after.verse.yieldVault).toBe(TOKEN);
    expect(calls).toBe(2);
  });

  it('keeps other verses warm: the drop is verse-scoped', async () => {
    const provider = providerOn(BSC);
    const calls = new Map<string, number>();
    const resolveFor = (verseId: string) => async () => {
      calls.set(verseId, (calls.get(verseId) ?? 0) + 1);
      return sessionWithGovernance(ZERO);
    };

    await getVerseSession(input(provider, EOA, 52n), resolveFor('52'));
    await getVerseSession(input(provider, EOA, 53n), resolveFor('53'));
    invalidateUndeployedVerseSession(52n);
    await getVerseSession(input(provider, EOA, 52n), resolveFor('52'));
    await getVerseSession(input(provider, EOA, 53n), resolveFor('53'));

    expect(calls.get('52')).toBe(2);
    expect(calls.get('53')).toBe(1);
  });

  it('drops the in-flight resolve so a click after the write does not join the pre-launch read', async () => {
    // The prewarm is still in flight when the advance confirms: its result must neither be
    // handed to the post-write click nor land in the cache after the invalidation.
    const provider = providerOn(BSC);
    let release!: () => void;
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    let calls = 0;
    const resolve = async () => {
      calls += 1;
      const mine = calls;
      await gate;
      return sessionWithGovernance(mine === 1 ? ZERO : TOKEN);
    };

    const stale = getVerseSession(input(provider, EOA, 54n), resolve);
    invalidateUndeployedVerseSession(54n);
    const fresh = getVerseSession(input(provider, EOA, 54n), resolve);
    release();
    const [staleSession, freshSession] = await Promise.all([stale, fresh]);

    expect(calls).toBe(2);
    expect(staleSession.verse.yieldVault).toBe(ZERO);
    expect(freshSession.verse.yieldVault).toBe(TOKEN);
  });

  it('keeps a deployed session warm: its addresses are final after the one-shot deployment', async () => {
    // Stage signals can repeat (locked → unlocked, a late refresh); a complete session must
    // not be dropped by them or every click after a transition pays a fresh tuple read.
    const provider = providerOn(BSC);
    let calls = 0;
    const resolve = async () => {
      calls += 1;
      return sessionWithGovernance(TOKEN);
    };

    await getVerseSession(input(provider, EOA, 55n), resolve);
    invalidateUndeployedVerseSession(55n);
    const again = await getVerseSession(input(provider, EOA, 55n), resolve);

    expect(again.verse.yieldVault).toBe(TOKEN);
    expect(calls).toBe(1);
  });
});
