// each builder returns one Router (or Hook/Faucet/PSM/USR/Governor) call; the caller wraps
// it as the Router leg of buildSessionBatch (approvals? → action, with the hook's
// begin/end session guards only on swapSession paths).
// Amounts are bigint base units; the dialogs convert display strings before calling in.
import { encodeFunctionData, type Hex } from 'viem';

import { erc20ReadAbi } from './abis/erc20-read';
import { exitHelperAbi } from './abis/exit-helper';
import { faucetAbi } from './abis/faucet';
import { hookAbi } from './abis/hook';
import { incentivizerAbi } from './abis/incentivizer';
import { interoperationAbi } from './abis/interoperation';
import { launcherAbi } from './abis/launcher';
import { outrunRouterAbi } from './abis/outrun-router';
import { polendAbi } from './abis/polend';
import { psmAbi } from './abis/psm';
import { referralRegistryAbi } from './abis/referral-registry';
import { registrarOmnichainAbi } from './abis/registrar-omnichain';
import { registrationCenterAbi } from './abis/registration-center';
import { splitterAbi } from './abis/splitter';
import { stakingPositionAbi } from './abis/staking-position';
import { swapRouterAbi } from './abis/swap-router';
import { uAssetOftAbi } from './abis/u-asset-oft';
import { usrVaultAbi } from './abis/usr-vault';
import { yieldVaultAbi } from './abis/yield-vault';
import { ytFlashRouterAbi } from './abis/yt-flash-router';
import { buildSessionBatch, encodeKernelExecute, type BatchExecution } from './kernel';

export type { BatchExecution };

/** ERC20 approve leg (exact default; unlimited only when the caller passes maxUint256). */
export function approvalCall(token: Hex, spender: Hex, amount: bigint): BatchExecution {
  return {
    target: token,
    value: 0n,
    callData: encodeFunctionData({
      abi: erc20ReadAbi,
      functionName: 'approve',
      args: [spender, amount],
    }),
  };
}

export function beginSessionCall(hook: Hex): BatchExecution {
  return {
    target: hook,
    value: 0n,
    callData: encodeFunctionData({ abi: hookAbi, functionName: 'beginAccountSession' }),
  };
}

export function endSessionCall(hook: Hex): BatchExecution {
  return {
    target: hook,
    value: 0n,
    callData: encodeFunctionData({ abi: hookAbi, functionName: 'endAccountSession' }),
  };
}

export type PoolKey = {
  currency0: Hex;
  currency1: Hex;
  fee: number;
  tickSpacing: number;
  hooks: Hex;
};

// Uniswap v4 TickMath bounds (canonical constants).
export const MIN_SQRT_PRICE_X96 = 4295128739n;
export const MAX_SQRT_PRICE_X96 = 1461446703485210103287273052203988822378723970342n;

export function limitForDirection(zeroForOne: boolean): bigint {
  return zeroForOne ? MIN_SQRT_PRICE_X96 + 1n : MAX_SQRT_PRICE_X96 - 1n;
}

export type ExactInputSwap = {
  key: PoolKey;
  zeroForOne: boolean;
  amountIn: bigint;
  amountOutMinimum: bigint;
  recipient: Hex;
  deadline: bigint;
  hookData?: Hex;
};

/** Exact-input swap leg: amountInMaximum is 0, protection rides amountOutMinimum (§source.memeverse.swap-integration §3.1). */
export function swapExactInputCall(router: Hex, swap: ExactInputSwap): BatchExecution {
  return {
    target: router,
    value: 0n,
    callData: encodeFunctionData({
      abi: swapRouterAbi,
      functionName: 'swap',
      args: [
        {
          currency0: swap.key.currency0,
          currency1: swap.key.currency1,
          fee: swap.key.fee,
          tickSpacing: swap.key.tickSpacing,
          hooks: swap.key.hooks,
        },
        {
          zeroForOne: swap.zeroForOne,
          amountSpecified: -swap.amountIn,
          sqrtPriceLimitX96: limitForDirection(swap.zeroForOne),
        },
        swap.recipient,
        swap.deadline,
        swap.amountOutMinimum,
        0n,
        swap.hookData ?? '0x',
      ],
    }),
  };
}

export type ReserveSwapLeg = {
  key: PoolKey;
  zeroForOne: boolean;
  /** Exact memecoin input pulled from the caller */
  amountIn: bigint;
  /** Floor on the swap leg's uAsset output */
  minUAssetOut: bigint;
  /** Peg Stability Module that redeems the uAsset into its bound reserve token */
  psm: Hex;
  /** Reserve token the caller expects the PSM to pay out (checked on-chain) */
  reserveToken: Hex;
  /** Floor on the reserve amount delivered to `recipient` */
  minReserveOut: bigint;
  recipient: Hex;
  deadline: bigint;
  hookData?: Hex;
};

/** Memecoin → uAsset swap plus PSM redemption in one Router call (exact-input semantics):
 *  the router swaps `amountIn` into its own balance and redeems exactly that balance delta, so
 *  nothing but this call's output reaches the PSM. The two floors carry all slippage — the
 *  swap leg is floored on uAsset and the redemption on reserve output. */
