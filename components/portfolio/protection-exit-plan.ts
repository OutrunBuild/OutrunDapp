// One-call protection-window exit planner (MemeverseExitHelper / A2).
//
// The launcher keys claims by msg.sender, so the user-context legs (claimNormalYT,
// claimNormalFees, redeemAuxiliaryLiquidity, redeemYT) run from the user's own account in the
// same atomic batch. MemeverseExitHelper then pulls the exact auxiliary-pool LP, PT and POL
// amounts and unwinds them on-chain. This module reads the click-time state, derives those
// amounts with the same integer formulas the contracts use, and quotes an end-to-end minimum
// for the helper's output check.

import type { Hex } from 'viem'

import { erc20ReadAbi, hookAbi, launcherAbi, splitterAbi } from '@/lib/web3/abis'
import {
  readLiquidityQuote,
  readStaticCall,
  type ContractReader,
} from '@/lib/web3/execution-reads'
import { hookPoolKey, poolIdOf } from '@/lib/web3/pool-quote'
import {
  approvalCall,
  claimNormalFeesCall,
  claimNormalYTCall,
  exitProtectionCall,
  redeemAuxiliaryLiquidityCall,
  redeemYtCall,
  type BatchExecution,
} from '@/lib/web3/session-actions'
import { getTokenDecimals, type VerseWriteContext } from '@/components/global/write-session'

export type ProtectionExitAmounts = {
  polUAssetLp: bigint
  ptUAssetLp: bigint
  ptPolLp: bigint
  pt: bigint
  pol: bigint
}

export type ProtectionExitSnapshot = {
  userFund: bigint
  isRedeemed: boolean
  totalNormalFunds: bigint
  auxLp: readonly [bigint, bigint, bigint]
  residualPol: bigint
  residualPt: bigint
  totalNormalClaimableYT: bigint
  normalYTClaimed: boolean
  feeAccUAsset: bigint
  feeAccPT: bigint
  feeClaimedUAsset: bigint
  feeClaimedPT: bigint
  balances: {
    polUAssetLp: bigint
    ptUAssetLp: bigint
    ptPolLp: bigint
    pt: bigint
    pol: bigint
    yt: bigint
  }
}

export type ProtectionExitDerivation = {
  includeYtClaim: boolean
  includeFeeClaim: boolean
  includeAuxClaim: boolean
  pendingFeeUAsset: bigint
  pendingFeePT: bigint
  ytClaim: bigint
  ytRedeem: bigint
  amounts: ProtectionExitAmounts
}

function mulDiv(value: bigint, numerator: bigint, denominator: bigint): bigint {
  return (value * numerator) / denominator
}

/** Pure derivation of the five helper amounts plus the user-context claim legs from the
 *  click-time snapshot. Mirrors MemeverseLiquidityImpl's redeemAuxiliaryLiquidity shares and
 *  SettlementImpl's claimNormalYT share (floor division). */
export function deriveProtectionExit(snapshot: ProtectionExitSnapshot): ProtectionExitDerivation {
  const { userFund, totalNormalFunds } = snapshot
  const hasShare = userFund > 0n && totalNormalFunds > 0n
  const includeAuxClaim = hasShare && !snapshot.isRedeemed
  const includeYtClaim = hasShare && !snapshot.normalYTClaimed
  const entitledFeeUAsset = hasShare
    ? mulDiv(snapshot.feeAccUAsset, userFund, totalNormalFunds)
    : 0n
  const entitledFeePT = hasShare ? mulDiv(snapshot.feeAccPT, userFund, totalNormalFunds) : 0n
  const pendingFeeUAsset =
    entitledFeeUAsset > snapshot.feeClaimedUAsset
      ? entitledFeeUAsset - snapshot.feeClaimedUAsset
      : 0n
  const pendingFeePT = entitledFeePT > snapshot.feeClaimedPT ? entitledFeePT - snapshot.feeClaimedPT : 0n
  const includeFeeClaim = hasShare && (pendingFeeUAsset > 0n || pendingFeePT > 0n)
  const auxShare: [bigint, bigint, bigint] = includeAuxClaim
    ? [
        mulDiv(snapshot.auxLp[0], userFund, totalNormalFunds),
        mulDiv(snapshot.auxLp[1], userFund, totalNormalFunds),
        mulDiv(snapshot.auxLp[2], userFund, totalNormalFunds),
      ]
    : [0n, 0n, 0n]
  const residualPol = includeAuxClaim ? mulDiv(snapshot.residualPol, userFund, totalNormalFunds) : 0n
  const residualPt = includeAuxClaim ? mulDiv(snapshot.residualPt, userFund, totalNormalFunds) : 0n
  const ytClaim = includeYtClaim
    ? mulDiv(snapshot.totalNormalClaimableYT, userFund, totalNormalFunds)
    : 0n
  return {
    includeYtClaim,
    includeFeeClaim,
    includeAuxClaim,
    pendingFeeUAsset,
    pendingFeePT,
    ytClaim,
    ytRedeem: snapshot.balances.yt + ytClaim,
    amounts: {
      polUAssetLp: snapshot.balances.polUAssetLp + auxShare[0],
      ptUAssetLp: snapshot.balances.ptUAssetLp + auxShare[1],
      ptPolLp: snapshot.balances.ptPolLp + auxShare[2],
      pt: snapshot.balances.pt + residualPt,
      pol: snapshot.balances.pol + residualPol,
    },
  }
}

