// What a participation write pulls, settled before any read runs. The decimals and the
// allowance reads depend on nothing but the pull tokens and the contract that spends them —
// both follow from the chosen route — so the click path issues them together in one round
// instead of awaiting one leg after another (docs/engineering/performance.md · 点击链路 RPC 预算).
import type { Hex } from 'viem'

import type { ContractReader } from '@/lib/web3/execution-reads'
import { readAllowances } from '@/lib/web3/execution-reads'
import { getTokenDecimals } from '../global/write-session'

export type ParticipationPullKind =
  | 'genesis'
  | 'genesis-preorder'
  | 'preorder-only'
  | 'leverage-preorder'
  | 'leverage'
/** Which contract the batch approves the pull tokens to. */
export type ParticipationSpender = 'router' | 'launcher' | 'polend'

/**
 * The pull tokens and the spender of one participation write. The route facts are the ones the
 * panel's own branches test; the panel checks the branch it takes against this plan after the
 * fact, so a route that ever settles on a pull the plan did not list fails the build instead of
 * approving a token the contract never pulls (or skipping one it does).
 */
export function participationPullPlan(input: {
  kind: ParticipationPullKind
  /** The panel's `effectiveRoute`; only the credit and stake routes change the pulled leg. */
  route: string
  payIsUAsset: boolean
  preorderPayIsUAsset: boolean
  /** The pay asset's token (`payAssetRecord.id`); null when paying with the raise uAsset. */
  payToken: Hex | null
  /** The preorder reserve's token (`effectivePreorderRecord.id`). */
  preorderToken: Hex | null
  uAsset: Hex
  /** The family's GenesisCredit token; only read on the credit route. */
  credit: Hex | null
}): { tokens: Hex[]; spender: ParticipationSpender } {
  const { kind, route, payIsUAsset, preorderPayIsUAsset, payToken, preorderToken, uAsset, credit } = input
  // The genesis / interest leg pulls the credit on the credit route, the raise uAsset when
  // paying with it, and otherwise the pay asset itself. The stake route is settled first and
  // pulls the stake source's token as chosen — the panel does not compare it with the raise
  // symbol there, so neither does the plan.
  const legToken =
    route === 'credit' ? credit : route === 'stake' ? payToken : payIsUAsset ? uAsset : payToken
  const carriesPreorder = kind === 'genesis-preorder' || kind === 'leverage-preorder'
  const preorderLegToken = carriesPreorder
    ? preorderPayIsUAsset
      ? uAsset
      : preorderToken
    : null
  // Keyed by address, not spelling: one token listed by both legs in a different case is one read.
  const tokens = [
    ...new Set(
      [legToken, preorderLegToken]
        .filter((token): token is Hex => token != null)
        .map((token) => token.toLowerCase() as Hex),
    ),
  ]
  // Stake writes run through the router whatever the pay asset is; a single-leg uAsset write
  // calls the launcher; credit and uAsset-direct leverage call POLend; everything else runs
  // through the router.
  const spender: ParticipationSpender =
    route === 'stake'
      ? 'router'
      : (kind === 'genesis' || kind === 'preorder-only') && payIsUAsset
        ? 'launcher'
        : kind === 'leverage' && (route === 'credit' || payIsUAsset)
          ? 'polend'
          : 'router'
  return { tokens, spender }
}

export type PullTokenFacts = {
  decimalsOf: (token: Hex) => number
  allowanceOf: (token: Hex) => bigint
}

/** Decimals and allowance of every pull token against the spender, all in one round. */
export async function readPullTokenFacts(
  reader: ContractReader,
  eoa: Hex,
  chainId: number,
  tokens: readonly Hex[],
  spender: Hex,
): Promise<PullTokenFacts> {
  const [decimalList, allowanceList] = await Promise.all([
    Promise.all(tokens.map((token) => getTokenDecimals(reader, chainId, token))),
    readAllowances(
      reader,
      eoa,
      tokens.map((token) => ({ token, spender })),
    ),
  ])
  const keyOf = (token: Hex): string => token.toLowerCase()
  const decimals = new Map(tokens.map((token, index) => [keyOf(token), decimalList[index]]))
  const allowances = new Map(tokens.map((token, index) => [keyOf(token), allowanceList[index]]))
  const missing = (token: Hex): never => {
    throw new Error(`outrun: pull token ${token} was not read`)
  }
  return {
    decimalsOf: (token) => decimals.get(keyOf(token)) ?? missing(token),
    allowanceOf: (token) => allowances.get(keyOf(token)) ?? missing(token),
  }
}
