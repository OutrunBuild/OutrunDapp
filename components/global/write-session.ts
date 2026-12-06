// 交易弹窗的点击链路预算（docs/engineering/performance.md · 点击链路 RPC 预算）＋ 执行链选址。
//
// 一次写操作需要的链上数据分两半：
// - 静态半：部署表、launcher 的 verse 元组、token decimals —— 部署后不再变化；但元组里的
//   yieldVault/governor 要到创世→锁定才从零地址落成真地址，所以未部署的会话另行失效（见下）；
// - 易变半：allowance、gas 行情 —— 必须在点击那一刻现查。
// 只有易变半属于点击链路。静态半在首次交互时预热，经本模块在页面内所有弹窗之间共享
// （同 chain+verse+account 只有一个在途请求）。钱包 RPC 是扩展 → 节点的整轮往返，点击链路上
// 每多一次串行读就是几百毫秒，这正是「点确认后要等几秒才弹窗」的来源。
//
// 链的真相只有 provider 的 `eth_chainId`：wagmi 缓存的 chainId 在钱包内切链后会陈旧。执行链 =
// 页面渲染链，提交前由 `useEnsureExecutionChain` 静默对齐。所以解析会话时先确认链（对齐刚确认
// 过就复用它的结论，否则现探），按确认到的链缓存，缓存键因此永远等于数据来源链。
import type { Hex } from 'viem';

import type { Eip1193ProviderLike, Eip1193Request } from '@/lib/web3/active-provider';

import {
  readErc20Meta,
  resolveVerseSession,
  type ContractReader,
  type VerseSession,
} from '@/lib/web3/execution-reads';

/** 写会话：`resolveVerseSession` 的全部内容 + 随会话一起读到的 uAsset decimals（chain raw）。 */
export type VerseWriteContext = VerseSession & {
  /** raise uAsset 精度：随会话读一次，点击链路不再 readErc20Meta */
  uAssetDecimals: number;
};

export type VerseSessionInput = {
  /** 钱包 provider（身份参与缓存校验：重新注册 provider = 新连接，旧读取器作废） */
  provider: Eip1193ProviderLike;
  /** 本次写允许执行的链集：verse 落地集（参与面板）或唯一执行链（其余弹窗）。实链不在集内即拒绝 */
  chains: readonly number[];
  eoa: Hex;
  verseId: bigint;
};

/** 钱包所在链不是这次写能执行的链：调用方的动作是换成链钮，不是报错文案。 */
export class VerseChainError extends Error {
  constructor(message = 'outrun: wallet is not on a chain this write can execute on') {
    super(message);
    this.name = 'VerseChainError';
  }
}

type SessionResolveInput = {
  request: Eip1193Request;
  chainId: number;
  eoa: Hex;
  verseId: bigint;
};

type SessionResolver = (input: SessionResolveInput) => Promise<VerseSession>;

type SessionEntry = {
  promise: Promise<VerseWriteContext>;
  /** Resolve-time provider request: a re-registered provider must not be served the old one */
  request: Eip1193Request;
  /** 缓存键中的 verse 段：阶段推进按 verse 清理，不解键字符串。 */
  verseId: string;
  /** null = 解析还在途；true = 落地时还没有治理组件（零地址），可能随后续阶段出现。 */
  provisional: boolean | null;
};

/** 在途解析条目：键与会话缓存同键（实链:verse:账号），防止重注册瞬间共用旧连接的在途 promise。 */
type InflightEntry = {
  promise: Promise<VerseWriteContext>;
  /** 入口 provider 的 request 引用：旧连接的读结果不得发给新连接 */
  request: Eip1193Request;
  /** 失效时据此丢弃同一 verse 的在途解析。 */
  verseId: string;
};

/** 在途链探测：只回答「这一刻钱包在哪条链」，与解析出的会话无关，因此单独去重。 */
type InflightProbe = {
  promise: Promise<number>;
  /** 入口 provider 的 request 引用：旧连接的探链结论不得发给新连接 */
  request: Eip1193Request;
};

/** 页面内并存的上限（多 verse 浏览 + 多账号 + 多落地链），超出按插入顺序淘汰最旧一条。 */
const MAX_SESSIONS = 32;
/** 同一链上 token 的精度恒定（ERC20 部署后不可变），按 chain+token 缓存即可。 */
const MAX_DECIMALS = 64;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