export function swapExactInToReserveCall(router: Hex, leg: ReserveSwapLeg): BatchExecution {
  return {
    target: router,
    value: 0n,
    callData: encodeFunctionData({
      abi: swapRouterAbi,
      functionName: 'swapExactInToReserve',
      args: [
        {
          currency0: leg.key.currency0,
          currency1: leg.key.currency1,
          fee: leg.key.fee,
          tickSpacing: leg.key.tickSpacing,
          hooks: leg.key.hooks,
        },
        leg.amountIn,
        leg.minUAssetOut,
        leg.psm,
        leg.reserveToken,
        leg.minReserveOut,
        leg.recipient,
        leg.deadline,
        leg.hookData ?? '0x',
      ],
    }),
  };
}

export function addLiquidityCall(
  router: Hex,
  input: {
    currency0: Hex;
    currency1: Hex;
    amount0Desired: bigint;
    amount1Desired: bigint;
    amount0Min: bigint;
    amount1Min: bigint;
    to: Hex;
    deadline: bigint;
  },
): BatchExecution {
  return {
    target: router,
    value: 0n,
    callData: encodeFunctionData({
      abi: swapRouterAbi,
      functionName: 'addLiquidity',
      args: [
        input.currency0,
        input.currency1,
        input.amount0Desired,
        input.amount1Desired,
        input.amount0Min,
        input.amount1Min,
        input.to,
        input.deadline,
      ],
    }),
  };
}

export function removeLiquidityCall(
  router: Hex,
  input: {
    currency0: Hex;
    currency1: Hex;
    liquidity: bigint;
    amount0Min: bigint;
    amount1Min: bigint;
    to: Hex;
    deadline: bigint;
  },
): BatchExecution {
  return {
    target: router,
    value: 0n,
    callData: encodeFunctionData({
      abi: swapRouterAbi,
      functionName: 'removeLiquidity',
      args: [
        input.currency0,
        input.currency1,
        input.liquidity,
        input.amount0Min,
        input.amount1Min,
        input.to,
        input.deadline,
      ],
    }),
  };
}

export function genesisCall(
  launcher: Hex,
  input: { verseId: bigint; amountInUAsset: bigint; user: Hex },
): BatchExecution {
  return {
    target: launcher,
    value: 0n,
    callData: encodeFunctionData({
      abi: launcherAbi,
      functionName: 'genesis',
      args: [input.verseId, input.amountInUAsset, input.user],
    }),
  };
}

// IOutrunRouter.FundSource — combined-entrypoint funding sources (router ABI).
export const FUND_SOURCE = {
  UAsset: 0,
  Psm: 1,
  Stake: 2,
} as const;

export type FundSourceId = (typeof FUND_SOURCE)[keyof typeof FUND_SOURCE];

/** FundInput: zero-address token/sp placeholders; the min floors are Stake-source-only
 * (ABI tuple encodes field by field). Non-zero unused fields revert FundFieldMustBeZero. */
export type FundInput = {
  source: FundSourceId;
  token: Hex;
  amount: bigint;
  sp: Hex;
  minSyOut: bigint;
  minUAssetMinted: bigint;
};

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as Hex;

export function fundUAssetInput(amount: bigint): FundInput {
  return {
    source: FUND_SOURCE.UAsset,
    token: ZERO_ADDRESS,
    amount,
    sp: ZERO_ADDRESS,
    minSyOut: 0n,
    minUAssetMinted: 0n,
  };
}

/** Psm leg (IOutrunRouter FundInput): token = the PSM reserve token the router mints uAsset
 * through; sp and both floors stay zero (FundFieldMustBeZero). */
export function fundPsmInput(reserveToken: Hex, amount: bigint): FundInput {
  return {
    source: FUND_SOURCE.Psm,
    token: reserveToken,
    amount,
    sp: ZERO_ADDRESS,
    minSyOut: 0n,
    minUAssetMinted: 0n,
  };
}

/** Stake leg: token converts through the SP's SY (genesisByToken parity). minSyOut 0 disables the
 * deposit floor and minUAssetMinted 0 the mint floor — v1 has no slippage slot and the mint is
 * value-parity, so both stay disabled. */
export function fundStakeInput(sp: Hex, tokenIn: Hex, amount: bigint): FundInput {
  return {
    source: FUND_SOURCE.Stake,
    token: tokenIn,
    amount,
    sp,
    minSyOut: 0n,
    minUAssetMinted: 0n,
  };
}

/** Combined genesis+preorder entry (IOutrunRouter genesisAndPreorder): both legs pull the
 * raise uAsset from the session account, so the approval spender is the router. */
export function genesisAndPreorderCall(
  router: Hex,
  input: { verseId: bigint; genesis: FundInput; preorder: FundInput; user: Hex },
): BatchExecution {
  return {
    target: router,
    value: 0n,
    callData: encodeFunctionData({
      abi: outrunRouterAbi,
      functionName: 'genesisAndPreorder',
      args: [input.verseId, input.genesis, input.preorder, input.user],
    }),
  };
}

/** Leveraged combined entry (IOutrunRouter leveragedGenesisAndPreorder): the interest leg
 * funds per route (credit escrow or uAsset-direct) and the preorder leg stays uAsset. */
