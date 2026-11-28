// 在途合并必须按「实链」对齐（docs/engineering/performance.md · 点击链路 RPC 预算）。
// 预热在钱包当时的链 S 起飞后，用户在钱包内切到页面链 P（或钱包本来就停在兄弟链），点击与
// 预热允许集相同（claim-center 的 execChains）就会合并进那次按 S 解析的在途 promise：
// 点击拿到 reader 绑定 S 的会话——读数落在 S；spec 的 expectedChainId 若取 session.chainId
// （claim-center 的 LP 分支，claim-center.tsx:948），钱包实链却是 P，runDirect（tx-executor.ts:347）
// 与 prepareType4（type4-pipeline.ts:194）的链闸门拒绝，5792 的 wallet_sendCalls 则带着 S 的
// chainId 去执行（eip5792.ts:51）。
//
// 这里钉住两条契约：链不同绝不合并；链相同仍合并（预热的一次探测 + 一次解析收益不丢）。
// 预热的调用形状 = getVerseSession(..., { useAlignedHandOff: false })。
import { describe, expect, it } from 'vitest';
import type { Hex } from 'viem';

import type { VerseSession } from '../../components/global/execution-reads';
import {
  getVerseSession,
  handOffAlignedChain,
  invalidateUndeployedVerseSession,
} from '../../components/global/write-session';

const EOA = '0x1111111111111111111111111111111111111111' as Hex;
const TOKEN = '0x2222222222222222222222222222222222222222' as Hex;

/** 页面渲染链：点击的对齐目标（也是 click-time 现读的结论）。 */
const PAGE = 11155111;
/** 预热起飞时钱包所在的兄弟落地链，同样在点击的允许集内。 */
const SIBLING = 421614;

