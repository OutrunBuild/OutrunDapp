// Onchain execution reads: verse registry, pool keys, quotes and token state, all through
// the active wallet provider (no server keys on the client path) — save
// resolveBrowserVerseSession, which reads the tuple over the browser read client. The reader
// interface keeps resolution logic unit-testable without a chain (§11.1).
import {
  createPublicClient,
  custom,
  encodeFunctionData,
  type Abi,
  type Chain,
  type Hex,
  type PublicClient,
} from 'viem';

import { erc20ReadAbi } from '@/lib/web3/abis/erc20-read';
import { hookAbi } from '@/lib/web3/abis/hook';
import { hookLensAbi } from '@/lib/web3/abis/hook-lens';
import { interoperationAbi } from '@/lib/web3/abis/interoperation';
import { launcherAbi } from '@/lib/web3/abis/launcher';
import { polendAbi } from '@/lib/web3/abis/polend';
import { psmAbi } from '@/lib/web3/abis/psm';
import { registrarOmnichainAbi } from '@/lib/web3/abis/registrar-omnichain';
import { registrationCenterAbi } from '@/lib/web3/abis/registration-center';
import { splitterAbi } from '@/lib/web3/abis/splitter';
import { swapRouterAbi } from '@/lib/web3/abis/swap-router';
import {
  encodeRegistrationFanOutMessage,
  type RegistrationQuoteShape,
} from '@/lib/web3/registration-message';
import { preorderCapacityCeilingBase } from '@/lib/web3/contract-formulas';
import { getClientChainConfig } from '@/lib/web3/chains';
import type { Eip1193Request } from '@/lib/web3/active-provider';
import { getBrowserReadClient } from '@/lib/web3/browser-rpc';
import { poolIdOf, priceQuotePerBase } from '@/lib/web3/pool-quote';
import type { PoolKey } from '@/lib/web3/session-actions';
import { evictOldestIfOver } from '@/lib/web3/bounded-map';

export type ContractReader = {
  read(params: {
    address: Hex;
    abi: Abi;
    functionName: string;
    args?: readonly unknown[];
    /** eth_call from-address for msg.sender-scoped views (e.g. claimablePreorderMemecoin) */
    account?: Hex;
  }): Promise<unknown>;
};

export type VerseAddresses = {
  uAsset: Hex;
  memecoin: Hex;
  pol: Hex;
  yieldVault: Hex;
  governor: Hex;
};

function asTupleArray(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) return value;
  // viem decodes named struct outputs into an object keyed by field name, inserted in
  // ABI declaration order — Object.values restores the positional tuple either way.
  if (value !== null && typeof value === 'object') return Object.values(value);
  throw new Error('outrun: unexpected tuple shape from contract read');
}

/** Named struct output: read by component name when viem decodes an object; positional-array
 *  decodes fall back to the component's ABI index. */
function namedField(value: unknown, name: string, index: number): unknown {
  if (Array.isArray(value)) return value[index];
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (name in record) return record[name];
  }
  throw new Error(`outrun: contract read missing ${name}`);
}

function asHex(value: unknown): Hex {
  if (typeof value === 'string' && value.startsWith('0x')) return value as Hex;
  throw new Error('outrun: expected address from contract read');
}

/** 部署期常量读的并存上限（链 + 目标 + calldata）：LP 代币、PT/YT 地址、SP 的 SY 等部署后不变。
 *  与 write-session.ts 的 decimalsCache 同一款有界 Map（组件不得值导入数据层的 LruMap）。 */
const MAX_STATIC_READS = 128;
const staticReads = new Map<string, Promise<unknown>>();
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

function staticCallKey(
  chainId: number,
  call: Omit<Parameters<ContractReader['read']>[0], 'account'>,
): string {
  const data = encodeFunctionData({
    abi: call.abi,
    functionName: call.functionName,
    ...(call.args ? { args: call.args } : {}),
  });
  return `${chainId}:${call.address.toLowerCase()}:${data}`;
}

/** 批量读路径用的同步命中查询：命中返回在途/已结算的 Promise，未命中返回 undefined。
 *  调用方据此把命中项从 multicall 批次里剔除，同时保留冷启动的单次批量往返。 */
