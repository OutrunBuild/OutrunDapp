// What a participation write pulls, settled before any read runs. The decimals and the
// allowance reads depend on nothing but the pull tokens and the contract that spends them —
// both follow from the chosen route — so the click path issues them together in one round
// instead of awaiting one leg after another (docs/engineering/performance.md · 点击链路 RPC 预算).
import { formatUnits, parseAbi, type Hex } from 'viem'

import type { ContractReader } from '@/lib/web3/execution-reads'
import { readAllowances } from '@/lib/web3/execution-reads'
import { polendAbi } from '@/lib/web3/abis'
import { getTokenDecimals } from '../global/write-session'

export type ParticipationPullKind =
  | 'genesis'
  | 'genesis-preorder'
  | 'preorder-only'
  | 'leverage-preorder'
  | 'leverage'
/** Which contract the batch approves the pull tokens to. */
export type ParticipationSpender = 'router' | 'launcher' | 'polend'
export type ParticipationPull = { token: Hex; spender: ParticipationSpender }

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'
const CREDIT_OF_ABI = parseAbi(['function creditOf(address uAsset) view returns (address)'])

export class ComboCreditResolutionError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message)
    this.name = 'ComboCreditResolutionError'
    if (cause !== undefined) this.cause = cause
  }
}

function sameAddress(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase()
}

function tupleField(value: unknown, name: string, index: number): unknown {
  if (Array.isArray(value)) return value[index]
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return name in record ? record[name] : Object.values(record)[index]
  }
  return undefined
}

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
}): { pulls: ParticipationPull[] } {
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
  // Stake writes run through the router whatever the pay asset is; a single-leg uAsset write
  // calls the launcher; credit and uAsset-direct leverage call POLend; everything else runs
  // through the router.
  const defaultSpender: ParticipationSpender =
    route === 'stake'
      ? 'router'
      : (kind === 'genesis' || kind === 'preorder-only') && payIsUAsset
        ? 'launcher'
        : kind === 'leverage' && (route === 'credit' || payIsUAsset)
          ? 'polend'
          : 'router'

  const raw: ParticipationPull[] = []
  if (kind === 'leverage-preorder' && route === 'credit') {
    // Credit is spent by POLend; the preorder leg is spent by the Router.
    if (credit) raw.push({ token: credit, spender: 'polend' })
    if (preorderLegToken) raw.push({ token: preorderLegToken, spender: 'router' })
  } else {
    if (legToken) raw.push({ token: legToken, spender: defaultSpender })
    if (preorderLegToken) raw.push({ token: preorderLegToken, spender: defaultSpender })
  }

  // Keyed by lowercased (token, spender): one pair listed twice is one read/approval. Native
  // (zero) tokens are not ERC20 pulls and therefore never enter the read/approval set.
  const seen = new Set<string>()
  const pulls: ParticipationPull[] = []
  for (const pull of raw) {
    if (sameAddress(pull.token, ZERO_ADDRESS)) continue
    const key = `${pull.token.toLowerCase()}|${pull.spender}`
    if (seen.has(key)) continue
    seen.add(key)
    pulls.push({ token: pull.token.toLowerCase() as Hex, spender: pull.spender })
  }
  return { pulls }
}

export type PullTokenFacts = {
  decimalsOf: (token: Hex) => number
  allowanceOf: (token: Hex, spender: Hex) => bigint
}

export type ParticipationPullAmount = {
  token: Hex
  spender: Hex
  amount: bigint
  display: string
}

/**
 * Validate the prepared pull pairs against the actual branch, merge legs that spend the same
 * token through the same contract, and return only the approvals still missing.
 */
export function participationApprovalPlan(input: {
  plannedPulls: readonly { token: Hex; spender: Hex }[]
  pulls: readonly ParticipationPullAmount[]
  decimalsOf: (token: Hex) => number
  allowanceOf: (token: Hex, spender: Hex) => bigint
}): { approvals: ParticipationPullAmount[]; displays: string[] } {
  const keyOf = (leg: { token: Hex; spender: Hex }): string =>
    `${leg.token.toLowerCase()}|${leg.spender.toLowerCase()}`
  const plannedKeys = new Set(input.plannedPulls.map(keyOf))
  const actualKeys = new Set(input.pulls.map(keyOf))
  if (
    plannedKeys.size !== actualKeys.size ||
    [...actualKeys].some((key) => !plannedKeys.has(key))
  ) {
    throw new Error('outrun: participation pull plan drifted')
  }

  const merged: ParticipationPullAmount[] = []
  for (const leg of input.pulls) {
    const existing = merged.find((entry) => keyOf(entry) === keyOf(leg))
    if (!existing) {
      merged.push({ ...leg })
      continue
    }
    existing.amount += leg.amount
    const symbol = leg.display.split(' ').slice(1).join(' ')
    existing.display = `${formatUnits(existing.amount, input.decimalsOf(leg.token))}${
      symbol ? ` ${symbol}` : ''
    }`
  }

  const approvals: ParticipationPullAmount[] = []
  const displays: string[] = []
  for (const leg of merged) {
    if (input.allowanceOf(leg.token, leg.spender) < leg.amount) {
      approvals.push(leg)
      displays.push(leg.display)
    }
  }
  return { approvals, displays }
}