const sessions = new Map<string, SessionEntry>();
/**
 * 在途解析，键 = `实链:verse:账号`（与落库缓存同键）：只有同一条链上的读数可以互相交付。
 * 预热在兄弟链起飞、点击对齐到页面链时，允许集相同也不合并——否则点击拿到 reader 绑定
 * 兄弟链的会话，链闸门与 5792 的 chainId 都对着错链发。
 */
const inflight = new Map<string, InflightEntry>();
/** 在途链探测：同一 provider + 允许集的并发调用只读一次 `eth_chainId`。 */
const inflightProbes = new Map<string, InflightProbe>();
const decimalsCache = new Map<string, Promise<number>>();
/** 每个 verse 的失效代次：阶段推进时递增，失效前发起的解析即使完成也不得写回缓存。
 *  按 verse 分桶，别的 verse 的在途解析不陪跑。 */
const verseEpochs = new Map<string, number>();

function verseEpochOf(verseId: string): number {
  return verseEpochs.get(verseId) ?? 0;
}

/**
 * 对齐交接：提交前的链对齐（use-execution-chain.ts）刚用现读确认钱包在 `chainId` 上，
 * 紧随其后的会话解析不再把同一件事读第二遍。只对同一 provider 的下一次取用交接的
 * `getVerseSession` 有效、取用即作废、超过 `ALIGNED_HAND_OFF_TTL_MS` 作废——不跨点击缓存
 * 「已对齐」，错链闸门仍然每次点击现读一次。
 *
 * 交接只给「刚做完对齐」的调用用。预热和不自带对齐的调用（参与领取弹窗）传
 * `useAlignedHandOff: false`：它们自己现探，也不消耗交接。不这样隔开的话，别的入口
 * （Bridge / CDP / USR 对齐后不解析会话）留下的交接会让一次预热跳过探链，把别的链上的
 * 读数写进这条链的会话缓存。窗口很短：对齐与取用在同一段同步代码里，间隔只有微任务。
 */
export const ALIGNED_HAND_OFF_TTL_MS = 1_000;
let alignedHandOff: { request: Eip1193Request; chainId: number; at: number } | null = null;

/** 提交前的链对齐确认钱包落在 `chainId` 上的那一刻调用。 */
export function handOffAlignedChain(provider: Eip1193ProviderLike, chainId: number): void {
  alignedHandOff = { request: provider.request, chainId, at: performance.now() };
}

/** 取走同一 provider 交接的链；取用方只在取走时才把它清掉，不取用的调用不碰它。 */
function takeAlignedChain(provider: Eip1193ProviderLike): number | null {
  const handOff = alignedHandOff;
  alignedHandOff = null;
  if (!handOff || handOff.request !== provider.request) return null;
  if (performance.now() - handOff.at > ALIGNED_HAND_OFF_TTL_MS) return null;
  return handOff.chainId;
}

/**
 * `eth_chainId` 是唯一的链真相读：返回钱包当前所在的链，并断言它是这次写允许执行的链之一。
 * 调用方需要单独刷新「是否错链」时用它；组包路径由 `getVerseSession` 内部调用。
 */
export async function probeVerseChain(
  provider: Eip1193ProviderLike,
  chains: readonly number[],
): Promise<number> {
  const live = Number.parseInt(String(await provider.request({ method: 'eth_chainId' })), 16);
  if (!chains.includes(live)) throw new VerseChainError();
  return live;
}

/**
 * `eth_chainId` 的在途去重：同一 provider + 同一允许集的并发调用共享唯一一次往返
 * （预热与预热之间、预热与不自带对齐的点击之间）。结论只代表读取那一刻的链，对齐交接
 * 仍然优先——那才是刚现读过的真相。
 */
function sharedChainProbe(
  provider: Eip1193ProviderLike,
  chains: readonly number[],
  flightKey: string,
): Promise<number> {
  const pending = inflightProbes.get(flightKey);
  if (pending && pending.request === provider.request) return pending.promise;
  const promise = probeVerseChain(provider, chains);
  const release = () => {
    if (inflightProbes.get(flightKey)?.promise === promise) inflightProbes.delete(flightKey);
  };
  void promise.then(release, release);
  inflightProbes.set(flightKey, { promise, request: provider.request });
  return promise;
}