export function peekStaticCall<T = unknown>(
  chainId: number,
  call: Omit<Parameters<ContractReader['read']>[0], 'account'>,
): Promise<T> | undefined {
  return staticReads.get(staticCallKey(chainId, call)) as Promise<T> | undefined;
}

/** 批量读落地后回填同款缓存；零地址是「还没部署」而非常量，不写入。 */
export function rememberStaticCall<T = unknown>(
  chainId: number,
  call: Omit<Parameters<ContractReader['read']>[0], 'account'>,
  value: T,
): void {
  if (typeof value === 'string' && value.toLowerCase() === ZERO_ADDRESS) return;
  const key = staticCallKey(chainId, call);
  if (staticReads.has(key)) return;
  staticReads.set(key, Promise.resolve(value));
  evictOldestIfOver(staticReads, MAX_STATIC_READS, key);
}

/**
 * 部署期常量读：同一 chain + 目标 + calldata 只读一次，之后的弹窗直接复用（点击链路上
 * 每次现读等于把静态读放回点击链路）。失败不缓存——瞬时的 RPC 错误不得固化成死值；
 * 零地址也不缓存：它是「还没部署」（getPT 在 launch 前返回零地址），不是常量。
 * 入键带 chainId，所以只能用已确认链的 reader 调用。
 */
export function readStaticCall<T = unknown>(
  reader: ContractReader,
  chainId: number,
  call: Omit<Parameters<ContractReader['read']>[0], 'account'>,
): Promise<T> {
  const key = staticCallKey(chainId, call);
  const cached = staticReads.get(key);
  if (cached) return cached as Promise<T>;
  const promise = reader.read(call) as Promise<T>;
  staticReads.set(key, promise);
  evictOldestIfOver(staticReads, MAX_STATIC_READS, key);
  const forget = (): void => {
    if (staticReads.get(key) === promise) staticReads.delete(key);
  };
  void promise.then((value) => {
    if (typeof value === 'string' && value.toLowerCase() === ZERO_ADDRESS) forget();
  }, forget);
  return promise;
}

/**
 * 作废部署期常量读（给 `chainId` 时只作废该链）。阶段推进的一次性部署（PT/YT、LP、
 * 治理组件）发生在 `changeStage` 里：确认后由写失效路径调用，下一次取用重新读。
 * 零地址本就不入缓存，这里防的是「部署前的预测值/旧部署」被当成常量固化。
 */
export function invalidateStaticReads(chainId: number): void {
  const prefix = `${chainId}:`;
  for (const key of staticReads.keys()) {
    if (key.startsWith(prefix)) staticReads.delete(key);
  }
}

/** getMemeverseByVerseId tuple indices (name, symbol, uri, desc, uAsset, stage, flash, memecoin, pol, vault, governor, incentivizer, end, unlock, omnichain). */
export async function readVerseAddresses(
  reader: ContractReader,
  launcher: Hex,
  verseId: bigint,
): Promise<VerseAddresses> {
  const tuple = asTupleArray(
    await reader.read({
      address: launcher,
      abi: launcherAbi,
      functionName: 'getMemeverseByVerseId',
      args: [verseId],
    }),
  );
  return {
    uAsset: asHex(tuple[4]),
    memecoin: asHex(tuple[7]),
    pol: asHex(tuple[8]),
    yieldVault: asHex(tuple[9]),
    governor: asHex(tuple[10]),
  };
}

/** Connected account's per-kind genesis ledger in uAsset base units: standard funds and
 *  preorder funds (launcher ledgers, with their one-shot refund flags) plus leveraged interest
 *  (POLend's totalInterestPaid already sums the real-uAsset and credit slices —
 *  POLendUpgradeable.sol:663). Plain mapping reads, so an unknown verse or non-participant
 *  decodes as zero instead of reverting. The interest leg's refund-claimed state lives in
 *  POLend's private claimFlags (no view exposes it) — the amount is all the chain offers. */
export type GenesisLedger = {
  normal: bigint;
  normalRefunded: boolean;
  preorder: bigint;
  preorderRefunded: boolean;
  interest: bigint;
};