export function leveragedGenesisAndPreorderCall(
  router: Hex,
  input: { verseId: bigint; genesis: FundInput; preorder: FundInput; user: Hex },
): BatchExecution {
  return {
    target: router,
    value: 0n,
    callData: encodeFunctionData({
      abi: outrunRouterAbi,
      functionName: 'leveragedGenesisAndPreorder',
      args: [input.verseId, input.genesis, input.preorder, input.user],
    }),
  };
}

/** Dedicated credit genesis + uAsset preorder path: the caller's Credit is pulled by POLend,
 * while the Router pulls only the preorder uAsset. */
export function creditGenesisAndPreorderByUAssetCall(
  router: Hex,
  input: { verseId: bigint; creditAmount: bigint; preorderAmount: bigint },
): BatchExecution {
  return {
    target: router,
    value: 0n,
    callData: encodeFunctionData({
      abi: outrunRouterAbi,
      functionName: 'leveragedGenesisWithCreditAndPreorderByUAsset',
      args: [input.verseId, input.creditAmount, input.preorderAmount],
    }),
  };
}

/** Dedicated credit genesis + PSM preorder path: native reserve calls attach `amountIn` as
 * value and grant no ERC20 approval; ERC20 reserves are pulled by the Router. */
export function creditGenesisAndPreorderByPsmCall(
  router: Hex,
  input: { verseId: bigint; creditAmount: bigint; reserveToken: Hex; amountIn: bigint },
): BatchExecution {
  const isNative = input.reserveToken.toLowerCase() === ZERO_ADDRESS;
  return {
    target: router,
    value: isNative ? input.amountIn : 0n,
    callData: encodeFunctionData({
      abi: outrunRouterAbi,
      functionName: 'leveragedGenesisWithCreditAndPreorderByPSM',
      args: [input.verseId, input.creditAmount, input.reserveToken, input.amountIn],
    }),
  };
}

export function preorderCall(
  launcher: Hex,
  input: { verseId: bigint; amountInUAsset: bigint; user: Hex },
): BatchExecution {
  return {
    target: launcher,
    value: 0n,
    callData: encodeFunctionData({
      abi: launcherAbi,
      functionName: 'preorder',
      args: [input.verseId, input.amountInUAsset, input.user],
    }),
  };
}

export function refundCall(launcher: Hex, verseId: bigint): BatchExecution {
  return {
    target: launcher,
    value: 0n,
    callData: encodeFunctionData({ abi: launcherAbi, functionName: 'refund', args: [verseId] }),
  };
}

/** Permissionless stage advance (anyone calls; the facade routes Genesis→Locked/Refund and
 *  Locked→Unlocked adaptively) — the End Genesis CTA's single leg. */
export function changeStageCall(launcher: Hex, verseId: bigint): BatchExecution {
  return {
    target: launcher,
    value: 0n,
    callData: encodeFunctionData({
      abi: launcherAbi,
      functionName: 'changeStage',
      args: [verseId],
    }),
  };
}

export function refundPreorderCall(launcher: Hex, verseId: bigint): BatchExecution {
  return {
    target: launcher,
    value: 0n,
    callData: encodeFunctionData({
      abi: launcherAbi,
      functionName: 'refundPreorder',
      args: [verseId],
    }),
  };
}

/** Refund-stage leverage-interest leg (IPOLend.claimRefund): refunds the caller's real
 * uAsset interest and GenesisCredit interest (POLendUpgradeable.sol:531 — pays `to`,
 * judges on either ledger being non-zero). Lives beside the launcher legs it batches with. */
export function claimRefundCall(polend: Hex, input: { verseId: bigint; to: Hex }): BatchExecution {
  return {
    target: polend,
    value: 0n,
    callData: encodeFunctionData({
      abi: polendAbi,
      functionName: 'claimRefund',
      args: [input.verseId, input.to],
    }),
  };
}

export function claimPreorderCall(launcher: Hex, verseId: bigint): BatchExecution {
  return {
    target: launcher,
    value: 0n,
    callData: encodeFunctionData({
      abi: launcherAbi,
      functionName: 'claimUnlockedPreorderMemecoin',
      args: [verseId],
    }),
  };
}

/** One-call full protection-window exit via MemeverseExitHelper: pulls the caller's auxiliary
 *  LP shares, PT and POL, removes the three auxiliary pools, redeems PT/POL, and forwards the
 *  resulting uAsset/memecoin to the caller after the end-to-end minimum check. Claims and YT
 *  redemption are user-context legs that ride the same batch before this action. */
export function exitProtectionCall(
  helper: Hex,
  input: {
    verseId: bigint;
    amounts: {
      polUAssetLp: bigint;
      ptUAssetLp: bigint;
      ptPolLp: bigint;
      pt: bigint;
      pol: bigint;
    };
    minUAssetOut: bigint;
    minMemecoinOut: bigint;
    deadline: bigint;
  },
): BatchExecution {
  return {
    target: helper,
    value: 0n,
    callData: encodeFunctionData({
      abi: exitHelperAbi,
      functionName: 'exitProtection',
      args: [
        input.verseId,
        {
          polUAssetLp: input.amounts.polUAssetLp,
          ptUAssetLp: input.amounts.ptUAssetLp,
          ptPolLp: input.amounts.ptPolLp,
          pt: input.amounts.pt,
          pol: input.amounts.pol,
        },
        {
          minUAssetOut: input.minUAssetOut,
          minMemecoinOut: input.minMemecoinOut,
          deadline: input.deadline,
        },
      ],
    }),
  };
}