function sessionOf(chainId: number, marker = 'test'): VerseSession {
  return {
    client: {} as VerseSession['client'],
    reader: { read: async () => 18n },
    contracts: {},
    verse: {
      uAsset: TOKEN,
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
    manifestVersion: marker,
  };
}

/** Provider answering `eth_chainId` from mutable state and counting the probes it served. */
function providerStartingOn(chainId: number) {
  const state = { chainId, probes: 0 };
  const provider = {
    request: async ({ method }: { method: string }) => {
      if (method !== 'eth_chainId') throw new Error(`unexpected ${method}`);
      state.probes += 1;
      return `0x${state.chainId.toString(16)}`;
    },
  };
  return { provider, state };
}

/**
 * Session resolver that stays in flight until `release()`: the first call is the warm-up, and
 * the test needs the click to arrive strictly inside that window.
 */
function gatedResolver() {
  const calls: number[] = [];
  let release!: () => void;
  let noteStarted!: (chainId: number) => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const firstResolveStarted = new Promise<number>((resolve) => {
    noteStarted = resolve;
  });
  const resolve = async (input: { chainId: number }): Promise<VerseSession> => {
    calls.push(input.chainId);
    noteStarted(input.chainId);
    await gate;
    return sessionOf(input.chainId);
  };
  return { resolve, release, firstResolveStarted, calls };
}

describe('in-flight session merge is scoped by the live chain, not the allow-set', () => {
  it('does not hand a click a session the warm-up resolved on another allowed chain', async () => {
    // 点击与预热允许集相同、provider 相同；在途解析按实链记账，点击只拿到按 PAGE 解析的
    // 会话，尽管预热那次解析仍在飞、reader 绑定的是 SIBLING。
    const { provider, state } = providerStartingOn(SIBLING);
    const { resolve, release, firstResolveStarted, calls } = gatedResolver();
    const verseId = 901n;
    const chains = [SIBLING, PAGE]; // execChains 的排序形状：升序
    const input = { provider, chains, eoa: EOA, verseId };

    const warmUp = getVerseSession(input, resolve, { useAlignedHandOff: false });
    await firstResolveStarted; // 预热已探到 SIBLING，元组/精度读仍在途
    expect(state.probes).toBe(1);

    // 点击：对齐的现读（hand-off）确认钱包在页面链 PAGE 上；允许集与预热相同。
    state.chainId = PAGE;
    handOffAlignedChain(provider, PAGE);
    const click = getVerseSession(input, resolve);
    release();

    const [warmSession, clickSession] = await Promise.all([warmUp, click]);
    expect(warmSession.chainId).toBe(SIBLING);
    // 关键断言：点击只能拿到按 PAGE 解析的会话，不能继承预热探到的 SIBLING。
    expect(clickSession.chainId).toBe(PAGE);
    // 按 PAGE 的会话只能由点击自己解析：预热那次解析的 reader 绑定 SIBLING。
    expect(calls).toContain(PAGE);
  });

  it('still merges into a warm-up that probed the very chain the click was aligned to', async () => {
    // 保住收益方向：预热探到的链与点击的实链一致时，点击合并进预热那次解析——不多探一次、
    // 不重复读元组与精度（点击链路上这两读就是几百毫秒）。
    const { provider, state } = providerStartingOn(PAGE);
    const { resolve, release, firstResolveStarted, calls } = gatedResolver();
    const verseId = 902n;
    const chains = [SIBLING, PAGE];
    const input = { provider, chains, eoa: EOA, verseId };

    const warmUp = getVerseSession(input, resolve, { useAlignedHandOff: false });
    await firstResolveStarted;

    handOffAlignedChain(provider, PAGE);
    const click = getVerseSession(input, resolve);
    release();

    const [warmSession, clickSession] = await Promise.all([warmUp, click]);
    expect(warmSession.chainId).toBe(PAGE);
    expect(clickSession.chainId).toBe(PAGE);
    // 一次解析、一次探测：预热的那次探测被点击的 hand-off 跨过，解析被两者共享。
    expect(calls).toEqual([PAGE]);
    expect(state.probes).toBe(1);
  });
});

describe('aligned resolves stay visible to stage-advance invalidation', () => {
  it('never lets a pre-invalidation aligned resolve overwrite the post-write read', async () => {
    // 对齐解析也登记在同一张在途表（键=实链），`invalidateUndeployedVerseSession` 按 verse
    // 扫表即可丢弃它并推进代次。失效逻辑若看不见它，阶段推进前的读数会在失效后写回缓存，
    // 紧随的点击拿到零地址治理组件。
    const { provider } = providerStartingOn(PAGE);
    let releaseStale!: () => void;
    let releaseFresh!: () => void;
    const staleGate = new Promise<void>((resolve) => {
      releaseStale = resolve;
    });
    const freshGate = new Promise<void>((resolve) => {
      releaseFresh = resolve;
    });
    let calls = 0;
    let noteFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      noteFirstStarted = resolve;
    });
    const resolve = async (input: { chainId: number }): Promise<VerseSession> => {
      calls += 1;
      const mine = calls;
      if (mine === 1) {
        noteFirstStarted();
        await staleGate;
        return sessionOf(input.chainId, 'stale');
      }
      await freshGate;
      return sessionOf(input.chainId, 'fresh');
    };
    const verseId = 903n;
    const input = { provider, chains: [PAGE], eoa: EOA, verseId };

    handOffAlignedChain(provider, PAGE);
    const stale = getVerseSession(input, resolve);
    await firstStarted; // 阶段推进前的对齐解析已在途
    invalidateUndeployedVerseSession(verseId);

    handOffAlignedChain(provider, PAGE);
    const fresh = getVerseSession(input, resolve);
    releaseFresh();
    // 先让新读落地入缓存，再放行旧读：错误的实现会让旧读覆盖新读。
    await new Promise((done) => setTimeout(done, 0));
    releaseStale();

    const [staleSession, freshSession] = await Promise.all([stale, fresh]);
    expect(staleSession.manifestVersion).toBe('stale');
    expect(freshSession.manifestVersion).toBe('fresh');

    handOffAlignedChain(provider, PAGE);
    const after = await getVerseSession(input, resolve);
    expect(after.manifestVersion).toBe('fresh'); // 缓存里只能是失效后的那一读
    expect(calls).toBe(2); // 第三次取用是缓存命中，不是又一次解析
  });
});