export async function readGenesisLedger(
  reader: ContractReader,
  launcher: Hex,
  polend: Hex,
  verseId: bigint,
  account: Hex,
): Promise<GenesisLedger> {
  const [genesis, preorder, interest] = await Promise.all([
    reader.read({
      address: launcher,
      abi: launcherAbi,
      functionName: 'userGenesisData',
      args: [verseId, account],
    }),
    reader.read({
      address: launcher,
      abi: launcherAbi,
      functionName: 'userPreorderData',
      args: [verseId, account],
    }),
    reader.read({
      address: polend,
      abi: polendAbi,
      functionName: 'totalInterestPaid',
      args: [verseId, account],
    }),
  ]);
  const genesisTuple = asTupleArray(genesis);
  const preorderTuple = asTupleArray(preorder);
  return {
    normal: BigInt(String(genesisTuple[0])),
    normalRefunded: Boolean(genesisTuple[1]),
    preorder: BigInt(String(preorderTuple[0])),
    preorderRefunded: Boolean(preorderTuple[2]),
    interest: BigInt(String(interest)),
  };
}

/** 「你的参与」 single-value form: equivalent genesis funds. Normal genesis funds plus the
 *  leveraged interest converted at the on-chain rate — POLend's getUserLeveragedDebt does the
 *  conversion on-chain ((real+credit interest) × 1e18 ÷ interestRate, POLendUpgradeable.sol:
 *  700-712), so no client-side rate math. Preorder funds are not part of this stat. The market
 *  is registered at launch (MemeverseLaunchImpl.sol:84), so the debt view never hits its
 *  InvalidState guard on a live verse. */
export async function readGenesisParticipation(
  reader: ContractReader,
  launcher: Hex,
  polend: Hex,
  verseId: bigint,
  account: Hex,
): Promise<bigint> {
  const [genesis, leveragedDebt] = await Promise.all([
    reader.read({
      address: launcher,
      abi: launcherAbi,
      functionName: 'userGenesisData',
      args: [verseId, account],
    }),
    reader.read({
      address: polend,
      abi: polendAbi,
      functionName: 'getUserLeveragedDebt',
      args: [verseId, account],
    }),
  ]);
  return BigInt(String(asTupleArray(genesis)[0])) + BigInt(String(leveragedDebt));
}

/** Verse-level genesis aggregates, all uAsset 18-dec base units. The post-write probe reads
 *  these through the wallet provider (same RPC that confirmed the receipt) so the panel's
 *  numbers refresh immediately instead of waiting out the server-side SWR caches. Sourced from
 *  launcher `totalNormalFunds` + `previewPreorderCapacity` + `getLauncherParameters` (capacity
 *  ratio) and POLend `getLeveragedDebtInfo` (interest total / debt principal), mirroring what
 *  the subgraph aggregates for SSR. */
export type VerseAggregatesLedger = {
  normalBase: bigint;
  interestBase: bigint;
  debtBase: bigint;
  /** POLend's per-verse one-off interest rate (LeveragedDebtInfo.interestRate, 1e18-scaled) —
   *  the rate operand the leverage gate converts with; the SSR overlay only carries the
   *  canonical chain's copy, so wallet-chain conversion must use this field. */
  interestRateBase: bigint;
  /** POLend's per-verse debt cap (LeveragedDebtInfo.debtCap) — the exact operand the leverage
   *  gate needs; the SSR overlay only serializes its float alias. */
  debtCapBase: bigint;
  /** Launcher's per-deployment preorder capacity ratio (getLauncherParameters.preorderCapRatio,
   *  bps) — the operand the preorder cap gate and used reconstruction scale with; single-chain
   *  onlyOwner storage, so wallet-chain scaling must use this field, not the canonical
   *  overlay's copy. */
  preorderCapRatioBps: bigint;
  remainingPreorderBase: bigint;
};