/**
 * 解析（或复用）这次写操作需要的静态半。
 *
 * 每次调用都先确认链（也是错链闸门）：提交前的对齐刚确认过就复用它的结论，否则现探——
 * 现探仍是点击链路上唯一不可避免的往返。确认到的链在允许集内时，
 * 按 `链:verse:账号` 复用缓存——预热过的会话因此是「一次探测 + 零读」，对齐交接之后连探测也省掉。
 * 在途合并分两级：探链按允许集（谁先到都只读一次 `eth_chainId`），会话按实链——点击只
 * 接手与自己这条链同源的解析，不会继承预热在兄弟链上读出的 reader。
 * 传入的 resolver 仅供无链单测注入；生产调用不传，走 `resolveVerseSession`。
 * `useAlignedHandOff: false` 见上方对齐交接的说明。
 */
export function getVerseSession(
  input: VerseSessionInput,
  resolve: SessionResolver = resolveVerseSession,
  { useAlignedHandOff = true }: { useAlignedHandOff?: boolean } = {},
): Promise<VerseWriteContext> {
  const request = input.provider.request;
  // 取用即作废：无论本次是否真的用上，交接都不留给之后的调用。
  const handed = useAlignedHandOff ? takeAlignedChain(input.provider) : null;
  // 探链按「允许集 + verse + 账号」去重：同一批链的并发调用只探一次。条目校验 provider
  // 身份——重注册瞬间到达的调用若复用旧连接的在途 promise，读数会绑定已作废的 request。
  // 会话本身按实链去重（见 inflight）：只有同一条链上的读数可以互相交付。
  const verseId = String(input.verseId);
  const account = input.eoa.toLowerCase();
  const flightKey = `${input.chains.join(',')}:${verseId}:${account}`;
  // 代次在探链前捕获：探链途中发生的失效必须让这次解析放弃写缓存。
  const epoch = verseEpochOf(verseId);
  const live =
    handed != null && input.chains.includes(handed)
      ? Promise.resolve(handed)
      : sharedChainProbe(input.provider, input.chains, flightKey);

  return live.then((chainId) => {
    const key = `${chainId}:${verseId}:${account}`;
    const pending = inflight.get(key);
    if (pending && pending.request === request) return pending.promise;
    const cached = sessions.get(key);
    if (cached && cached.request === request) return cached.promise;
    const entry: SessionEntry = {
      request,
      verseId,
      provisional: null,
      promise: (async () => {
        const session = await resolve({
          request,
          chainId,
          eoa: input.eoa,
          verseId: input.verseId,
        });
        // 走同一个 chain+token 缓存：弹窗随后对同一 uAsset 的 getTokenDecimals 直接命中。
        const uAssetDecimals = await getTokenDecimals(
          session.reader,
          chainId,
          session.verse.uAsset,
        );
        return { ...session, uAssetDecimals };
      })(),
    };
    void entry.promise.then(
      (context) => {
        entry.provisional = isProvisional(context);
      },
      () => undefined,
    );
    // 失败不缓存：下一次点击重新读，而不是把一次瞬时的 RPC 失败固化成一个死会话。
    void entry.promise.catch(() => {
      if (sessions.get(key) === entry) sessions.delete(key);
    });
    // 失效前发起的解析不得把旧读数写回缓存，也不得登记进在途表交给失效之后的点击
    // （探链跨过失效时，解析在失效之后才落地建条目）。
    const staleEpoch = epoch !== verseEpochOf(verseId);
    const landed = sessions.get(key);
    if (!staleEpoch && (!landed || landed.request === request)) {
      sessions.set(key, entry);
    }
    if (sessions.size > MAX_SESSIONS) {
      const oldest = sessions.keys().next();
      if (!oldest.done && oldest.value !== key) sessions.delete(oldest.value);
    }
    if (!staleEpoch) {
      inflight.set(key, { promise: entry.promise, request, verseId });
      const release = () => {
        if (inflight.get(key)?.promise === entry.promise) inflight.delete(key);
      };
      void entry.promise.then(release, release);
    }
    return entry.promise;
  });
}