/** One-shot initial-YT claim (SettlementImpl: totalNormalClaimableYT × userFund ÷ totalNormalFunds). */
export function claimNormalYTCall(launcher: Hex, verseId: bigint): BatchExecution {
  return {
    target: launcher,
    value: 0n,
    callData: encodeFunctionData({
      abi: launcherAbi,
      functionName: 'claimNormalYT',
      args: [verseId],
    }),
  };
}

/** Auxiliary-pool fee-share claim (uAsset + PT legs, one tx). */
export function claimNormalFeesCall(launcher: Hex, verseId: bigint): BatchExecution {
  return {
    target: launcher,
    value: 0n,
    callData: encodeFunctionData({
      abi: launcherAbi,
      functionName: 'claimNormalFees',
      args: [verseId],
    }),
  };
}

/** Auxiliary-pool LP + normal residual claim (one-shot, flips `isRedeemed` on the launcher). */
export function redeemAuxiliaryLiquidityCall(launcher: Hex, verseId: bigint): BatchExecution {
  return {
    target: launcher,
    value: 0n,
    callData: encodeFunctionData({
      abi: launcherAbi,
      functionName: 'redeemAuxiliaryLiquidity',
      args: [verseId],
    }),
  };
}

/** Protocol fee settle (DAO panel): anyone may sweep the launcher-held pool fees and
 *  distribute them (treasury / yield vault / genesis participants' share into the claim
 *  pool / POL burn); the caller pockets the executor reward (rewardReceiver = caller).
 *  `value` is the cross-chain distribution quote (FeePreviewReader.quoteDistributionLzFee;
 *  zero on the local-treasury path). */
export function redeemFeesCall(
  launcher: Hex,
  verseId: bigint,
  receiver: Hex,
  value = 0n,
): BatchExecution {
  return {
    target: launcher,
    value,
    callData: encodeFunctionData({
      abi: launcherAbi,
      functionName: 'redeemAndDistributeFees',
      args: [verseId, receiver],
    }),
  };
}

/** Permissionless cycle finalize (DAO panel): anyone may call
 *  GovernanceCycleIncentivizer.finalizeCurrentCycle once the cycle has ended — no amount and
 *  no receiver argument; the contract closes the current cycle and starts the next one. */
export function finalizeCurrentCycleCall(incentivizer: Hex): BatchExecution {
  return {
    target: incentivizer,
    value: 0n,
    callData: encodeFunctionData({
      abi: incentivizerAbi,
      functionName: 'finalizeCurrentCycle',
      args: [],
    }),
  };
}

/** Cycle reward claim (DAO panel): GovernanceCycleIncentivizer.claimReward pays the caller's
 *  pro-rata share of the immediately previous cycle only into msg.sender — no parameters, no
 *  receiver override (governance-yield-details §8/§8.1). Reverts NoRewardsToClaim when the
 *  caller cast no votes in that cycle. */
export function claimRewardCall(incentivizer: Hex): BatchExecution {
  return {
    target: incentivizer,
    value: 0n,
    callData: encodeFunctionData({
      abi: incentivizerAbi,
      functionName: 'claimReward',
      args: [],
    }),
  };
}

/** LP-fee claim: fees crystallize to the msg.sender's LP position only — the recipient is a
 *  forwarding address, never an alternative owner (Hook: "Fee ownership is derived strictly
 *  from msg.sender"). */
export function claimLpFeesCall(hook: Hex, key: PoolKey, recipient: Hex): BatchExecution {
  return {
    target: hook,
    value: 0n,
    callData: encodeFunctionData({
      abi: hookAbi,
      functionName: 'claimFeesCore',
      args: [
        {
          key: {
            currency0: key.currency0,
            currency1: key.currency1,
            fee: key.fee,
            tickSpacing: key.tickSpacing,
            hooks: key.hooks,
          },
          recipient,
        },
      ],
    }),
  };
}

export function mintPolCall(
  launcher: Hex,
  input: {
    verseId: bigint;
    amountInUAssetDesired: bigint;
    amountInMemecoinDesired: bigint;
    amountInUAssetMin: bigint;
    amountInMemecoinMin: bigint;
    amountOutDesired: bigint;
    deadline: bigint;
  },
): BatchExecution {
  return {
    target: launcher,
    value: 0n,
    callData: encodeFunctionData({
      abi: launcherAbi,
      functionName: 'mintPOLToken',
      args: [
        input.verseId,
        input.amountInUAssetDesired,
        input.amountInMemecoinDesired,
        input.amountInUAssetMin,
        input.amountInMemecoinMin,
        input.amountOutDesired,
        input.deadline,
      ],
    }),
  };
}

export function redeemMemecoinLiquidityCall(
  launcher: Hex,
  input: { verseId: bigint; amountInPOL: bigint },
): BatchExecution {
  // LP-transfer overload (MemeverseLauncherUpgradeable.sol:584): it takes `unwrap` and requires
  // it false — the zero-slippage 1:1 path. The launcher ABI also carries the 6-param unwrap
  // overload, so a 2-arg call matches neither and never encodes.
  return {
    target: launcher,
    value: 0n,
    callData: encodeFunctionData({
      abi: launcherAbi,
      functionName: 'redeemMemecoinLiquidity',
      args: [input.verseId, input.amountInPOL, false],
    }),
  };
}