export async function readVerseAggregates(
  reader: ContractReader,
  launcher: Hex,
  polend: Hex,
  verseId: bigint,
): Promise<VerseAggregatesLedger> {
  const [normal, remaining, debtInfo, launcherParams] = await Promise.all([
    reader.read({
      address: launcher,
      abi: launcherAbi,
      functionName: 'totalNormalFunds',
      args: [verseId],
    }),
    reader.read({
      address: launcher,
      abi: launcherAbi,
      functionName: 'previewPreorderCapacity',
      args: [verseId],
    }),
    reader.read({
      address: polend,
      abi: polendAbi,
      functionName: 'getLeveragedDebtInfo',
      args: [verseId],
    }),
    reader.read({ address: launcher, abi: launcherAbi, functionName: 'getLauncherParameters' }),
  ]);
  // getLeveragedDebtInfo is one named struct (v1-rc8, nine components):
  // { totalLeveragedInterest, totalRealLeveragedInterest, totalCreditInterest,
  //   totalLeveragedDebt, interestRate, debtCap, remainingAdditionalInterest,
  //   creditDebtCap, remainingAdditionalCreditInterest }
  // getLauncherParameters is one named struct:
  // [executorRewardRate, preorderCapRatio, …] — the ratio sits at index 1 in both decode shapes
  return {
    normalBase: BigInt(String(normal)),
    interestBase: BigInt(String(namedField(debtInfo, 'totalLeveragedInterest', 0))),
    debtBase: BigInt(String(namedField(debtInfo, 'totalLeveragedDebt', 3))),
    interestRateBase: BigInt(String(namedField(debtInfo, 'interestRate', 4))),
    debtCapBase: BigInt(String(namedField(debtInfo, 'debtCap', 5))),
    remainingPreorderBase: BigInt(String(remaining)),
    preorderCapRatioBps: BigInt(String(asTupleArray(launcherParams)[1])),
  };
}

/** Used preorder funds reconstructed from the probe reads: the launcher only exposes the
 *  capacity REMAINING (`previewPreorderCapacity`), so used = chain-exact ceiling − remaining
 *  (floor-clamped). `preorderCapacityCeilingBase` is the single-step chain formula — the
 *  two-step per-user variant would leak its rounding gap into the reconstruction. Null ratio
 *  (unread config) leaves the reconstruction to the caller's fallback. */
export function deriveVersePreorderUsed(
  ledger: Pick<VerseAggregatesLedger, 'normalBase' | 'debtBase' | 'remainingPreorderBase'>,
  ratioBps: bigint | null,
): bigint | null {
  if (ratioBps == null) return null;
  const ceiling = preorderCapacityCeilingBase(ledger.normalBase + ledger.debtBase, ratioBps);
  return ceiling > ledger.remainingPreorderBase ? ceiling - ledger.remainingPreorderBase : 0n;
}

export async function readPoolKey(
  reader: ContractReader,
  router: Hex,
  tokenA: Hex,
  tokenB: Hex,
): Promise<PoolKey> {
  const tuple = asTupleArray(
    await reader.read({
      address: router,
      abi: swapRouterAbi,
      functionName: 'getHookPoolKey',
      args: [tokenA, tokenB],
    }),
  );
  return {
    currency0: asHex(tuple[0]),
    currency1: asHex(tuple[1]),
    fee: Number(tuple[2]),
    tickSpacing: Number(tuple[3]),
    hooks: asHex(tuple[4]),
  };
}

export type SwapQuote = {
  feeBps: bigint;
  estimatedUserInputAmount: bigint;
  estimatedUserOutputAmount: bigint;
  /** Fee split of the same preview: the pair the card's single fee row folds together. */
  estimatedProtocolFeeAmount: bigint;
  estimatedLpFeeAmount: bigint;
  /** True when both fee legs settle on the input side; false means the protocol leg is
   *  taken from the output and must be converted to input units before being added. */
  protocolFeeOnInput: boolean;
  /** Referrer rebate share carved out of the protocol fee (0 when unbound or expired). */
  referralRebateAmount?: bigint;
  /** Friend fee discount carved out of the protocol fee (0 when unbound or expired). */
  referralDiscountAmount?: bigint;
};