function asTuple(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) return value
  if (value != null && typeof value === 'object') return Object.values(value as object)
  throw new Error('outrun: unexpected tuple read shape')
}

function asBig(value: unknown): bigint {
  if (typeof value === 'bigint') return value
  if (typeof value === 'number' || typeof value === 'string') return BigInt(value)
  throw new Error('outrun: unexpected integer read')
}

function asBool(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  throw new Error('outrun: unexpected boolean read')
}

function asAddress(value: unknown): Hex {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new Error('outrun: unexpected address read')
  }
  return value as Hex
}

export type ProtectionExitActionName =
  | 'claimNormalYT'
  | 'claimNormalFees'
  | 'redeemAuxiliaryLiquidity'
  | 'redeemYT'
  | 'exitProtection'

export type ProtectionExitPlan = {
  verseId: bigint
  amounts: ProtectionExitAmounts
  ytAmount: bigint
  tokens: { uAsset: Hex; memecoin: Hex; pol: Hex; pt: Hex; yt: Hex }
  decimals: { uAsset: number; memecoin: number }
  /** Approvals to MemeverseExitHelper for every non-zero pulled token amount. */
  approvals: BatchExecution[]
  /** User-context claim legs + YT redemption; the helper call rides as `action`. */
  preActions: BatchExecution[]
  action: BatchExecution
  actionName: ProtectionExitActionName
  /** Expected helper outputs (before slippage) and the end-to-end minimums. */
  expected: { uAssetOut: bigint; memecoinOut: bigint }
  minUAssetOut: bigint
  minMemecoinOut: bigint
  deadline: bigint
}

type ExitTokens = {
  pt: Hex
  yt: Hex
  polUAssetLp: Hex
  ptUAssetLp: Hex
  ptPolLp: Hex
}

/** Resolves the three deployment-constant token addresses (PT/YT and the three auxiliary-pool
 *  LP tokens) through the static-read cache; prefetch warms this on dialog open. */
async function resolveExitTokens(
  reader: ContractReader,
  chainId: number,
  splitter: Hex,
  hook: Hex,
  uAsset: Hex,
  pol: Hex,
  verseId: bigint,
): Promise<ExitTokens> {
  const [ptRaw, ytRaw] = await Promise.all([
    readStaticCall<Hex>(reader, chainId, {
      address: splitter,
      abi: splitterAbi,
      functionName: 'getPT',
      args: [verseId],
    }),
    readStaticCall<Hex>(reader, chainId, {
      address: splitter,
      abi: splitterAbi,
      functionName: 'getYT',
      args: [verseId],
    }),
  ])
  const pt = asAddress(ptRaw)
  const yt = asAddress(ytRaw)
  const hookPoolId = (tokenA: Hex, tokenB: Hex): Hex =>
    poolIdOf(hookPoolKey(tokenA, tokenB, hook))
  const [polUAssetLpRaw, ptUAssetLpRaw, ptPolLpRaw] = await Promise.all([
    readStaticCall<Hex>(reader, chainId, {
      address: hook,
      abi: hookAbi,
      functionName: 'liquidityTokenOf',
      args: [hookPoolId(pol, uAsset)],
    }),
    readStaticCall<Hex>(reader, chainId, {
      address: hook,
      abi: hookAbi,
      functionName: 'liquidityTokenOf',
      args: [hookPoolId(pt, uAsset)],
    }),
    readStaticCall<Hex>(reader, chainId, {
      address: hook,
      abi: hookAbi,
      functionName: 'liquidityTokenOf',
      args: [hookPoolId(pt, pol)],
    }),
  ])
  return {
    pt,
    yt,
    polUAssetLp: asAddress(polUAssetLpRaw),
    ptUAssetLp: asAddress(ptUAssetLpRaw),
    ptPolLp: asAddress(ptPolLpRaw),
  }
}