/** Unwrap overload: splits into memecoin+uAsset with slippage protection (6 params). */
export function redeemMemecoinLiquidityUnwrapCall(
  launcher: Hex,
  input: {
    verseId: bigint;
    amountInPOL: bigint;
    amount0Min: bigint;
    amount1Min: bigint;
    deadline: bigint;
  },
): BatchExecution {
  // Overload disambiguation by arity (viem 2.55 takes plain names only).
  const overload = (launcherAbi as readonly unknown[]).filter(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      (entry as { type?: unknown }).type === 'function' &&
      (entry as { name?: unknown }).name === 'redeemMemecoinLiquidity' &&
      ((entry as { inputs?: unknown }).inputs as readonly unknown[]).length === 6,
  );
  return {
    target: launcher,
    value: 0n,
    callData: encodeFunctionData({
      abi: overload as typeof launcherAbi,
      functionName: 'redeemMemecoinLiquidity',
      args: [
        input.verseId,
        input.amountInPOL,
        true,
        input.amount0Min,
        input.amount1Min,
        input.deadline,
      ],
    }),
  };
}

type RegistrationParam = {
  name: string;
  symbol: string;
  uri: string;
  desc: string;
  communities: string[];
  durationDays: bigint;
  omnichainIds: number[];
  uAsset: Hex;
  flashGenesis: boolean;
};

function registrationParamArgs(param: RegistrationParam) {
  return {
    name: param.name,
    symbol: param.symbol,
    uri: param.uri,
    desc: param.desc,
    communities: param.communities,
    durationDays: param.durationDays,
    omnichainIds: param.omnichainIds,
    uAsset: param.uAsset,
    flashGenesis: param.flashGenesis,
  };
}

export function registerAtCenterCall(
  center: Hex,
  param: RegistrationParam,
  value?: bigint,
): BatchExecution {
  return {
    target: center,
    value: value ?? 0n,
    callData: encodeFunctionData({
      abi: registrationCenterAbi,
      functionName: 'registration',
      args: [registrationParamArgs(param)],
    }),
  };
}

/** Spoke-origin registration leg (MemeverseRegistrarOmnichain.registerAtCenter, payable): one
 *  user tx on the spoke chain delivers the request to the hub. `nativeDrop` travels INSIDE the
 *  calldata (uint128 receive-option value that funds the hub-side fan-out); `msgValue` is the
 *  LayerZero fee attached to the tx — quoteRegister prices the two together, so `msgValue` must
 *  be that quote (registerAtCenter reverts InsufficientLzFee below it). */
export function registerViaSpokeCall(
  registrar: Hex,
  param: RegistrationParam,
  nativeDrop: bigint,
  msgValue: bigint,
): BatchExecution {
  return {
    target: registrar,
    value: msgValue,
    callData: encodeFunctionData({
      abi: registrarOmnichainAbi,
      functionName: 'registerAtCenter',
      args: [registrationParamArgs(param), nativeDrop],
    }),
  };
}

export function leveragedGenesisCall(
  polend: Hex,
  input: { verseId: bigint; interestAmount: bigint; user: Hex },
): BatchExecution {
  return {
    target: polend,
    value: 0n,
    callData: encodeFunctionData({
      abi: polendAbi,
      functionName: 'leveragedGenesis',
      args: [input.verseId, input.interestAmount, input.user],
    }),
  };
}

/** Leverage-credit entry (IPOLend): escrows GenesisCredit — the pull token is the family
 * credit, NOT the market uAsset that plain leveragedGenesis pulls. */
export function leveragedGenesisWithCreditCall(
  polend: Hex,
  input: { verseId: bigint; creditAmount: bigint; user: Hex },
): BatchExecution {
  return {
    target: polend,
    value: 0n,
    callData: encodeFunctionData({
      abi: polendAbi,
      functionName: 'leveragedGenesisWithCredit',
      args: [input.verseId, input.creditAmount, input.user],
    }),
  };
}

export function genesisByTokenCall(
  router: Hex,
  input: {
    sp: Hex;
    tokenIn: Hex;
    tokenAmount: bigint;
    minSyOut: bigint;
    verseId: bigint;
    genesisUser: Hex;
    minUAssetMinted: bigint;
  },
): BatchExecution {
  return {
    target: router,
    value: 0n,
    callData: encodeFunctionData({
      abi: outrunRouterAbi,
      functionName: 'genesisByToken',
      args: [
        input.sp,
        input.tokenIn,
        input.tokenAmount,
        input.minSyOut,
        input.verseId,
        input.genesisUser,
        input.minUAssetMinted,
      ],
    }),
  };
}

export function genesisByPsmCall(
  router: Hex,
  input: { uAsset: Hex; reserveToken: Hex; amountIn: bigint; verseId: bigint; genesisUser: Hex },
): BatchExecution {
  return {
    target: router,
    value: 0n,
    callData: encodeFunctionData({
      abi: outrunRouterAbi,
      functionName: 'genesisByPSM',
      args: [input.uAsset, input.reserveToken, input.amountIn, input.verseId, input.genesisUser],
    }),
  };
}