function parseSwapQuoteTuple(tuple: readonly unknown[]): SwapQuote {
  return {
    feeBps: BigInt(String(tuple[0])),
    estimatedUserInputAmount: BigInt(String(tuple[1])),
    estimatedUserOutputAmount: BigInt(String(tuple[2])),
    estimatedProtocolFeeAmount: BigInt(String(tuple[3])),
    estimatedLpFeeAmount: BigInt(String(tuple[4])),
    protocolFeeOnInput: Boolean(tuple[5]),
    referralRebateAmount: BigInt(String(tuple[6])),
    referralDiscountAmount: BigInt(String(tuple[7])),
  };
}

function swapArgs(
  key: PoolKey,
  params: { zeroForOne: boolean; amountSpecified: bigint; sqrtPriceLimitX96: bigint },
) {
  return [
    {
      currency0: key.currency0,
      currency1: key.currency1,
      fee: key.fee,
      tickSpacing: key.tickSpacing,
      hooks: key.hooks,
    },
    {
      zeroForOne: params.zeroForOne,
      amountSpecified: params.amountSpecified,
      sqrtPriceLimitX96: params.sqrtPriceLimitX96,
    },
  ] as const;
}

export async function readSwapQuote(
  reader: ContractReader,
  router: Hex,
  key: PoolKey,
  params: { zeroForOne: boolean; amountSpecified: bigint; sqrtPriceLimitX96: bigint },
  trader: Hex,
): Promise<SwapQuote> {
  const tuple = asTupleArray(
    await reader.read({
      address: router,
      abi: swapRouterAbi,
      functionName: 'quoteSwap',
      args: [...swapArgs(key, params), trader],
    }),
  );
  return parseSwapQuoteTuple(tuple);
}

/** Preview a swap with an unbound first-swap referrer hint via MemeverseUniswapHookLens. */
export async function readSwapQuoteWithReferrer(
  reader: ContractReader,
  hookLens: Hex,
  hook: Hex,
  key: PoolKey,
  params: { zeroForOne: boolean; amountSpecified: bigint; sqrtPriceLimitX96: bigint },
  trader: Hex,
  referrerHint: Hex,
): Promise<SwapQuote> {
  const tuple = asTupleArray(
    await reader.read({
      address: hookLens,
      abi: hookLensAbi,
      functionName: 'quoteSwapWithReferrer',
      args: [hook, ...swapArgs(key, params), trader, referrerHint],
    }),
  );
  return parseSwapQuoteTuple(tuple);
}

/** Live registration native fee: the center's own outbound LayerZero quote over the exact target
 *  set registration() will fan out to (MemeverseRegistrationCenterUpgradeable.sol:127-167). Null
 *  (unresolvable target, endpoint error) degrades the fee card — never a fabricated 0. */
export async function quoteRegistrationFanOut(
  reader: ContractReader,
  center: Hex,
  shape: RegistrationQuoteShape,
): Promise<bigint | null> {
  const message = encodeRegistrationFanOutMessage(shape);
  try {
    // quoteSend returns (totalFee, fees[], eids[]) — unwrap the tuple and keep the total
    const tuple = asTupleArray(
      await reader.read({
        address: center,
        abi: registrationCenterAbi,
        functionName: 'quoteSend',
        args: [[...shape.omnichainIds], message],
      }),
    );
    return BigInt(String(tuple[0]));
  } catch {
    return null;
  }
}

/** Spoke-origin registration quote: the registrar's own LayerZero fee for delivering the
 *  registration request to the hub, with `nativeDrop` encoded into the receive options so the
 *  hub-side registration runs funded (MemeverseRegistrarOmnichain.sol:55-68,120-142 — quote and
 *  send derive from one definition, so a quoteRegister total is exactly what registerAtCenter
 *  enforces). Null (endpoint error) degrades the fee card — never a fabricated 0. */
export async function quoteSpokeRegisterFee(
  reader: ContractReader,
  registrar: Hex,
  param: RegistrationQuoteShape & { durationDays: bigint },
  nativeDrop: bigint,
): Promise<bigint | null> {
  try {
    return BigInt(
      String(
        await reader.read({
          address: registrar,
          abi: registrarOmnichainAbi,
          functionName: 'quoteRegister',
          args: [
            {
              name: param.name,
              symbol: param.symbol,
              uri: param.uri,
              desc: param.desc,
              communities: [...param.communities],
              durationDays: param.durationDays,
              omnichainIds: [...param.omnichainIds],
              uAsset: param.uAsset,
              flashGenesis: param.flashGenesis,
            },
            nativeDrop,
          ],
        }),
      ),
    );
  } catch {
    return null;
  }
}