/** Warms the deployment-constant exit addresses + memecoin decimals on dialog open, so the
 *  click path only pays for genuinely dynamic dependency layers. */
export async function prefetchProtectionExitStatics(
  session: VerseWriteContext,
  verseId: bigint,
): Promise<void> {
  const splitter = session.contracts.POLSplitter as Hex | undefined
  if (!splitter) return
  const { uAsset, pol, memecoin } = session.verse
  await Promise.all([
    resolveExitTokens(
      session.reader,
      session.chainId,
      splitter,
      session.hook,
      uAsset,
      pol,
      verseId,
    ),
    getTokenDecimals(session.reader, session.chainId, memecoin),
  ])
}

/** Reads the click-time state and assembles the one-call exit batch. Returns null when the
 *  wallet has nothing left to exit in this verse (no claims, no balances). */
export async function buildProtectionExitPlan(input: {
  session: VerseWriteContext
  verseId: bigint
  eoa: Hex
  slippageBps: number
  deadline: bigint
}): Promise<ProtectionExitPlan | null> {
  const { session, verseId, eoa, slippageBps, deadline } = input
  const reader: ContractReader = session.reader
  const launcher = session.launcher
  const splitter = session.contracts.POLSplitter as Hex | undefined
  const router = session.contracts.MemeverseSwapRouter as Hex | undefined
  const helper = session.contracts.MemeverseExitHelper as Hex | undefined
  const hook = session.hook
  if (!splitter || !router || !helper) throw new Error('outrun: exit contracts missing')

  const { uAsset, memecoin, pol } = session.verse
  const { pt, yt, polUAssetLp, ptUAssetLp, ptPolLp } = await resolveExitTokens(
    reader,
    session.chainId,
    splitter,
    hook,
    uAsset,
    pol,
    verseId,
  )

  const readBalance = async (token: Hex): Promise<bigint> =>
    asBig(
      await reader.read({
        address: token,
        abi: erc20ReadAbi,
        functionName: 'balanceOf',
        args: [eoa],
      }),
    )

  // Dependency layer 1: every click-time dynamic read whose address is already known.
  const [
    genesisRaw,
    totalNormalRaw,
    auxRaw,
    residualRaw,
    ytClaimableRaw,
    ytClaimedRaw,
    feeStateRaw,
    feeClaimRaw,
    splitInfoRaw,
    polBal,
    ptBal,
    ytBal,
    ytTotalSupplyRaw,
    polUAssetLpBal,
    ptUAssetLpBal,
    ptPolLpBal,
    memecoinDecimals,
  ] = await Promise.all([
    reader.read({
      address: launcher,
      abi: launcherAbi,
      functionName: 'userGenesisData',
      args: [verseId, eoa],
    }),
    reader.read({
      address: launcher,
      abi: launcherAbi,
      functionName: 'totalNormalFunds',
      args: [verseId],
    }),
    reader.read({
      address: launcher,
      abi: launcherAbi,
      functionName: 'auxiliaryLiquidities',
      args: [verseId],
    }),
    reader.read({
      address: launcher,
      abi: launcherAbi,
      functionName: 'bootstrapResidualClaims',
      args: [verseId],
    }),
    reader.read({
      address: launcher,
      abi: launcherAbi,
      functionName: 'totalNormalClaimableYT',
      args: [verseId],
    }),
    reader.read({
      address: launcher,
      abi: launcherAbi,
      functionName: 'normalYTClaimed',
      args: [verseId, eoa],
    }),
    reader.read({
      address: launcher,
      abi: launcherAbi,
      functionName: 'normalFeeStates',
      args: [verseId],
    }),
    reader.read({
      address: launcher,
      abi: launcherAbi,
      functionName: 'userNormalFeeClaims',
      args: [verseId, eoa],
    }),
    reader.read({
      address: splitter,
      abi: splitterAbi,
      functionName: 'splitInfos',
      args: [verseId],
    }),
    readBalance(pol),
    readBalance(pt),
    readBalance(yt),
    reader.read({ address: yt, abi: erc20ReadAbi, functionName: 'totalSupply' }),
    readBalance(polUAssetLp),
    readBalance(ptUAssetLp),
    readBalance(ptPolLp),
    getTokenDecimals(reader, session.chainId, memecoin),
  ])

  const genesis = asTuple(genesisRaw)
  const aux = asTuple(auxRaw)
  const residual = asTuple(residualRaw)
  const feeState = asTuple(feeStateRaw)
  const feeClaim = asTuple(feeClaimRaw)
  const splitInfo = asTuple(splitInfoRaw)
  const settlementMemecoin = asBig(splitInfo[7])
  const ytTotalSupply = asBig(ytTotalSupplyRaw)

  const derived = deriveProtectionExit({
    userFund: asBig(genesis[0]),
    isRedeemed: asBool(genesis[2]),
    totalNormalFunds: asBig(totalNormalRaw),
    auxLp: [asBig(aux[0]), asBig(aux[1]), asBig(aux[2])],
    residualPol: asBig(residual[0]),
    residualPt: asBig(residual[1]),
    totalNormalClaimableYT: asBig(ytClaimableRaw),
    normalYTClaimed: asBool(ytClaimedRaw),
    feeAccUAsset: asBig(feeState[0]),
    feeAccPT: asBig(feeState[1]),
    feeClaimedUAsset: asBig(feeClaim[0]),
    feeClaimedPT: asBig(feeClaim[1]),
    balances: {
      polUAssetLp: polUAssetLpBal,
      ptUAssetLp: ptUAssetLpBal,
      ptPolLp: ptPolLpBal,
      pt: ptBal,
      pol: polBal,
      yt: ytBal,
    },
  })

  const { amounts, ytRedeem, pendingFeeUAsset, pendingFeePT } = derived
  const hasHelperAmount =
    amounts.polUAssetLp > 0n ||
    amounts.ptUAssetLp > 0n ||
    amounts.ptPolLp > 0n ||
    amounts.pt > 0n ||
    amounts.pol > 0n
  if (
    !hasHelperAmount &&
    !derived.includeYtClaim &&
    !derived.includeFeeClaim &&
    !derived.includeAuxClaim &&
    ytRedeem === 0n
  ) {
    return null
  }

  // Dependency layer 2: LP quotes plus the PT-fee / YT dust previews. Zero-preview dust is
  // filtered here so neither redeemPT nor redeemYT can revert the atomic batch.
  const [lpPolUAsset, lpPtUAsset, lpPtPol, feePtPreview, ytUAssetPreview] = await Promise.all([
    amounts.polUAssetLp > 0n
      ? readLiquidityQuote(reader, router, pol, uAsset, amounts.polUAssetLp)
      : Promise.resolve({ amountA: 0n, amountB: 0n }),
    amounts.ptUAssetLp > 0n
      ? readLiquidityQuote(reader, router, pt, uAsset, amounts.ptUAssetLp)
      : Promise.resolve({ amountA: 0n, amountB: 0n }),
    amounts.ptPolLp > 0n
      ? readLiquidityQuote(reader, router, pt, pol, amounts.ptPolLp)
      : Promise.resolve({ amountA: 0n, amountB: 0n }),
    pendingFeePT > 0n
      ? reader
          .read({
            address: splitter,
            abi: splitterAbi,
            functionName: 'previewPTToUAsset',
            args: [verseId, pendingFeePT],
          })
          .then(asBig)
      : Promise.resolve(0n),
    ytRedeem > 0n
      ? reader
          .read({
            address: splitter,
            abi: splitterAbi,
            functionName: 'previewRedeemYTUAsset',
            args: [verseId, ytRedeem],
          })
          .then(asBig)
      : Promise.resolve(0n),
  ])
  const ytMemecoinPreview =
    ytRedeem > 0n && ytTotalSupply > 0n
      ? mulDiv(settlementMemecoin, ytRedeem, ytTotalSupply)
      : 0n
  const ytRedeemAmount =
    ytRedeem > 0n && (ytUAssetPreview > 0n || ytMemecoinPreview > 0n) ? ytRedeem : 0n
  const includeFeeClaim =
    derived.includeFeeClaim &&
    (pendingFeeUAsset > 0n || (pendingFeePT > 0n && feePtPreview > 0n))
  const hasClaims = derived.includeYtClaim || includeFeeClaim || derived.includeAuxClaim
  if (!hasHelperAmount && !hasClaims && ytRedeemAmount === 0n) return null

  // Dependency layer 3: PT and main-pool outputs depend on the layer-2 LP proceeds.
  const totalPt = amounts.pt + lpPtUAsset.amountA + lpPtPol.amountA
  const totalPol = amounts.pol + lpPolUAsset.amountA + lpPtPol.amountB
  const [ptUAssetOut, mainOut] = await Promise.all([
    totalPt > 0n
      ? reader
          .read({
            address: splitter,
            abi: splitterAbi,
            functionName: 'previewPTToUAsset',
            args: [verseId, totalPt],
          })
          .then(asBig)
      : Promise.resolve(0n),
    totalPol > 0n
      ? readLiquidityQuote(reader, router, memecoin, uAsset, totalPol)
      : Promise.resolve({ amountA: 0n, amountB: 0n }),
  ])
  const expected = {
    uAssetOut: lpPolUAsset.amountB + lpPtUAsset.amountB + ptUAssetOut + mainOut.amountB,
    memecoinOut: mainOut.amountA,
  }
  const keepBps = BigInt(Math.max(0, 10_000 - slippageBps))
  const minUAssetOut = (expected.uAssetOut * keepBps) / 10_000n
  const minMemecoinOut = (expected.memecoinOut * keepBps) / 10_000n

  const approvals: BatchExecution[] = []
  for (const [token, amount] of [
    [polUAssetLp, amounts.polUAssetLp],
    [ptUAssetLp, amounts.ptUAssetLp],
    [ptPolLp, amounts.ptPolLp],
    [pt, amounts.pt],
    [pol, amounts.pol],
  ] as const) {
    if (amount > 0n) approvals.push(approvalCall(token, helper, amount))
  }

  const legs: BatchExecution[] = []
  let actionName: ProtectionExitActionName | null = null
  if (derived.includeYtClaim) {
    legs.push(claimNormalYTCall(launcher, verseId))
    actionName = 'claimNormalYT'
  }
  if (includeFeeClaim) {
    legs.push(claimNormalFeesCall(launcher, verseId))
    actionName = 'claimNormalFees'
  }
  if (derived.includeAuxClaim) {
    legs.push(redeemAuxiliaryLiquidityCall(launcher, verseId))
    actionName = 'redeemAuxiliaryLiquidity'
  }
  if (ytRedeemAmount > 0n) {
    legs.push(redeemYtCall(splitter, { verseId, ytAmount: ytRedeemAmount, to: eoa }))
    actionName = 'redeemYT'
  }
  if (hasHelperAmount) {
    legs.push(
      exitProtectionCall(helper, {
        verseId,
        amounts,
        minUAssetOut,
        minMemecoinOut,
        deadline,
      }),
    )
    actionName = 'exitProtection'
  }
  if (legs.length === 0 || actionName === null) return null
  const action = legs[legs.length - 1]
  const preActions = legs.slice(0, -1)

  return {
    verseId,
    amounts,
    ytAmount: ytRedeemAmount,
    tokens: { uAsset, memecoin, pol, pt, yt },
    decimals: { uAsset: session.uAssetDecimals, memecoin: memecoinDecimals },
    approvals,
    preActions,
    action,
    actionName,
    expected,
    minUAssetOut,
    minMemecoinOut,
    deadline,
  }
}