/** Single-leg leveraged PSM interest entry (IOutrunRouter.leveragedGenesisByPSM): the router
 * mints uAsset through the registered PSM pair and books the borrowed debt — the pull token is
 * the reserve, not the uAsset. */
export function leveragedGenesisByPsmCall(
  router: Hex,
  input: { uAsset: Hex; reserveToken: Hex; amountIn: bigint; verseId: bigint; genesisUser: Hex },
): BatchExecution {
  return {
    target: router,
    value: 0n,
    callData: encodeFunctionData({
      abi: outrunRouterAbi,
      functionName: 'leveragedGenesisByPSM',
      args: [input.uAsset, input.reserveToken, input.amountIn, input.verseId, input.genesisUser],
    }),
  };
}

/** Single-leg preorder PSM entry (IOutrunRouter.preorderByPSM): the router mints uAsset through
 * the registered PSM pair and forwards the full mint into launcher preorder — one transaction for
 * a reserve-paid preorder. The pull token is the reserve, not the uAsset. */
export function preorderByPsmCall(
  router: Hex,
  input: { uAsset: Hex; reserveToken: Hex; amountIn: bigint; verseId: bigint; preorderUser: Hex },
): BatchExecution {
  return {
    target: router,
    value: 0n,
    callData: encodeFunctionData({
      abi: outrunRouterAbi,
      functionName: 'preorderByPSM',
      args: [input.uAsset, input.reserveToken, input.amountIn, input.verseId, input.preorderUser],
    }),
  };
}

export function psmMintCall(psm: Hex, to: Hex, amountIn: bigint): BatchExecution {
  return {
    target: psm,
    value: 0n,
    callData: encodeFunctionData({ abi: psmAbi, functionName: 'mint', args: [to, amountIn] }),
  };
}

export function psmRedeemCall(psm: Hex, to: Hex, amountIn: bigint): BatchExecution {
  return {
    target: psm,
    value: 0n,
    callData: encodeFunctionData({ abi: psmAbi, functionName: 'redeem', args: [to, amountIn] }),
  };
}

export function usrDepositCall(vault: Hex, assets: bigint, receiver: Hex): BatchExecution {
  return {
    target: vault,
    value: 0n,
    callData: encodeFunctionData({
      abi: usrVaultAbi,
      functionName: 'deposit',
      args: [assets, receiver],
    }),
  };
}

export function usrRedeemCall(
  vault: Hex,
  shares: bigint,
  receiver: Hex,
  owner: Hex,
): BatchExecution {
  return {
    target: vault,
    value: 0n,
    callData: encodeFunctionData({
      abi: usrVaultAbi,
      functionName: 'redeem',
      args: [shares, receiver, owner],
    }),
  };
}

export function faucetClaimCall(faucet: Hex, token: Hex): BatchExecution {
  return {
    target: faucet,
    value: 0n,
    callData: encodeFunctionData({ abi: faucetAbi, functionName: 'claim', args: [token] }),
  };
}

/**
 * Multi-token claim leg (Faucet.batchClaim, atomic on the contract). Direct-call
 * builders (target + callData) double as direct EOA fields: Faucet claims never
 * ride a Kernel session — session guards are hook-swap-only.
 */
export function faucetBatchClaimCall(faucet: Hex, tokens: Hex[]): BatchExecution {
  return {
    target: faucet,
    value: 0n,
    callData: encodeFunctionData({ abi: faucetAbi, functionName: 'batchClaim', args: [tokens] }),
  };
}

/** Direct EOA call: pull the caller's pending referral rebate for one fee currency. */
export function referralClaimRebateCall(
  registry: Hex,
  currency: Hex,
  recipient: Hex,
): BatchExecution {
  return {
    target: registry,
    value: 0n,
    callData: encodeFunctionData({
      abi: referralRegistryAbi,
      functionName: 'claimRebate',
      args: [currency, recipient],
    }),
  };
}

/** Direct EOA call: update the caller's referral discount setting (0..1500 bps of total swap fee). */
export function referralSetDiscountBpsCall(registry: Hex, discountBps: number): BatchExecution {
  return {
    target: registry,
    value: 0n,
    callData: encodeFunctionData({
      abi: referralRegistryAbi,
      functionName: 'setReferrerDiscountBps',
      args: [discountBps],
    }),
  };
}

export function splitCall(splitter: Hex, verseId: bigint, polAmount: bigint): BatchExecution {
  return {
    target: splitter,
    value: 0n,
    callData: encodeFunctionData({
      abi: splitterAbi,
      functionName: 'split',
      args: [verseId, polAmount],
    }),
  };
}

export function mergeCall(splitter: Hex, verseId: bigint, amount: bigint): BatchExecution {
  return {
    target: splitter,
    value: 0n,
    callData: encodeFunctionData({
      abi: splitterAbi,
      functionName: 'merge',
      args: [verseId, amount],
    }),
  };
}

export function redeemPtCall(
  splitter: Hex,
  input: { verseId: bigint; ptAmount: bigint; to: Hex },
): BatchExecution {
  return {
    target: splitter,
    value: 0n,
    callData: encodeFunctionData({
      abi: splitterAbi,
      functionName: 'redeemPT',
      args: [input.verseId, input.ptAmount, input.to],
    }),
  };
}