/** Symbol occupancy probe: `previewRegistration` is the center's own view over
 *  symbolRegistry[symbol].endTime (MemeverseRegistrationCenterUpgradeable.sol:112-118) — the same
 *  comparison `registration` enforces at :180, so a false verdict is exactly the SymbolNotUnlock
 *  revert. Null = unreadable (provider or endpoint error); an unreadable probe is never
 *  "available", because the resolution is per-candidate and has no fallback source. */
export async function readSymbolAvailable(
  reader: ContractReader,
  center: Hex,
  symbol: string,
): Promise<boolean | null> {
  try {
    return (
      (await reader.read({
        address: center,
        abi: registrationCenterAbi,
        functionName: 'previewRegistration',
        args: [symbol],
      })) === true
    );
  } catch {
    return null;
  }
}

/** PSM par-swap quote: the contract's mint/redeem preview, identical to execution output in
 *  the non-dust domain (fee-only math, no price input). Used to price the reserve leg of a
 *  swap and to convert between the card's input token and the pool's uAsset leg. */
export async function readPsmQuote(
  reader: ContractReader,
  psm: Hex,
  mode: 'mint' | 'redeem',
  amount: bigint,
): Promise<bigint> {
  return BigInt(
    String(
      await reader.read({
        address: psm,
        abi: psmAbi,
        functionName: mode === 'mint' ? 'quoteMint' : 'quoteRedeem',
        args: [amount],
      }),
    ),
  );
}

/** Same-clock spot reference for the price-impact row, in display units of tokenOut per
 *  tokenIn. Derives the pool price exactly the way the SSR trade desk does — LP supply off
 *  the hook, then the router's full-range amount quote at the live sqrtPrice
 *  (MemeverseSwapRouter.quoteAmountsForLiquidity) — so the ratio is the pool's spot price at
 *  read time. Runs inside the quote poll's Promise.all, which is the point: impact must never
 *  compare a fresh quote against a page-load-age price. Null (pool absent, zero LP, or any
 *  read error) degrades only the impact row — the quote itself stays usable. */
export async function readSwapSpotOutPerIn(
  reader: ContractReader,
  router: Hex,
  hook: Hex,
  key: PoolKey,
  tokenIn: Hex,
  decimalsIn: number,
  decimalsOut: number,
): Promise<number | null> {
  try {
    const lpSupply = BigInt(
      String(
        await reader.read({
          address: hook,
          abi: hookAbi,
          functionName: 'cachedLpTotalSupply',
          args: [poolIdOf(key)],
        }),
      ),
    );
    if (lpSupply <= 0n) return null;
    const tuple = asTupleArray(
      await reader.read({
        address: router,
        abi: swapRouterAbi,
        functionName: 'quoteAmountsForLiquidity',
        args: [key.currency0, key.currency1, lpSupply],
      }),
    );
    const amount0 = BigInt(String(tuple[0]));
    const amount1 = BigInt(String(tuple[1]));
    const inIsCurrency0 = tokenIn.toLowerCase() === key.currency0.toLowerCase();
    const [amountInLeg, amountOutLeg] = inIsCurrency0 ? [amount0, amount1] : [amount1, amount0];
    return priceQuotePerBase(amountInLeg, decimalsIn, amountOutLeg, decimalsOut);
  } catch {
    return null;
  }
}

export async function readErc20Meta(
  reader: ContractReader,
  token: Hex,
): Promise<{ decimals: number }> {
  const decimals = await reader.read({
    address: token,
    abi: erc20ReadAbi,
    functionName: 'decimals',
  });
  return { decimals: Number(decimals) };
}

/**
 * 点击链路上唯一必须现查的读：每个 pull 腿一条 allowance，腿之间并行（一轮往返）。
 * 余额是展示读，不进点击链路 —— 弹窗打开前读它只会让窗口晚到。
 */