/**
 * Resolve the Credit token a combo call will use. POLend's cached market token wins; only a
 * zero cache reads `creditFactory().creditOf(uAsset)`. The resolved token must be non-zero and
 * match the deployment-approved address, else construction fails closed.
 */
export async function resolveComboCredit(
  reader: ContractReader,
  polend: Hex,
  verseId: bigint,
  uAsset: Hex,
  expected: Hex,
): Promise<Hex> {
  try {
    const market = await reader.read({
      address: polend,
      abi: polendAbi,
      functionName: 'getLendMarket',
      args: [verseId],
    })
    const cached = tupleField(market, 'creditToken', 7)
    if (typeof cached !== 'string' || !cached.startsWith('0x')) {
      throw new ComboCreditResolutionError('outrun: POLend market creditToken unreadable')
    }
    let resolved = cached as Hex
    if (sameAddress(resolved, ZERO_ADDRESS)) {
      const factory = await reader.read({
        address: polend,
        abi: polendAbi,
        functionName: 'creditFactory',
      })
      if (typeof factory !== 'string' || sameAddress(factory, ZERO_ADDRESS)) {
        throw new ComboCreditResolutionError('outrun: POLend credit factory is not configured')
      }
      const credit = await reader.read({
        address: factory as Hex,
        abi: CREDIT_OF_ABI,
        functionName: 'creditOf',
        args: [uAsset],
      })
      if (typeof credit !== 'string' || sameAddress(credit, ZERO_ADDRESS)) {
        throw new ComboCreditResolutionError('outrun: GenesisCredit factory resolved zero')
      }
      resolved = credit as Hex
    }
    if (!sameAddress(resolved, expected)) {
      throw new ComboCreditResolutionError(
        'outrun: resolved GenesisCredit does not match the deployment table',
      )
    }
    return resolved
  } catch (error) {
    if (error instanceof ComboCreditResolutionError) throw error
    const detail = error instanceof Error ? error.message : String(error)
    throw new ComboCreditResolutionError(
      `outrun: POLend Credit lookup failed: ${detail}`,
      error,
    )
  }
}

/**
 * Decimals and allowances for every pull `(token, spender)` pair, all in one round. Decimals
 * are deduplicated by token; allowance entries are deduplicated by lowercased
 * `(token, spender)`. Native (zero) tokens are skipped because they are not ERC20 pulls.
 */
export async function readPullTokenFacts(
  reader: ContractReader,
  eoa: Hex,
  chainId: number,
  pulls: readonly { token: Hex; spender: Hex }[],
): Promise<PullTokenFacts> {
  const normalized = pulls
    .filter((pull) => !sameAddress(pull.token, ZERO_ADDRESS))
    .map((pull) => ({
      token: pull.token.toLowerCase() as Hex,
      spender: pull.spender.toLowerCase() as Hex,
    }))
  const tokens = [...new Set(normalized.map((pull) => pull.token))]
  const pairs = [
    ...new Map(
      normalized.map((pull) => [`${pull.token}|${pull.spender}`, pull]),
    ).values(),
  ]
  const [decimalList, allowanceList] = await Promise.all([
    Promise.all(tokens.map((token) => getTokenDecimals(reader, chainId, token))),
    readAllowances(reader, eoa, pairs),
  ])
  const keyOf = (token: Hex): string => token.toLowerCase()
  const decimals = new Map(tokens.map((token, index) => [keyOf(token), decimalList[index]]))
  const allowances = new Map(
    pairs.map((pull, index) => [
      `${pull.token}|${pull.spender}`,
      allowanceList[index],
    ]),
  )
  const missing = (label: string): never => {
    throw new Error(`outrun: pull token ${label} was not read`)
  }
  return {
    decimalsOf: (token) => decimals.get(keyOf(token)) ?? missing(token),
    allowanceOf: (token, spender) => {
      const key = `${token.toLowerCase()}|${spender.toLowerCase()}`
      return allowances.get(key) ?? missing(`${token}/${spender}`)
    },
  }
}