export function redeemYtCall(
  splitter: Hex,
  input: { verseId: bigint; ytAmount: bigint; to: Hex },
): BatchExecution {
  return {
    target: splitter,
    value: 0n,
    callData: encodeFunctionData({
      abi: splitterAbi,
      functionName: 'redeemYT',
      args: [input.verseId, input.ytAmount, input.to],
    }),
  };
}

export function flashYtToPolCall(
  router: Hex,
  input: {
    verseId: bigint;
    exactYTIn: bigint;
    minPOLOut: bigint;
    sqrtPriceLimitX96: bigint;
    recipient: Hex;
    deadline: bigint;
    /** Pass-through referral address; the referral service owns the value (zero when absent). */
    referrer?: Hex;
  },
): BatchExecution {
  const zero = '0x0000000000000000000000000000000000000000' as Hex;
  return {
    target: router,
    value: 0n,
    callData: encodeFunctionData({
      abi: ytFlashRouterAbi,
      functionName: 'swapExactYTForPOL',
      args: [
        input.verseId,
        input.exactYTIn,
        input.minPOLOut,
        input.sqrtPriceLimitX96,
        input.recipient,
        input.deadline,
        input.referrer ?? zero,
      ],
    }),
  };
}

export function flashPolToYtCall(
  router: Hex,
  input: {
    verseId: bigint;
    exactYTOut: bigint;
    maxPOLIn: bigint;
    sqrtPriceLimitX96: bigint;
    recipient: Hex;
    deadline: bigint;
    /** Pass-through referral address; the referral service owns the value (zero when absent). */
    referrer?: Hex;
  },
): BatchExecution {
  const zero = '0x0000000000000000000000000000000000000000' as Hex;
  return {
    target: router,
    value: 0n,
    callData: encodeFunctionData({
      abi: ytFlashRouterAbi,
      functionName: 'swapPOLForExactYT',
      args: [
        input.verseId,
        input.exactYTOut,
        input.maxPOLIn,
        input.sqrtPriceLimitX96,
        input.recipient,
        input.deadline,
        input.referrer ?? zero,
      ],
    }),
  };
}

export type OftSendParam = {
  dstEid: number;
  to: Hex;
  amountLD: bigint;
  minAmountLD: bigint;
  extraOptions: Hex;
  composeMsg: Hex;
  oftCmd: Hex;
};

/** lzReceive gas budget for OFT receives. The executor adds its own overhead on top (the old
 *  115,000 arrived as a 155,825 budget), and a destination like Ethereum Sepolia needs ~170k once
 *  the endpoint's lane bookkeeping and the token's mint are counted: a tighter budget dies inside
 *  the token's storage write, and the empty revert leaves the verified message stuck at the
 *  endpoint instead of failing the send. Matches the stack's own budget for this route — the
 *  launcher's deployed `oftReceiveGasLimit` and `DISPATCH_LZ_RECEIVE_GAS_LIMIT` in the deployment
 *  script are both 500,000 — so the site and the contracts cannot disagree again. */
export const OFT_LZRECEIVE_GAS = 500_000n;

/** Executor options every OFT send/quote must carry. The deployed OFTs have no enforced
 *  options and this messaging stack rejects empty options in ULN decoding
 *  (LZ_ULN_InvalidWorkerOptions), so the caller always supplies them. Layout per this
 *  generation's OptionsBuilder/ExecutorOptions: TYPE_3(uint16) + executor workerId(uint8=1)
 *  + option length(uint16, includes the type byte) + optionType(uint8=1 lzReceive) +
 *  gasLimit(uint128). */
export function oftExecutorReceiveOptions(gasLimit: bigint = OFT_LZRECEIVE_GAS): Hex {
  const payload = `01${gasLimit.toString(16).padStart(32, '0')}`;
  const size = (payload.length / 2).toString(16).padStart(4, '0');
  return `0x000301${size}${payload}` as Hex;
}

export function oftSendCall(
  uAsset: Hex,
  sendParam: OftSendParam,
  nativeFee: bigint,
  refundAddress: Hex,
  value: bigint,
): BatchExecution {
  return {
    target: uAsset,
    value,
    callData: encodeFunctionData({
      abi: uAssetOftAbi,
      functionName: 'send',
      args: [
        {
          dstEid: sendParam.dstEid,
          to: sendParam.to,
          amountLD: sendParam.amountLD,
          minAmountLD: sendParam.minAmountLD,
          extraOptions: sendParam.extraOptions,
          composeMsg: sendParam.composeMsg,
          oftCmd: sendParam.oftCmd,
        },
        { nativeFee, lzTokenFee: 0n },
        refundAddress,
      ],
    }),
  };
}

export function stakingRedeemCall(
  sp: Hex,
  input: {
    positionId: bigint;
    syRedeemed: bigint;
    receiver: Hex;
    tokenOut: Hex;
    minTokenOut: bigint;
  },
): BatchExecution {
  return {
    target: sp,
    value: 0n,
    callData: encodeFunctionData({
      abi: stakingPositionAbi,
      functionName: 'redeem',
      args: [input.positionId, input.syRedeemed, input.receiver, input.tokenOut, input.minTokenOut],
    }),
  };
}