export async function readAllowances(
  reader: ContractReader,
  owner: Hex,
  legs: readonly { token: Hex; spender: Hex }[],
): Promise<bigint[]> {
  return Promise.all(
    legs.map(async (leg) =>
      BigInt(
        String(
          await reader.read({
            address: leg.token,
            abi: erc20ReadAbi,
            functionName: 'allowance',
            args: [owner, leg.spender],
          }),
        ),
      ),
    ),
  );
}

/** LayerZero send fee for a cross-chain memecoin stake, quoted on the source chain
 *  (MemeverseOmnichainInteroperation.sol::quoteMemecoinStaking). Same-chain routes quote 0. */
export async function readMemecoinStakingFee(
  reader: ContractReader,
  interoperation: Hex,
  input: { memecoin: Hex; receiver: Hex; amount: bigint },
): Promise<bigint> {
  return BigInt(
    String(
      await reader.read({
        address: interoperation,
        abi: interoperationAbi,
        functionName: 'quoteMemecoinStaking',
        args: [input.memecoin, input.receiver, input.amount],
      }),
    ),
  );
}

/** Router quote of the amounts one reference amount of LP needs at the pool's current price.
 *  Amounts are rounded up by the router, so a target derived from them never exceeds the
 *  caller's budgets. */
export async function readLiquidityQuote(
  reader: ContractReader,
  router: Hex,
  tokenA: Hex,
  tokenB: Hex,
  referenceLiquidity: bigint,
): Promise<{ amountA: bigint; amountB: bigint }> {
  const tuple = asTupleArray(
    await reader.read({
      address: router,
      abi: swapRouterAbi,
      functionName: 'quoteExactAmountsForLiquidity',
      args: [tokenA, tokenB, referenceLiquidity],
    }),
  );
  return { amountA: BigInt(String(tuple[0])), amountB: BigInt(String(tuple[1])) };
}

export type PoolSideKind = 'meme' | 'uasset' | 'pol' | 'pt';

/** Pool id → [base, quote] side kinds (main/pol-uasset/pt-uasset/pt-pol). */
export function poolSideKinds(poolId: string): [PoolSideKind, PoolSideKind] {
  if (poolId === 'main') return ['meme', 'uasset'];
  if (poolId === 'pol-uasset') return ['pol', 'uasset'];
  if (poolId === 'pt-uasset') return ['pt', 'uasset'];
  return ['pt', 'pol'];
}

export async function resolvePoolTokens(
  reader: ContractReader,
  session: { verse: VerseAddresses; contracts: Record<string, string>; chainId: number },
  poolId: string,
  verseId: bigint,
): Promise<{ base: Hex; quote: Hex }> {
  const [baseKind, quoteKind] = poolSideKinds(poolId);
  const resolve = async (kind: PoolSideKind): Promise<Hex> => {
    if (kind === 'meme') return session.verse.memecoin;
    if (kind === 'uasset') return session.verse.uAsset;
    if (kind === 'pol') return session.verse.pol;
    const splitter = session.contracts.POLSplitter as Hex | undefined;
    if (!splitter) throw new Error('outrun: POLSplitter missing');
    // PT deploys once per verse: a deployment constant, read once per chain.
    return readStaticCall<Hex>(reader, session.chainId, {
      address: splitter,
      abi: splitterAbi,
      functionName: 'getPT',
      args: [verseId],
    });
  };
  const [base, quote] = await Promise.all([resolve(baseKind), resolve(quoteKind)]);
  return { base, quote };
}

/** Splitter PT address (`getPT`) — zero until launch: PT/YT deploy once via initializeVerse
 *  in the launcher's launch path (POLSplitterUpgradeable.sol:213; MemeverseLaunchImpl.sol:329,
 *  leverage-independent), so callers treat zero as "no PT leg". */
export async function readPTToken(
  reader: ContractReader,
  splitter: Hex,
  verseId: bigint,
): Promise<Hex> {
  return (await reader.read({
    address: splitter,
    abi: splitterAbi,
    functionName: 'getPT',
    args: [verseId],
  })) as Hex;
}