/** 预热得到的会话是否停留在「治理组件还没部署」的阶段：零 vault / governor。 */
function isProvisional(context: VerseWriteContext): boolean {
  // A session shape without the two governance slots cannot be judged: treat it as deployed
  // rather than dropping it on every stage signal.
  const vault = context.verse?.yieldVault
  const governor = context.verse?.governor
  if (typeof vault !== 'string' || typeof governor !== 'string') return false
  return vault.toLowerCase() === ZERO_ADDRESS || governor.toLowerCase() === ZERO_ADDRESS
}

/**
 * 丢掉该 verse「还没部署完」的会话：上一阶段预热的会话带着零地址 yieldVault / governor，
 * 阶段推进后继续复用会让金库/治理动作读错目标。
 *
 * 只清未部署（或还在途、尚不知是否部署）的条目；已部署会话的地址一次性部署后不可变，
 * 保留热态，重复失效不会把点击链路重新变成冷读。键里只有 verse、没有链与账号：同一
 * verse 在各落地链、各连接的条目一起作废。在途解析一并丢弃并推进该 verse 的代次，否则
 * 紧随阶段变化的点击会合并到变化前发起的读上，或让那次读在失效后落库。
 */
export function invalidateUndeployedVerseSession(verseId: bigint | string): void {
  const target = String(verseId);
  for (const [key, entry] of sessions) {
    if (entry.verseId === target && entry.provisional !== false) sessions.delete(key);
  }
  for (const [key, entry] of inflight) {
    if (entry.verseId === target) inflight.delete(key);
  }
  verseEpochs.set(target, verseEpochOf(target) + 1);
}

/** @deprecated 语义已收窄为「只清未部署会话」，新代码用 `invalidateUndeployedVerseSession`。
 *  旧名保留给并发改在途键的调用方（`tests/unit/write-session-inflight-chain.test.ts`），
 *  该文件换成新名后删除。 */
export const invalidateVerseSessionCache = invalidateUndeployedVerseSession;

/**
 * 使用时的预热（结果可观察）：失败原样拒绝，由调用方决定是否重试。
 * 预热不取用对齐交接：它没有自己的对齐，必须自己探链（见对齐交接的说明）。
 */
export function warmVerseSession(input: VerseSessionInput): Promise<VerseWriteContext> {
  return getVerseSession(input, undefined, { useAlignedHandOff: false })
}

/**
 * 预热的静默形态：预热只是优化，点击时 `getVerseSession` 会按需重读并处理错链。
 */
export function prefetchVerseSession(input: VerseSessionInput): void {
  void warmVerseSession(input).catch(() => {
    // 预热失败不打扰用户：点击路径自己会重试并显示降级/换链
  })
}

/**
 * token 精度（chain+token 缓存）：精度是部署常量，但读一次就是一次钱包往返，
 * 弹窗每次打开都重读等于把静态读放回点击链路。只允许用已验证链的 reader 调用
 * （`getVerseSession` 的会话 reader 或探测过链后的客户端）。
 */
export function getTokenDecimals(
  reader: ContractReader,
  chainId: number,
  token: Hex,
): Promise<number> {
  const key = `${chainId}:${token.toLowerCase()}`;
  const cached = decimalsCache.get(key);
  if (cached) return cached;
  const promise = readErc20Meta(reader, token).then((meta) => meta.decimals);
  decimalsCache.set(key, promise);
  void promise.catch(() => {
    if (decimalsCache.get(key) === promise) decimalsCache.delete(key);
  });
  if (decimalsCache.size > MAX_DECIMALS) {
    const oldest = decimalsCache.keys().next();
    if (!oldest.done && oldest.value !== key) decimalsCache.delete(oldest.value);
  }
  return promise;
}

/**
 * 把别的通道已经读到的精度放进同一个 chain+token 缓存：展示读（浏览器读通道）落地后，
 * 点击链路直接复用这个已结算的静态事实。只做播种——在途或已结算的条目不动，调用方也
 * 不会因此等待另一条通道的读：浏览器端点劣化时，点击链路仍走钱包 provider 自己读。
 */
export function primeTokenDecimals(chainId: number, token: Hex, decimals: number): void {
  const key = `${chainId}:${token.toLowerCase()}`;
  if (decimalsCache.has(key)) return;
  decimalsCache.set(key, Promise.resolve(decimals));
  if (decimalsCache.size > MAX_DECIMALS) {
    const oldest = decimalsCache.keys().next();
    if (!oldest.done && oldest.value !== key) decimalsCache.delete(oldest.value);
  }
}