/**
 * Cross-chain stake on the source chain: the interoperation contract pulls the memecoin,
 * sends it through the OFT to the governance chain's staker, and the destination stakes on
 * arrival (MemeverseOmnichainInteroperation.sol::memecoinStaking). `nativeFee` must be the
 * exact quote — the contract reverts on over/under payment.
 */
export function memecoinStakingCall(
  interoperation: Hex,
  input: { memecoin: Hex; receiver: Hex; amount: bigint; nativeFee: bigint },
): BatchExecution {
  return {
    target: interoperation,
    value: input.nativeFee,
    callData: encodeFunctionData({
      abi: interoperationAbi,
      functionName: 'memecoinStaking',
      args: [input.memecoin, input.receiver, input.amount],
    }),
  };
}

export function vaultDepositCall(vault: Hex, assets: bigint, receiver: Hex): BatchExecution {
  return {
    target: vault,
    value: 0n,
    callData: encodeFunctionData({
      abi: yieldVaultAbi,
      functionName: 'deposit',
      args: [assets, receiver],
    }),
  };
}

/** Governance delegation on the vault share token (IVotes.delegate). Share votes are opt-in: a
 *  mint credits the account's standing delegate — the zero address until the holder delegates —
 *  so the stake batch follows its deposit with this leg. Re-delegating the standing delegatee
 *  moves no votes (idempotent), so the leg needs no read to decide. */
export function vaultDelegateCall(vault: Hex, delegatee: Hex): BatchExecution {
  return {
    target: vault,
    value: 0n,
    callData: encodeFunctionData({
      abi: yieldVaultAbi,
      functionName: 'delegate',
      args: [delegatee],
    }),
  };
}

export function vaultRequestRedeemCall(
  vault: Hex,
  input: { shares: bigint; controller: Hex; owner: Hex },
): BatchExecution {
  return {
    target: vault,
    value: 0n,
    callData: encodeFunctionData({
      abi: yieldVaultAbi,
      functionName: 'requestRedeem',
      args: [input.shares, input.controller, input.owner],
    }),
  };
}

export function vaultWithdrawCall(
  vault: Hex,
  input: { assets: bigint; receiver: Hex; owner: Hex },
): BatchExecution {
  return {
    target: vault,
    value: 0n,
    callData: encodeFunctionData({
      abi: yieldVaultAbi,
      functionName: 'withdraw',
      args: [input.assets, input.receiver, input.owner],
    }),
  };
}

export type SessionWriteInput = {
  hook: Hex;
  action: BatchExecution;
  approval?: BatchExecution;
  approvals?: BatchExecution[];
  /** Non-Router legs that must run before the swap session and the Router action (e.g. a PSM
   *  mint funding the swap's uAsset input on the reserve-buy path). */
  preActions?: BatchExecution[];
  /** Router-visible legs that must run after begin and before the action (e.g. the uAsset flash
   *  buy's POL/uAsset wrapper, which funds the flash's POL cost). */
  sessionActions?: BatchExecution[];
  /** Router-visible legs that must run after the action but still inside the session (e.g. the
   *  uAsset flash sell's wrapper, which spends the flash's POL output). */
  postSessionActions?: BatchExecution[];
  /** Cleanup legs after endAccountSession (e.g. approve(...,0)). */
  postActions?: BatchExecution[];
  /**
   * Hook-pool swap actions only (MemeverseSwapRouter.swap/swapWithPermit2 and the YT flash
   * swaps): the hook's beforeSwap/afterSwap revert AccountSessionNotActive without an active
   * session (SwapFacet.sol beforeSwapLogic; MemeverseYTFlashSwapRouter._validateAndResolve
   * also requires active == msg.sender). Every other action — OutrunRouter genesis/preorder/
   * redeem, POLend, launcher, PSM, SwapRouter liquidity, POLSplitter — runs paths that never
   * read activePrincipal, so the guards would be inert extra legs.
   */
  swapSession?: boolean;
};

/**
 * The same batch in both shapes the transaction center needs: `calls` for external wallets
 * (EIP-5792 wallet_sendCalls) and `calldata` for embedded wallets (Kernel execute type-4).
 * Default shape is approvals → action; `swapSession: true` wraps the action in the hook's
 * begin/endAccountSession guards (valid in a 5792 batch because a smart-account sender has
 * code — begin checks only `msg.sender.code.length`).
 */
export function buildSessionWrite(input: SessionWriteInput): {
  calls: BatchExecution[];
  calldata: Hex;
} {
  const calls = buildSessionBatch({
    ...(input.approval ? { approval: input.approval } : {}),
    ...(input.approvals ? { approvals: input.approvals } : {}),
    ...(input.preActions ? { preActions: input.preActions } : {}),
    ...(input.swapSession ? { beginAccountSession: beginSessionCall(input.hook) } : {}),
    ...(input.sessionActions ? { sessionActions: input.sessionActions } : {}),
    routerAction: input.action,
    ...(input.postSessionActions ? { postSessionActions: input.postSessionActions } : {}),
    ...(input.swapSession ? { endAccountSession: endSessionCall(input.hook) } : {}),
    ...(input.postActions ? { postActions: input.postActions } : {}),
  });
  return { calls, calldata: encodeKernelExecute(calls) };
}