export type VerseSession = {
  client: ReturnType<typeof createPublicClient>;
  reader: ContractReader;
  contracts: Record<string, string>;
  verse: VerseAddresses;
  kernel: Hex;
  hook: Hex;
  launcher: Hex;
  eoa: Hex;
  chain: Chain;
  chainId: number;
  manifestVersion: string;
};

/**
 * Resolve everything a verse write needs in one shot: chain contracts, verse registry
 * (uAsset/memecoin/pol/vault/governor) and a provider-backed reader. Throws when the
 * chain is unsupported or the deployment is incomplete — callers surface the degrade copy.
 */
export async function resolveVerseSession(input: {
  request: Eip1193Request;
  chainId: number;
  eoa: Hex;
  verseId: bigint;
  /** Optional pre-built PublicClient (e.g. browser read channel with batch.multicall enabled). */
  publicClient?: PublicClient;
}): Promise<VerseSession> {
  const resolved = getClientChainConfig(input.chainId);
  if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') {
    throw new Error('outrun: chain not deployed');
  }
  const contracts = resolved.config.contracts.addresses;
  const launcher = contracts.MemeverseLauncher as Hex | undefined;
  const hook = contracts.MemeverseUniswapHook as Hex | undefined;
  const kernel = resolved.config.kernel7702Implementation as Hex;
  if (!launcher) throw new Error('outrun: launcher missing');
  if (!hook) throw new Error('outrun: hook missing');
  const client =
    input.publicClient ??
    createPublicClient({
      chain: resolved.config.viemChain,
      transport: custom({ request: input.request }),
    });
  const reader: ContractReader = {
    read: (readParams) => client.readContract(readParams) as Promise<unknown>,
  };
  const verse = await readVerseAddresses(reader, launcher, input.verseId);
  return {
    client,
    reader,
    contracts,
    verse,
    kernel,
    hook,
    launcher,
    eoa: input.eoa,
    chain: resolved.config.viemChain,
    chainId: input.chainId,
    manifestVersion: resolved.config.contracts.abiVersion,
  };
}

/** 浏览器会话的并存上限（链 + verse）：与 write-session.ts 的会话缓存同一款有界 Map。 */
const MAX_BROWSER_SESSIONS = 64;
const browserSessions = new Map<string, Promise<VerseSession>>();

/** Chain-scoped DISPLAY session: the same session shape over the browser RPC instead of
 *  the wallet provider — the view chain's quotes/ratios/balances are wallet-independent
 *  reads (a wallet on any chain, or none, must see the same page data). The session
 *  carries no identity: personal legs take the account as an explicit parameter.
 *
 *  Kept by `chain:verse`. Every quote, ratio and balance probe resolves a session on each
 *  polling cycle, and the tuple's addresses are deployment facts — registration writes
 *  uAsset/memecoin/pol, launch writes yieldVault/governor, and none is written again — so
 *  without the cache each cycle re-reads what it already knew, and a write's cold build
 *  pays that round on the click path. A session whose governance slots are still zero is
 *  not kept (launch has yet to fill them), and neither is a failed read. */
export async function resolveBrowserVerseSession(input: {
  chainId: number;
  verseId: bigint;
}): Promise<VerseSession> {
  const key = `${input.chainId}:${input.verseId}`;
  const cached = browserSessions.get(key);
  if (cached) return cached;
  const client = getBrowserReadClient(input.chainId);
  if (!client) throw new Error(`outrun: chain ${input.chainId} has no browser read client`);
  const pending = resolveVerseSession({
    request: client.request as unknown as Eip1193Request,
    publicClient: client,
    chainId: input.chainId,
    eoa: '0x0000000000000000000000000000000000000000',
    verseId: input.verseId,
  });
  browserSessions.set(key, pending);
  evictOldestIfOver(browserSessions, MAX_BROWSER_SESSIONS, key);
  const forget = (): void => {
    if (browserSessions.get(key) === pending) browserSessions.delete(key);
  };
  void pending.then((session) => {
    const vault = session.verse.yieldVault.toLowerCase();
    const governor = session.verse.governor.toLowerCase();
    if (vault === ZERO_ADDRESS || governor === ZERO_ADDRESS) forget();
  }, forget);
  return pending;
}
