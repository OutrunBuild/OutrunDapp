'use client'

import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  useId,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { ChevronDown, Globe, ImagePlus, Info, WalletCards } from 'lucide-react'
import dynamic from 'next/dynamic'

import { Button } from '@/components/ui/button'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSet,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type {
  Locale,
  Asset,
  ChainInfo,
  CreateConfig,
} from '@/lib/data/site-data'

import { ChainLogoMark } from '../global/chain-icons'
import { DiscordIcon, TelegramIcon, XIcon } from '../global/brand-icons'
import { getCopy } from '../global/copy'
import { CtaBusyLabel, ctaBusyProps } from '../global/action-dialogs'
import { RegistrationSpreadDialog } from './registration-spread-dialog'
import type { LogoCropSource } from './logo-crop-dialog'
import { useAccountCenter } from '../global/use-account-center'
import { usePageChain } from '../global/page-chain-provider'
import { useEnsureExecutionChain } from '../global/use-execution-chain'
import { useTxCenter, type WriteSpec } from '../global/use-tx-center'
import { TxProgressDialog } from '../global/tx-progress-dialog'
import { useTxConfirm, TxConfirmDialog, type ConfirmReview } from '../global/tx-confirm-dialog'
import { SourceRef } from '../global/signal-ui'
import { InfoTip } from '../global/info-tip'
import {
  quoteRegistrationFanOut,
  quoteSpokeRegisterFee,
  readSymbolAvailable,
  type ContractReader,
} from '@/lib/web3/execution-reads'
import {
  quoteHubRegistrationFanOutFee,
  readHubSymbolAvailability,
} from '@/lib/data/hub-registration-reads'
import { executionChainId, getClientChainConfig } from '@/lib/web3/chains'
import {
  getActiveEip1193Provider,
  useActiveEip1193Provider,
  type Eip1193ProviderLike,
} from '@/lib/web3/active-provider'
import { useWritePrewarm, specMatches } from '../global/write-prewarm'
import {
  buildSessionWrite,
  registerAtCenterCall,
  registerViaSpokeCall,
  type BatchExecution,
} from '@/lib/web3/session-actions'
import { formatBaseUnits } from '@/lib/web3/base-units'
import {
  REGISTRATION_VALUE_HEADROOM_DEN,
  REGISTRATION_VALUE_HEADROOM_NUM,
  type RegistrationQuoteShape,
} from '@/lib/web3/registration-message'
import { uploadLogoBlob } from '@/lib/storage/logo'
import { createPublicClient, custom, type Chain, type Hex } from 'viem'

const LogoCropDialog = dynamic(
  () => import('./logo-crop-dialog').then((mod) => mod.LogoCropDialog),
  { ssr: false },
)

// Registration param scope = durationDays/name/symbol/uri/desc/uAsset/
// omnichainIds; initial pricing / minimum success amount are not registration params;
// lockup period = FIXED_LOCKUP_DURATION contract constant, not an input (no form field, no
// config row). Symbol occupancy = locked while the previous verse
// with the same symbol still
// has an open genesis window (RegistrationCenter SymbolNotUnlock; endTime = the genesis deadline;
// a window ending advances the nonce → a new uniqueId makes the symbol reusable again).
// Samples = derived from the verses snapshot genesis rows (repository); exact byte-string match
// (case-sensitive, no trim); the occupancy check reads on-chain values in production; the error line
// carries no unlock time or conditions and adds no ⊙. Layout: the Fees card merges into the
// form card below Communities;
// visible help copy is only the one line below Duration; all other explanations collapse into the
// ⊙ hover tooltip beside labels (Info)
const NAME_SYMBOL_MAX_BYTES = 31
const DESC_MAX_BYTES = 255
/** Paragraph padding is not a description: the textarea grows with its content, so a value built
 *  out of blank lines renders as an empty-looking box that still counts as filled (each break is
 *  one byte, so 255 of them fit the budget). Any whitespace that does not end the line fills it,
 *  so an ideographic-space or NBSP line is blank too. One blank line between paragraphs stays
 *  legal — a run of two or more is padding. */
const BLANK_LINE_RUN = /\n[^\S\n]*\n[^\S\n]*\n/

/** Invisible fillers a paste can carry: zero-width space/joiners and the Hangul filler glyph. They
 *  paint nothing, so a description made of them is as empty as one made of breaks. */
const ZERO_WIDTH = /[\u200b-\u200d\u2060\u3164]/g

/** What the box actually shows: outer whitespace and the invisible fillers above removed. */
export function descContent(raw: string) {
  return raw.trim().replace(ZERO_WIDTH, '')
}

/** Description issue, or null when the value is publishable. `empty` covers a value with nothing
 *  visible left; the byte budget is judged separately, against the value that gets submitted. */
export function descIssue(raw: string): 'empty' | 'blank-lines' | null {
  const content = descContent(raw)
  if (content.length < 1) return 'empty'
  return BLANK_LINE_RUN.test(content) ? 'blank-lines' : null
}
// Input-side floor and ceiling for the logo pick: the crop station resolves everything else by
// construction (square 512×512 output), so validation only guards what the crop cannot fix —
// undecodable files, decode-busting input sizes, and images too small to crop from
const LOGO_INPUT_MAX_BYTES = 10 * 1024 * 1024
const LOGO_MIN_EDGE = 96
const LOGO_ACCEPTED_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

const encoder = new TextEncoder()

export function byteLength(value: string) {
  return encoder.encode(value).length
}

/** Input floor for the token logo: below it the crop output would be invented blur — upscaling
 *  cannot restore detail. 96px matches the site's largest logo render slot. */
export function logoMinEdgeOk(width: number, height: number) {
  return width >= LOGO_MIN_EDGE && height >= LOGO_MIN_EDGE
}

/** Orientation-corrected decode, or null when the bytes don't render as an image — the declared
 *  MIME type can lie, and an undecodable pick is a bad type, not a size problem. */
async function decodeLogo(file: File): Promise<ImageBitmap | null> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    return null
  }
}

/** Help copy template fill: {min}/{max} = genesis duration range, {days} = lockup period,
 *  {count} = remote chain count */
export function fill(template: string, values: Record<string, string>) {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match)
}

/** Token-logo upload sub-state (§state-matrix): a crop confirm kicks the relay; the returned
 *  HTTPS URL is the registration `uri` that rides on-chain. `failed` keeps the cropped blob so
 *  the retry button re-POSTs it without re-opening the picker; a new pick aborts the in-flight
 *  upload and owns the state from there. */
type LogoUploadState =
  | { kind: 'idle' }
  | { kind: 'uploading' }
  | { kind: 'success'; uri: string }
  | { kind: 'failed' }

/** Live read handle for the governance exec chain. Client chain reads ride the active wallet
 *  provider (§2.3) — client chain configs carry no RPC endpoints — so the fee quote and the
 *  symbol probe resolve their reader through this one construction. Null while the provider is
 *  unavailable; `addresses` carries the deployed contract map — whether it holds the
 *  RegistrationCenter (hub venue) or only the RegistrarOmnichain (spoke venue) decides each
 *  caller's leg. */
function createExecReader(
  chainId: number | null,
): { reader: ContractReader; addresses: Record<string, string> } | null {
  const provider = getActiveEip1193Provider()
  const exec = chainId != null ? getClientChainConfig(chainId) : null
  if (provider == null || exec?.status !== 'ok' || exec.config.contracts.status !== 'deployed') {
    return null
  }
  return {
    reader: makeContractReader(provider, exec.config.viemChain),
    addresses: exec.config.contracts.addresses,
  }
}

/** Viem read handle over an already-obtained wallet provider: shared by the live quote/probe
 *  reader and the submit path, which captures its own provider for the send lifetime. */
function makeContractReader(provider: Eip1193ProviderLike, viemChain: Chain): ContractReader {
  const client = createPublicClient({
    chain: viemChain,
    transport: custom({ request: provider.request }),
  })
  return { read: (params) => client.readContract(params) as Promise<unknown> }
}

/** Genesis duration gate: an integer inside the chain config's [min,max] window. A missing
 *  config leaves the field unjudged — the submit button is already disabled in that state. */
export function durationInRange(
  duration: number,
  config: { minDurationDays: number; maxDurationDays: number } | null,
): boolean {
  return (
    config != null &&
    Number.isInteger(duration) &&
    duration >= config.minDurationDays &&
    duration <= config.maxDurationDays
  )
}

/** Communities wire format: fixed slot indices on-chain (0:Website, 1:X, 2:Discord, 3:Telegram).
 *  The X/Telegram/Discord tiles show their format prefix inside the input and join it onto the
 *  typed tail here, so the stored value is the full handle/link; an empty slot stays an empty
 *  string (the contract treats that as "leave the slot unset"). */
export const COMMUNITY_PREFIXES = {
  x: '@',
  discord: 'https://discord.gg/',
  telegram: '@',
} as const

export function buildCommunities(
  website: string,
  xHandle: string,
  discord: string,
  telegram: string,
): [string, string, string, string] {
  const joined = (prefix: string, tail: string) => {
    const trimmed = tail.trim()
    // A bare prefix is the focused-but-untouched tile state: keep the slot unset instead of
    // writing the prefix itself on-chain.
    if (trimmed === '' || trimmed === prefix) return ''
    // A tail that already carries the prefix (pasted full invite link) is stored as-is rather
    // than double-joined
    return trimmed.startsWith(prefix) ? trimmed : prefix + trimmed
  }
  return [
    website.trim(),
    joined(COMMUNITY_PREFIXES.x, xHandle),
    joined(COMMUNITY_PREFIXES.discord, discord),
    joined(COMMUNITY_PREFIXES.telegram, telegram),
  ]
}

/** One registration quote shape from the form values: every path (live fee quote, submit quote,
 *  hub fan-out fee) trims and joins identically. The mutable arrays match the write-call param
 *  types, and the shape stays assignable to the read-only RegistrationQuoteShape. */
type RegistrationShape = Omit<RegistrationQuoteShape, 'communities' | 'omnichainIds'> & {
  communities: string[]
  omnichainIds: number[]
}

function buildRegistrationShape(input: {
  name: string
  symbol: string
  desc: string
  uri: string
  website: string
  xHandle: string
  discord: string
  telegram: string
  omnichainIds: number[]
  uAsset: Hex
  flashGenesis: boolean
}): RegistrationShape {
  return {
    name: input.name.trim(),
    symbol: input.symbol.trim(),
    uri: input.uri,
    desc: input.desc.trim(),
    communities: buildCommunities(input.website, input.xHandle, input.discord, input.telegram),
    omnichainIds: input.omnichainIds,
    uAsset: input.uAsset,
    flashGenesis: input.flashGenesis,
  }
}

/** Tile onChange snap for the prefix tiles: focus moves the prefix INTO the value (onFocus seeds
 *  it, so the caret sits right after it; onBlur drops a bare prefix back to the placeholder).
 *  Deleting into the prefix re-arms the full prefix rather than leaving a fragment or clearing,
 *  so the caret always parks after the complete prefix; anything else keeps the prefix attached
 *  (typing after it, or a full link pasted in). An explicit select-all delete reaches empty. */
export function withCommunityPrefix(prefix: string, raw: string): string {
  if (raw === '') return ''
  if (prefix.startsWith(raw)) return prefix
  if (!raw.startsWith(prefix)) return prefix + raw
  return raw
}

/** Website gate: optional, but when present it must parse as a URL with an https: scheme (http:
 *  and every non-web scheme are rejected) and stay inside a byte budget that keeps the on-chain
 *  payload bounded (the contract stores communities verbatim, with no length check of its own). */
export const WEBSITE_MAX_BYTES = 128

export function websiteOk(raw: string): boolean {
  const value = raw.trim()
  if (value === '') return true
  if (byteLength(value) > WEBSITE_MAX_BYTES) return false
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

/** Handle-tile gate: the tile value carries its wire prefix (focus seeds it), so validate the
 *  tail after stripping the prefix; empty and bare-prefix (untouched) states stay valid — every
 *  link is optional. Patterns follow the platforms' own username/invite-code rules. */
export const X_HANDLE_PATTERN = /^[A-Za-z0-9_]{4,15}$/
export const TELEGRAM_HANDLE_PATTERN = /^[A-Za-z][A-Za-z0-9_]{4,31}$/
export const DISCORD_INVITE_PATTERN = /^[A-Za-z0-9_-]{2,32}$/

export function handleOk(prefix: string, value: string, tailPattern: RegExp): boolean {
  const trimmed = value.trim()
  if (trimmed === '' || trimmed === prefix) return true
  const tail = trimmed.startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed
  return tailPattern.test(tail)
}

/** Submit-time communities gate: every slot is optional, but a filled slot must match its
 *  platform's format (the same predicate the tile errors and handleSubmit read). */
export function communitiesInputsOk(
  website: string,
  xHandle: string,
  discord: string,
  telegram: string,
): boolean {
  return (
    websiteOk(website) &&
    handleOk(COMMUNITY_PREFIXES.x, xHandle, X_HANDLE_PATTERN) &&
    handleOk(COMMUNITY_PREFIXES.discord, discord, DISCORD_INVITE_PATTERN) &&
    handleOk(COMMUNITY_PREFIXES.telegram, telegram, TELEGRAM_HANDLE_PATTERN)
  )
}

/** Submit-time registration gate: a persisted token-logo uri, trimmed identity fields, byte
 *  limits, symbol occupancy and the duration window (the same predicate the CTA and the submit
 *  handler read). */
export function registrationInputsOk(input: {
  logoUri: string | null
  name: string
  symbol: string
  desc: string
  occupiedSymbols: string[]
  /** Live hub verdict for `symbol` (previewRegistration). Optional so the no-probe path is
   *  unchanged; null = not probed or unreadable, which must not be read as "available" — the
   *  async submit path re-probes and blocks only on an explicit false; an unreadable re-probe passes through to the quote, where a null quote fails closed. */
  symbolAvailable?: boolean | null
  duration: number
  config: { minDurationDays: number; maxDurationDays: number } | null
}): boolean {
  return (
    input.logoUri != null &&
    input.name.length >= 1 &&
    byteLength(input.name) <= NAME_SYMBOL_MAX_BYTES &&
    input.symbol.length >= 1 &&
    byteLength(input.symbol) <= NAME_SYMBOL_MAX_BYTES &&
    !input.occupiedSymbols.includes(input.symbol) &&
    input.symbolAvailable !== false &&
    descIssue(input.desc) == null &&
    byteLength(input.desc) <= DESC_MAX_BYTES &&
    durationInRange(input.duration, input.config)
  )
}

/** ⊙ info icon beside a label: shows the explanation on hover, takes no layout space.
    By default renders a focusable button (keyboard accessible, valid aria-label); hoverOnly is for
    hosts embedded inside another button — nested interactive elements are illegal, so the host's
    sr-only text provides the explanation */
function FieldInfo({ text, hoverOnly }: { text: string; hoverOnly?: boolean }) {
  return <InfoTip text={text} hoverOnly={hoverOnly} />
}

/** One community handle tile: the wire prefix rides inside the input (data-prefix/placeholder),
 *  seeds an empty value on focus, clears a bare prefix on blur, and snaps typed/pasted values
 *  through withCommunityPrefix. */
function CommunityTile({
  icon,
  name,
  prefix,
  label,
  value,
  onValue,
  fieldOk,
  linksJudged,
  linksInvalid,
  linksErrorId,
  onTouched,
}: {
  icon: ReactNode
  name: string
  prefix: string
  label: string
  value: string
  onValue: (next: string) => void
  fieldOk: boolean
  linksJudged: boolean
  linksInvalid: boolean
  linksErrorId: string
  onTouched: () => void
}) {
  return (
    <label className="create-social">
      {icon}
      <Input
        name={name}
        value={value}
        autoComplete="off"
        aria-label={label}
        data-prefix={prefix}
        placeholder={prefix}
        aria-invalid={linksJudged && !fieldOk ? true : undefined}
        aria-describedby={linksInvalid ? linksErrorId : undefined}
        onFocus={() => {
          if (value === '') onValue(prefix)
        }}
        onBlur={() => {
          if (value === prefix) onValue('')
          onTouched()
        }}
        onChange={(event) => onValue(withCommunityPrefix(prefix, event.target.value))}
      />
    </label>
  )
}

type CreateFormProps = {
  locale: Locale
  assets: Asset[]
  chains: ChainInfo[]
  /** Full six-chain list (incl. testnet stand-ins): look up the origin chain's native symbol by the
   *  wallet's connected chain */
  walletChains: ChainInfo[]
  config: CreateConfig | null
  occupiedSymbols: string[]
}

export function CreateForm({
  locale,
  assets,
  chains,
  walletChains,
  config,
  occupiedSymbols,
}: CreateFormProps) {
  const copy = getCopy(locale)
  const linksNoteId = useId()
  // Wallet connected chain = the quote's "origin chain" dimension (no cross-chain notice shown —
  // cross-chain is the norm for registration,
  // a notice would imply "cross-chain happens only in this case")
  const center = useAccountCenter()
  const { connected, connectAction: toggleWallet } = center
  const { pageChainId } = usePageChain()
  const ensureExecutionChain = useEnsureExecutionChain()
  // Error association: the id is only referenced back by aria-describedby while the error renders,
  // avoiding references to non-existent nodes
  const logoErrorId = useId()
  const nameErrorId = useId()
  const symbolErrorId = useId()
  const durationErrorId = useId()
  const linksErrorId = useId()
  const descErrorId = useId()
  const [logoUrl, setLogoUrl] = useState<string | null>(null)
  const logoInputRef = useRef<HTMLInputElement>(null)
  // Upload required: no blur-touch here — opening the picker blurs the input, so a blur report
  // would fire mid-pick (the red "upload a logo" state while the file dialog is open). The
  // missing-logo error reports on submit failure only; a failed pick reports through logoReject.
  const [logoReject, setLogoReject] = useState<'type' | 'size' | 'small' | 'encode' | null>(null)
  // Mounted crop station: the decoded pick awaiting the user's square crop. The form owns the
  // bitmap and the object URL and releases them at every transition (confirm/cancel/fail/
  // replace/unmount) — releasing in the dialog's own unmount effect would revoke the URL under
  // StrictMode's mount cycle before the cropper's image ever loads.
  const [logoCrop, setLogoCrop] = useState<{
    source: LogoCropSource
    imageUrl: string
  } | null>(null)
  const logoCropRef = useRef<{ source: LogoCropSource; imageUrl: string } | null>(null)
  // The cropped preview (object URL) is independent from the persisted uri: the preview can show
  // while the upload is in flight or has failed. logoBlobRef holds the last cropped blob so the
  // failed state can retry without re-opening the picker.
  const [logoUpload, setLogoUpload] = useState<LogoUploadState>({ kind: 'idle' })
  const logoBlobRef = useRef<Blob | null>(null)
  const logoUploadAbortRef = useRef<AbortController | null>(null)
  const logoUri = logoUpload.kind === 'success' ? logoUpload.uri : null
  // Crop confirmed but no uri persisted yet (in flight or failed): Launch stays parked until the
  // success state lands; the failure surface owns the retry action.
  const logoUploadPending = logoUpload.kind === 'uploading' || logoUpload.kind === 'failed'
  const [name, setName] = useState('')
  const [symbol, setSymbol] = useState('')
  const [desc, setDesc] = useState('')
  const [linksOpen, setLinksOpen] = useState(false)
  const [website, setWebsite] = useState('')
  const [xHandle, setXHandle] = useState('')
  const [discord, setDiscord] = useState('')
  const [telegram, setTelegram] = useState('')
  // Default raise asset = UUSD; the whitelist has no UUSD (single-asset deployment) -> first asset
  const [fundType, setFundType] = useState(
    assets.find((asset) => asset.symbol === 'UUSD')?.symbol ?? assets[0]?.symbol ?? '',
  )
  const [govChain, setGovChain] = useState(chains[0] ? String(chains[0].chainId) : '')
  // Spoke chains = deployment chains other than the governance chain; initially empty = show the
  // "Select Chains" placeholder (intentional: no spoke preselected)
  const [selectedChainIds, setSelectedChainIds] = useState<string[]>([])
  const [duration, setDuration] = useState('')
  const [fast, setFast] = useState(false)
  // Launch dialog sequence (house discipline): the write's own three-step progress lives in
  // TxProgressDialog and, once it confirms, the registration spread dialog takes over as the
  // last dialog. `launch` snapshots the shape this run registered (symbol, targets, submit
  // chain), so the poller never reads a form the user has edited since.
  const [txOpen, setTxOpen] = useState(false)
  const [spreadOpen, setSpreadOpen] = useState(false)
  const [launch, setLaunch] = useState<{
    startedAt: number
    chainIds: number[]
    governanceChainId: number
    symbol: string
  } | null>(null)
  // Tx pipeline (form submit goes straight to the wallet — there is no review station between
  // them): fresh symbol probe + fresh quote → Type-4 session registration(). Spoke fan-out rides
  // the same session batch (payable legs carry the quoted native fees); the center generates
  // uniqueId on-chain (§source.memeverse.registration protocol). Progress = RegistrationSpreadDialog (per-chain deployment).
  const tx = useTxCenter()
  const confirm = useTxConfirm(locale, tx)
  // Confirmed handoff (house dialog-sequence discipline): the write leaves its progress dialog
  // to the registration spread dialog, and the write flow resets so the progress dialog never
  // re-opens behind it.
  useEffect(() => {
    if (!txOpen || tx.display !== 'confirmed') return
    setTxOpen(false)
    setSpreadOpen(true)
    tx.reset()
  }, [txOpen, tx.display, tx.reset])
  const [resolving, setResolving] = useState(false)
  // Locks the CTA while the click resolves the prewarmed spec (before startLaunch locks it).
  const [arming, setArming] = useState(false)
  // Launch-block reason for the form foot's error slot: 'unavailable' is transient; an occupied
  // symbol already names itself at the symbol field through the probe verdict, so the foot
  // stays silent for it
  const [resolveFailed, setResolveFailed] = useState<null | 'unavailable'>(null)
  // Latest-wins token for resolve rounds: bumped on every handleSubmit/Revise, snapshotted at
  // startLaunch entry — a round whose epoch moved on owns nothing anymore (neither the verdict
  // slot nor the wallet send it would trigger). Same stale-continuation class as useTxCenter's
  // runSeqRef, which cannot see this component-level promise chain.
  const resolveEpochRef = useRef(0)
  // Live hub fan-out quote (native base units); null = no quote yet or quote unavailable —
  // while a re-quote is in flight the previous shape's value stays on display until replaced
  const [fanOutFee, setFanOutFee] = useState<bigint | null>(null)
  // Live symbol occupancy, keyed by the probed symbol: a verdict for a symbol the user has
  // already edited past must not gate the current one. available=null = the probe has not landed
  // or cannot run, which is an unresolved verdict and never reads as "free".
  const [symbolProbe, setSymbolProbe] = useState<{
    symbol: string
    available: boolean | null
  } | null>(null)
  // object URL lifetime = component lifetime: replace/remove/unmount all reclaim it here in one
  // place (cleanup runs after the DOM image swap, so the old URL has no remaining references)
  useEffect(
    () => () => {
      if (logoUrl) URL.revokeObjectURL(logoUrl)
    },
    [logoUrl],
  )
  // Unmount release for the crop resources: StrictMode's mount-cycle cleanup sees a null ref
  // and no-ops — every other path releases through clearLogoCrop
  useEffect(
    () => () => {
      logoUploadAbortRef.current?.abort()
      const crop = logoCropRef.current
      if (crop) {
        URL.revokeObjectURL(crop.imageUrl)
        crop.source.bitmap.close()
      }
    },
    [],
  )
  const [invalid, setInvalid] = useState(false)
  // Instant validation (only changes when errors are reported, no counters
  // added for name/symbol): exceeding the byte limit reports during typing (value-driven); missing
  // required fields report after blur, untouched fields raise no early alarm; submit failure still
  // shows everything at once
  const [nameTouched, setNameTouched] = useState(false)
  const [symbolTouched, setSymbolTouched] = useState(false)
  const [durationTouched, setDurationTouched] = useState(false)
  const [descTouched, setDescTouched] = useState(false)
  const [linksTouched, setLinksTouched] = useState(false)

  // Counters read the submitted value: the payload is trimmed on the way out, so a raw count would
  // paint an error and a red counter for trailing spaces the submit gate would never block
  const nameBytes = byteLength(name.trim())
  const symbolBytes = byteLength(symbol.trim())
  const descBytes = byteLength(desc.trim())
  const numericDuration = Number(duration || 0)

  const logoInvalid = invalid && logoUrl == null
  const logoFieldInvalid =
    logoInvalid || logoReject != null || logoUpload.kind === 'failed'
  const nameInvalid =
    nameBytes > NAME_SYMBOL_MAX_BYTES || ((nameTouched || invalid) && nameBytes < 1)
  // Occupancy is judged on the raw value: value-driven like the byte limit, reported during typing;
  // submit interception uses the trimmed cleanSymbol (same source as the actual registration param),
  // so trailing whitespace only counts as a hit at submit time.
  // Two sources feed it: the sample set, and the hub's own previewRegistration verdict.
  // The onchain term only counts inside the contract's length window — previewRegistration mirrors
  // registration's InvalidLength gate (.sol:115) and answers false for an empty or over-long
  // symbol, which the byte-limit error already reports and must not surface as "taken".
  const probeSymbol = symbol.trim()
  const probeInWindow =
    probeSymbol.length >= 1 && byteLength(probeSymbol) <= NAME_SYMBOL_MAX_BYTES
  const probeFresh = symbolProbe != null && symbolProbe.symbol === probeSymbol
  // null = unresolved (not probed, no wallet on the gov exec chain, or an unreadable probe)
  const probeVerdict = probeInWindow && probeFresh ? (symbolProbe?.available ?? null) : null
  const symbolTaken = occupiedSymbols.includes(symbol) || probeVerdict === false
  const symbolInvalid =
    symbolTaken ||
    symbolBytes > NAME_SYMBOL_MAX_BYTES ||
    ((symbolTouched || invalid) && symbolBytes < 1)
  // A box filled with breaks or invisible fillers carries no content at all: report it while
  // typing as missing, like the byte limit. A truly empty field still waits for blur so an
  // untouched one raises no early alarm. A blank-line run inside real text is its own case — the
  // padding is what has to go.
  const descIssueState = descIssue(desc)
  const descInvalid =
    descBytes > DESC_MAX_BYTES ||
    descIssueState === 'blank-lines' ||
    (descIssueState === 'empty' && (desc.length > 0 || descTouched || invalid))
  const durationRangeOk = durationInRange(numericDuration, config)
  // With config=null the submit button is already disabled; blur must not misreport "params
  // unavailable" as a user input error
  const durationInvalid = (durationTouched || invalid) && config != null && !durationRangeOk
  // Per-tile verdicts drive aria-invalid on the four inputs; linksInvalid additionally covers
  // the shared error line under the disclosure (tiny tiles can host a message each)
  const websiteFieldOk = websiteOk(website)
  const xFieldOk = handleOk(COMMUNITY_PREFIXES.x, xHandle, X_HANDLE_PATTERN)
  const discordFieldOk = handleOk(COMMUNITY_PREFIXES.discord, discord, DISCORD_INVITE_PATTERN)
  const telegramFieldOk = handleOk(COMMUNITY_PREFIXES.telegram, telegram, TELEGRAM_HANDLE_PATTERN)
  const linksJudged = linksTouched || invalid
  const linksInvalid =
    linksJudged && !(websiteFieldOk && xFieldOk && discordFieldOk && telegramFieldOk)

  const govChainOption = chains.find((chain) => String(chain.chainId) === govChain) ?? null
  // Spoke chains = deployment chains other than the governance chain (the governance chain is
  // not in the dropdown); each spoke costs one cross-chain fan-out fee
  const spokeOptions = chains.filter((chain) => String(chain.chainId) !== govChain)
  // Stable identity across renders: the quote effect keys on selectedChains, and a fresh filter
  // array every render would restart the debounce on unrelated interactions
  const selectedChains = useMemo(
    () => chains.filter((chain) => selectedChainIds.includes(String(chain.chainId))),
    [chains, selectedChainIds],
  )
  // Fee semantics: the registration tx pays the hub fan-out in one payment with msg.value, priced
  // by the live venue quote (see the quote effect below); the fee's native symbol therefore
  // follows the chain the wallet actually submits on. Submission is NOT tied to the governance
  // chain: that chain is only `omnichainIds[0]` (MemeverseLauncherUpgradeable.sol:292, deciding
  // where the YieldVault/Governor deploy), while `registration()` and `registerAtCenter()`
  // enforce no origin-chain constraint
  // (MemeverseRegistrationCenterUpgradeable.sol:173-215, MemeverseRegistrarOmnichain.sol:75-86).
  // The submit chain is the PAGE chain, provided that chain's deployment table carries a
  // venue (a center = hub-direct, a registrar = the request crosses to the hub); the wallet
  // silently follows the page chain. A page chain without a venue falls back to the
  // governance exec chain (always venues-equipped) — no user-facing chain prompt.
  const pageChainOption = walletChains.find((chain) => chain.chainId === pageChainId) ?? null
  const pageVenue = useMemo(() => {
    const resolved = getClientChainConfig(pageChainId)
    if (resolved?.status !== 'ok' || resolved.config.contracts.status !== 'deployed') return null
    return resolved.config.contracts.addresses
  }, [pageChainId])
  const submitCenterAddr = (pageVenue?.MemeverseRegistrationCenter ?? null) as Hex | null
  const submitRegistrarAddr = (pageVenue?.MemeverseRegistrarOmnichain ?? null) as Hex | null
  const govChainId = govChainOption != null ? govChainOption.chainId : null
  const govExecChainId = govChainId != null ? executionChainId(govChainId) : null
  const submitChainId =
    submitCenterAddr != null || submitRegistrarAddr != null
      ? pageChainId
      : govExecChainId
  const nativeSymbol =
    pageChainOption?.nativeSymbol ?? govChainOption?.nativeSymbol ?? ''
  // Zero state (fee truly 0 = local-chain origin and no Spoke selected; also while the live quote
  // is in flight or unavailable): hide the whole cross-chain fee block, keep only the launch button
  const showFee = config != null && govChainOption != null && fanOutFee != null && fanOutFee > 0n

  // Onchain registration (uniqueId is center-generated, §source.memeverse.registration). The venue follows the submit
  // chain's deployment table, never the governance chain's.
  const uAssetKey = `UAsset.${fundType}`
  // One submit-chain gate for everything chain-scoped: the fee quote and the symbol probe arm
  // on it, the submit gate derives from it — tightening here must reach all three.
  const quoteOnSubmitChain = connected && center.source === 'real' && submitChainId != null
  // One predicate for both launch-gate halves: the submit button's disabled state and
  // startLaunch's first-line guard must not drift apart (a diverged pair leaves either a
  // dead button or a click that silently no-ops). tx.active keeps the button parked while a
  // write is staged/running/holding a terminal state, until a dialog close resets the flow;
  // logoUploadPending parks it from crop confirm until the persisted uri lands.
  const executionReady = quoteOnSubmitChain && govChainOption != null
  const launchGated = !executionReady || resolving || tx.active || logoUploadPending
  // The click's chain reads up to the review card: Launch says it is preparing while they run.
  const launchBusy = arming || resolving || confirm.preparing
  // Wallet parked on a chain without a venue (mainnet, or an undeployed table): the fee block is
  // hidden without a quote, so a disabled Launch alone reads as a dead end — the submit slot
  // becomes the network switch instead, same in-place escape as the participation dialog. Live
  // account source only; the `source: 'harness'` seam unit tests inject keeps the plain button.

  // Targets travel in the contract's chain-id domain: quoteSend/registration compare
  // uint32(block.chainid) and the LzEndpointRegistry keys by chain id — never the LayerZero eid.
  function registrationTargets(): number[] {
    const ids: number[] = []
    for (const id of [govChainOption?.chainId, ...selectedChains.map((chain) => chain.chainId)]) {
      if (id == null) continue
      const entry = getClientChainConfig(id)
      if (entry.status === 'ok') ids.push(executionChainId(id))
    }
    return ids
  }

  // Live registration fee (page brief: 费用报价=RPC 参数联动刷新): re-quote the venue's own
  // fee whenever the registration shape moves; the fee card stays hidden until a real quote
  // lands. The quote rides the wallet provider — only meaningful on the submit chain, the same
  // gate that arms submission.
  useEffect(() => {
    if (!quoteOnSubmitChain) {
      setFanOutFee(null)
      return
    }
    let cancelled = false
    const clearFee = () => {
      if (!cancelled) setFanOutFee(null)
    }
    const timer = setTimeout(() => {
      void (async () => {
        const hub = createExecReader(submitChainId)
        if (hub == null) {
          clearFee()
          return
        }
        const uAsset = hub.addresses[uAssetKey] as Hex | undefined
        if (uAsset == null) {
          clearFee()
          return
        }
        const shape = buildRegistrationShape({
          name,
          symbol,
          desc,
          uri: logoUri ?? '',
          website,
          xHandle,
          discord,
          telegram,
          omnichainIds: registrationTargets(),
          uAsset,
          flashGenesis: fast,
        })
        const centerAddr = hub.addresses.MemeverseRegistrationCenter as Hex | undefined
        if (centerAddr != null) {
          const fee = await quoteRegistrationFanOut(hub.reader, centerAddr, shape)
          // Same 11/10 headroom the submit leg applies — the preview shows what the send pays
          if (!cancelled) {
            setFanOutFee(fee == null ? null : (fee * REGISTRATION_VALUE_HEADROOM_NUM) / REGISTRATION_VALUE_HEADROOM_DEN)
          }
          return
        }
        // Spoke origin: the hub is not the wallet's chain, so the native-drop value that must
        // fund the hub-side registration comes from the server action; the displayed total is
        // the registrar's own quoteRegister over that value (delivery fee + drop, one payment).
        const registrarAddr = hub.addresses.MemeverseRegistrarOmnichain as Hex | undefined
        if (registrarAddr == null) {
          clearFee()
          return
        }
        const hubFee = await quoteHubRegistrationFanOutFee(shape)
        if (hubFee == null) {
          clearFee()
          return
        }
        if (cancelled) return
        const nativeDrop =
          (BigInt(hubFee) * REGISTRATION_VALUE_HEADROOM_NUM) / REGISTRATION_VALUE_HEADROOM_DEN
        const fee = await quoteSpokeRegisterFee(
          hub.reader,
          registrarAddr,
          { ...shape, durationDays: BigInt(numericDuration) },
          nativeDrop,
        )
        // Same 11/10 headroom the submit leg applies — the preview shows what the send pays
        if (!cancelled) {
          setFanOutFee(fee == null ? null : (fee * REGISTRATION_VALUE_HEADROOM_NUM) / REGISTRATION_VALUE_HEADROOM_DEN)
        }
      })()
    }, 400)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [
    quoteOnSubmitChain,
    submitChainId,
    uAssetKey,
    govChainOption,
    selectedChains,
    name,
    symbol,
    desc,
    website,
    xHandle,
    discord,
    telegram,
    fast,
    numericDuration,
    logoUri,
  ])

  // Live symbol occupancy (page brief: symbol 占用校验=RPC 实时防抖): re-probe the hub whenever the
  // symbol moves. Occupancy is per-candidate and time-relative
  // (block.timestamp > symbolRegistry[symbol].endTime, .sol:112-118), so it can only be answered
  // for the symbol the user is typing — there is no enumerable occupied set for the page to
  // snapshot at render time, which is why the onchain repository hands down no occupancy list.
  useEffect(() => {
    // Outside the contract's length window previewRegistration answers false for a different
    // reason — .sol:115 mirrors registration's InvalidLength gate — and the derivation below
    // discards the value, so skip the read instead of spending an RPC on a verdict nothing consumes
    if (!quoteOnSubmitChain || !probeInWindow) {
      setSymbolProbe(null)
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void (async () => {
        const hub = createExecReader(submitChainId)
        if (hub == null) return
        const probed = symbol.trim()
        // Hub venue reads the registry through the wallet provider; spoke origin reads it via
        // the server action (the registry lives on the hub, not the wallet's chain) — same
        // null-means-unresolved discipline either way.
        const centerAddr = hub.addresses.MemeverseRegistrationCenter as Hex | undefined
        const available =
          centerAddr != null
            ? await readSymbolAvailable(hub.reader, centerAddr, probed)
            : await readHubSymbolAvailability(probed)
        if (!cancelled) setSymbolProbe({ symbol: probed, available })
      })()
    }, 400)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [quoteOnSubmitChain, probeInWindow, submitChainId, symbol])

  // Layer 2: build this registration (and measure its fee) while the draft is still. The click
  // on the same draft reuses the product; anything else builds at click time. The gate mirrors
  // handleSubmit's: an incomplete draft never reaches the chain.
  const activeProvider = useActiveEip1193Provider()
  const prewarm = useWritePrewarm({
    enabled:
      !launchGated &&
      !arming &&
      !confirm.preparing &&
      !confirm.open &&
      logoUri != null &&
      registrationInputsOk({
        logoUri,
        name: name.trim(),
        symbol: symbol.trim(),
        desc: desc.trim(),
        occupiedSymbols,
        symbolAvailable: probeVerdict,
        duration: numericDuration,
        config,
      }) &&
      communitiesInputsOk(website, xHandle, discord, telegram),
    account: center.address as string | null,
    draftKey: `${submitChainId}:${govChain}:${selectedChainIds.join(',')}:${fundType}:${name}:${symbol}:${desc}:${website}:${xHandle}:${discord}:${telegram}:${duration}:${fast}:${logoUri ?? ''}`,
    chainId: submitChainId,
    provider: activeProvider,
    build: async () => {
      const prepared = await prepareLaunch()
      if (prepared?.kind === 'ready') confirm.prewarm(prepared.spec)
      return prepared
    },
  })

  type LaunchPrepared =
    | { kind: 'ready'; spec: WriteSpec; totalFee: bigint; chainIds: number[]; symbol: string }
    | { kind: 'occupied'; symbol: string }
    | { kind: 'unavailable' }

  /**
   * Reads + batch assembly for the current draft. No chain alignment and no UI state: the
   * click calls it after aligning the wallet, the background prewarm calls it while the user
   * is still typing. Returns null when the submit chain cannot serve a registration at all.
   */
  async function prepareLaunch(): Promise<LaunchPrepared | null> {
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    if (!provider || !eoa || submitChainId == null || govChainOption == null) return null
    const resolved = getClientChainConfig(submitChainId)
    if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') return null
    const contracts = resolved.config.contracts.addresses
    // The hub takes RegistrationCenter.registration; spokes take
    // RegistrarOmnichain.registerAtCenter (same param, forwarded to the hub).
    const centerAddr = contracts.MemeverseRegistrationCenter as Hex | undefined
    const spokeAddr = contracts.MemeverseRegistrarOmnichain as Hex | undefined
    const hook = contracts.MemeverseUniswapHook as Hex | undefined
    const kernel = resolved.config.kernel7702Implementation as Hex
    const uAsset = contracts[uAssetKey] as Hex | undefined
    if (!hook || !uAsset || (!centerAddr && !spokeAddr)) return { kind: 'unavailable' }
    // The guard proves a spoke venue exists whenever the center branch is not taken.
    const spoke = spokeAddr as Hex
    const omnichainIds = registrationTargets()
    // The contract requires a non-empty target set, and the governance chain is its first entry:
    // an empty list means the governance chain itself is not deployable, so nothing can be priced.
    if (omnichainIds.length === 0) return { kind: 'unavailable' }
    const shape = buildRegistrationShape({
      name,
      symbol,
      desc,
      uri: logoUri ?? '',
      website,
      xHandle,
      discord,
      telegram,
      omnichainIds,
      uAsset,
      flashGenesis: fast,
    })
    const param = { ...shape, durationDays: BigInt(numericDuration) }
    try {
      const reader = makeContractReader(provider, resolved.config.viemChain)
      // Venue branch. Hub: direct registration, priced by the hub's own fan-out quote. Spoke: the
      // request crosses to the hub carrying a native drop that funds the hub-side fan-out, priced
      // by the registrar's own quoteRegister (quote and send share one definition, so the quoted
      // total is exactly what registerAtCenter enforces).
      let action: BatchExecution
      let targetContract: Hex
      let functionName: string
      let totalFee: bigint
      let crossChain: boolean
      if (centerAddr != null) {
        // Fresh occupancy probe at submit: the debounced hint may predate the last edit, and
        // registration() reverts with SymbolNotUnlock, so fail closed rather than price and send
        const symbolFree = await readSymbolAvailable(reader, centerAddr, param.symbol)
        if (symbolFree === false) {
          return { kind: 'occupied', symbol: param.symbol }
        }
        // Fresh quote at submit prices both the displayed fee row and msg.value — a stale display
        // quote never funds the send. The 11/10 headroom covers the wallet-signing window: the
        // center re-quotes at execution (InsufficientLzFee below the live quote), and the excess
        // stays on the center as owner-sweepable gas dust.
        const hubFee = await quoteRegistrationFanOut(reader, centerAddr, param)
        if (hubFee == null) {
          return { kind: 'unavailable' }
        }
        totalFee = (hubFee * REGISTRATION_VALUE_HEADROOM_NUM) / REGISTRATION_VALUE_HEADROOM_DEN
        action = registerAtCenterCall(centerAddr, param, totalFee)
        targetContract = centerAddr
        functionName = 'registration'
        // Completion is local only when every target IS the submit chain; any other target
        // needs the hub's fan-out delivery (registration() sends a LayerZero packet per remote)
        crossChain = omnichainIds.some((id) => id !== submitChainId)
      } else {
        // Occupancy and the hub-side native-drop value are both hub-chain facts — one server
        // round (parallel), then the registrar quote prices the delivery.
        const [symbolFree, hubFee] = await Promise.all([
          readHubSymbolAvailability(param.symbol),
          quoteHubRegistrationFanOutFee(shape),
        ])
        if (symbolFree === false) {
          return { kind: 'occupied', symbol: param.symbol }
        }
        if (hubFee == null) {
          return { kind: 'unavailable' }
        }
        const nativeDrop =
          (BigInt(hubFee) * REGISTRATION_VALUE_HEADROOM_NUM) / REGISTRATION_VALUE_HEADROOM_DEN
        const spokeFee = await quoteSpokeRegisterFee(reader, spoke, param, nativeDrop)
        if (spokeFee == null) {
          return { kind: 'unavailable' }
        }
        // 11/10 over the quoted total covers the signing window (registerAtCenter re-quotes at
        // execution); the endpoint refunds anything above the live quote to the sender, so the
        // headroom costs nothing when unused.
        totalFee = (spokeFee * REGISTRATION_VALUE_HEADROOM_NUM) / REGISTRATION_VALUE_HEADROOM_DEN
        action = registerViaSpokeCall(spoke, param, nativeDrop, totalFee)
        targetContract = spoke
        functionName = 'registerAtCenter'
        crossChain = true
      }
      const { calls, calldata: batch } = buildSessionWrite({ hook, action })
      const spec: WriteSpec = {
        review: {
          chainId: submitChainId,
          account: eoa,
          targetContract,
          functionName,
          inputs: `${param.name} (${param.symbol})`,
          minOutput: '—',
          fee: totalFee > 0n ? `${formatBaseUnits(totalFee, 18, locale)} ${nativeSymbol}` : '—',
          gasPayer: eoa,
          authorizationChange: '—',
          estimatedGas: '—',
          nativeBalance: '—',
        },
        kernel,
        expectedChainId: submitChainId,
        batchCallData: batch,
        calls,
        value: totalFee,
        quoteId: `register:${param.symbol}:${govChain}:${selectedChainIds.join(',')}:${submitChainId}`,
        minOutput: '—',
        slippageBps: 0,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        manifestVersion: resolved.config.contracts.abiVersion,
        crossChain,
      }
      return { kind: 'ready', spec, totalFee, chainIds: omnichainIds, symbol: param.symbol }
    } catch {
      return { kind: 'unavailable' }
    }
  }

  async function startLaunch(
    resolvePrepared?: () => Promise<LaunchPrepared | null>,
  ): Promise<void> {
    // Busy keeps the button clickable (it stays lit), so the staged/preparing window gates here
    // too: a second submit must not start a second preparation.
    if (launchGated || confirm.preparing || confirm.open || submitChainId == null || govChainOption == null) return
    const myEpoch = resolveEpochRef.current
    const provider = getActiveEip1193Provider()
    const eoa = center.address as Hex | null
    if (!provider || !eoa) return
    // Locked and visibly busy from here: the alignment below is a chain round trip too, and a
    // second submit must not start a second preparation.
    setResolving(true)
    setResolveFailed(null)
    try {
      // Submission-time alignment: the wallet silently moves to the submit chain. A refusal
      // stops the round and surfaces the foot failure line (aligned with the catch block).
      if (!(await ensureExecutionChain(submitChainId))) {
        if (resolveEpochRef.current === myEpoch) setResolveFailed('unavailable')
        return
      }
      // A spec built while the draft was still is resolved only after this alignment (a cold
      // build must read the chain the send executes on) and accepted only for the same chain
      // and payer. A verdict product (occupied/unavailable) signs nothing. A round retired
      // mid-flight (Revise/close) owns nothing.
      const supplied = resolvePrepared ? await resolvePrepared() : null
      if (resolveEpochRef.current !== myEpoch) return
      const usable =
        supplied != null &&
        (supplied.kind !== 'ready' ||
          specMatches({ spec: supplied.spec, chainId: submitChainId, account: eoa }))
      const ready = usable ? supplied : await prepareLaunch()
      if (resolveEpochRef.current !== myEpoch) return
      if (ready == null) return
      if (ready.kind === 'occupied') {
        setSymbolProbe({ symbol: ready.symbol, available: false })
        return
      }
      if (ready.kind === 'unavailable') {
        setResolveFailed('unavailable')
        return
      }
      // The confirmed fee row reads the same quote that funds the send.
      setFanOutFee(ready.totalFee)
      // Snapshot the registered shape at the CONFIRM click — the status dialog polls the hub
      // by symbol and needs a time floor that separates THIS registration from an older
      // window. Preparing alone must not open the progress dialog or start that clock.
      await confirm.request(ready.spec, {
        onBeforeExecute: () => {
          setLaunch({
            startedAt: Math.floor(Date.now() / 1000),
            chainIds: ready.chainIds,
            governanceChainId: ready.chainIds[0]!,
            symbol: ready.symbol,
          })
          setTxOpen(true)
        },
      })
    } catch {
      if (resolveEpochRef.current === myEpoch) setResolveFailed('unavailable')
    } finally {
      setResolving(false)
    }
  }

  function pickLogo(file: File | undefined) {
    // The file picker can bypass the accept restriction: the input-side guards get a second pass
    // in onChange — type/size before decode, the pixel floor after it
    if (!file) return
    const input = logoInputRef.current
    if (!LOGO_ACCEPTED_TYPES.has(file.type)) {
      setLogoReject('type')
      // Clear the value so re-picking the same file re-fires onChange
      if (input) input.value = ''
      return
    }
    if (file.size > LOGO_INPUT_MAX_BYTES) {
      setLogoReject('size')
      if (input) input.value = ''
      return
    }
    void decodeLogo(file).then((bitmap) => {
      // The pick may have moved on while the decode was in flight
      if (input?.files?.[0] !== file) {
        bitmap?.close()
        return
      }
      // The file is captured; clear the value so re-picking it re-fires onChange
      input.value = ''
      if (!bitmap) {
        setLogoReject('type')
        return
      }
      if (!logoMinEdgeOk(bitmap.width, bitmap.height)) {
        bitmap.close()
        setLogoReject('small')
        return
      }
      setLogoReject(null)
      clearLogoCrop()
      const next = { source: { bitmap }, imageUrl: URL.createObjectURL(file) }
      logoCropRef.current = next
      setLogoCrop(next)
    })
  }

  function clearLogoCrop() {
    const crop = logoCropRef.current
    if (crop) {
      URL.revokeObjectURL(crop.imageUrl)
      crop.source.bitmap.close()
      logoCropRef.current = null
    }
    setLogoCrop(null)
  }

  function runLogoUpload(blob: Blob) {
    // A newer pick retires this run: abort its fetch and let the continuation bail by the
    // aborted signal, so a stale success/failure can never clobber the newer state.
    logoUploadAbortRef.current?.abort()
    const controller = new AbortController()
    logoUploadAbortRef.current = controller
    setLogoUpload({ kind: 'uploading' })
    void uploadLogoBlob(blob, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      if (result.status === 'ok') {
        setLogoUpload({ kind: 'success', uri: result.uri })
      } else {
        setLogoUpload({ kind: 'failed' })
      }
    })
  }

  function retryLogoUpload() {
    const blob = logoBlobRef.current
    if (blob) runLogoUpload(blob)
  }

  function acceptCroppedLogo(blob: Blob) {
    // Create the object URL once before the state write, never inside the updater: React
    // StrictMode/concurrent replay can re-invoke updaters and leak the discarded URL. The
    // [logoUrl] cleanup effect revokes the previous URL on this state change.
    const nextUrl = URL.createObjectURL(blob)
    setLogoUrl(nextUrl)
    clearLogoCrop()
    // The cropped blob is the upload payload: persist it for retry, then relay it to R2. The
    // returned HTTPS URL becomes the registration uri; until it lands, Launch stays gated.
    logoBlobRef.current = blob
    runLogoUpload(blob)
  }

  function cropFailed() {
    // The pick already passed type/decode: this is an encode-pipeline failure, not a bad format
    clearLogoCrop()
    setLogoReject('encode')
  }

  /** Enter during IME composition does not trigger submit (same guard for all numeric inputs
   *  site-wide) */
  function guardImeEnter(event: KeyboardEvent) {
    if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229))
      event.preventDefault()
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    // Launch stays clickable while its write is being prepared (it keeps its lit skin), and
    // Enter submits too: a second submit must stop HERE. Further down this handler bumps the
    // resolve epoch, which retires the round already in flight — the launch would be silently
    // undone and nothing would open.
    if (arming || resolving || confirm.preparing || confirm.open || logoUploadPending) return
    // Whitespace-only is not valid input: trim first, then test emptiness, write the cleaned value
    // back to state (review page/success dialog draw from the same source as validation)
    const cleanName = name.trim()
    const cleanSymbol = symbol.trim()
    const cleanDesc = desc.trim()
    setName(cleanName)
    setSymbol(cleanSymbol)
    setDesc(cleanDesc)
    const ok = registrationInputsOk({
      logoUri,
      name: cleanName,
      symbol: cleanSymbol,
      desc: cleanDesc,
      occupiedSymbols,
      symbolAvailable: probeVerdict,
      duration: numericDuration,
      config,
    })
    if (!ok) {
      setInvalid(true)
      return
    }
    if (!communitiesInputsOk(website, xHandle, discord, telegram)) {
      // The error row and tile aria-invalid live inside the disclosure: open it so a blocked
      // Launch never looks like a silent no-op when Communities was collapsed.
      setInvalid(true)
      setLinksOpen(true)
      return
    }
    setInvalid(false)
    // Re-entry clears the previous resolve verdict: the launch foot renders the unavailable
    // slot unconditionally, so a stale failure from an earlier launch would show before the
    // next one runs (handleSubmit is the only entry into startLaunch). The epoch bump also
    // retires any resolve round still in flight — its continuation must not refill this
    // slot or send for the old parameters.
    resolveEpochRef.current += 1
    setResolveFailed(null)
    setArming(true)
    void (async () => {
      try {
        // A spec prewarmed for this draft and chain is used as-is; anything else is built
        // now inside startLaunch(). A failed prewarm never blocks the click.
        // Resolved after startLaunch aligned the wallet: a cold build must read the chain
        // the send executes on.
        await startLaunch(() => prewarm.resolve())
      } finally {
        setArming(false)
      }
    })()
  }

  /** Progress dialog ✕ before the confirmed handoff (or on a failure outcome) = end of the
      write lifecycle: reset the flow so Launch re-arms. */
  function dismissTxDialog() {
    setTxOpen(false)
    confirm.reset()
    tx.reset()
    setLaunch(null)
    resetFormInputs()
  }

  /** Spread dialog close (✕) = the registration run is over without a jump: the write
      lifecycle already ended at the confirmed handoff; reset the rest — including the form
      itself, so the next launch starts from a clean draft. */
  function closeSpread() {
    setSpreadOpen(false)
    confirm.reset()
    tx.reset()
    setLaunch(null)
    resetFormInputs()
  }

  /** Clean-draft reset after a dialog close: every input back to its initial value, touched
      flags and verdicts cleared, logo resources released (the object URL is revoked by the
      [logoUrl] cleanup effect), the file input emptied so re-picking the same file re-fires.
      The epoch bump retires any resolve round still in flight. */
  function resetFormInputs() {
    clearLogoCrop()
    setLogoUrl(null)
    setLogoReject(null)
    logoUploadAbortRef.current?.abort()
    logoUploadAbortRef.current = null
    logoBlobRef.current = null
    setLogoUpload({ kind: 'idle' })
    if (logoInputRef.current) logoInputRef.current.value = ''
    setName('')
    setSymbol('')
    setDesc('')
    setWebsite('')
    setXHandle('')
    setDiscord('')
    setTelegram('')
    setFundType(assets.find((asset) => asset.symbol === 'UUSD')?.symbol ?? assets[0]?.symbol ?? '')
    setGovChain(chains[0] ? String(chains[0].chainId) : '')
    setSelectedChainIds([])
    setDuration('')
    setFast(false)
    setLinksOpen(false)
    setInvalid(false)
    setNameTouched(false)
    setSymbolTouched(false)
    setDurationTouched(false)
    setDescTouched(false)
    setLinksTouched(false)
    setResolveFailed(null)
    setSymbolProbe(null)
    setFanOutFee(null)
    resolveEpochRef.current += 1
  }

  /** Fees card merged at the tail of the form card: below the Communities
      disclosure row, in order: quote head / total row / payment note / Launch CTA; in the zero
      state (fee truly 0) the head and quote row hide together, keeping only the launch button */
  function renderLaunchFoot() {
    return (
      <section
        className="create-launch-foot"
        aria-labelledby={showFee ? 'create-quote-title' : undefined}
      >
        {showFee ? (
          <div className="create-fee">
            <div className="create-fee__row">
              <span className="create-fee__title">
                <h2 id="create-quote-title" className="create-fee__label">
                  {/* Official LayerZero mark (cropped from the published wordmark asset,
                    layerzero.network/images/logo-layerzero.png) — never redrawn. Rendered as a
                    CSS mask over the cyan token so the icon keeps the hub's functional color. */}
                <span className="create-fee__mark" aria-hidden="true" />
                  {copy.create.quoteTitle}
                </h2>
                {/* The fee is LayerZero's, not ours: the ⓘ opens the provenance ledger (purpose,
                    payment coin, zero Outrun share) signed by the official wordmark. Asset =
                    layerzero.network's published logo, inverted for the dark shell — never
                    redrawn or substituted. */}
                <Tooltip>
                  <TooltipTrigger
                    className="create-info create-fee__info"
                    aria-label={copy.create.quoteFeeInfoTitle}
                  >
                    <Info aria-hidden="true" />
                  </TooltipTrigger>
                  <TooltipContent data-fee-tooltip="">
                    <div className="create-fee__tooltip">
                      <strong>{copy.create.quoteFeeInfoTitle}</strong>
                      <p>{copy.create.quoteFeeInfoBody}</p>
                      <span className="create-fee__powered">
                        {copy.create.quoteFeePoweredBy}
                        <img
                          src="/brand/layerzero-wordmark.png"
                          alt={copy.common.brandLayerZero}
                          width={46}
                          height={12}
                        />
                        {copy.create.quoteFeePoweredSuffix}
                      </span>
                    </div>
                  </TooltipContent>
                </Tooltip>
              </span>
              <span className="create-fee__value" data-numeric>
                {formatBaseUnits(fanOutFee, 18, locale)} {nativeSymbol}
              </span>
            </div>
          </div>
        ) : null}
        {/* Submit slot three-way: unconnected = connect-wallet button (clicking it hits the same
            connection toggle as the header; Launch returns unchanged after connecting and no
            entered draft resets); a page chain without a venue silently submits via the
            governance exec chain (the wallet is aligned at submission). The slot keeps the
            ax-ghost-cta skin. */}
        {connected ? (
          <Button
            type="submit"
            className="ax-ghost-cta create-submit"
            size="lg"
            {...ctaBusyProps(launchBusy)}
            disabled={
              !launchBusy &&
              (launchGated ||
                assets.length === 0 ||
                chains.length === 0 ||
                config == null ||
                confirm.open)
            }
          >
            {launchBusy ? (
              <CtaBusyLabel locale={locale} action={copy.create.submit} />
            ) : (
              copy.create.submit
            )}
          </Button>
        ) : (
          <Button
            type="button"
            variant="default"
            className="ax-ghost-cta create-submit"
            size="lg"
            onClick={toggleWallet}
          >
            <WalletCards data-icon="inline-start" aria-hidden="true" />
            {copy.common.connect}
          </Button>
        )}
        {/* Transient resolve failures only: an occupied symbol already names itself at the
            symbol field through the probe verdict, so the foot stays silent for it */}
        {resolveFailed === 'unavailable' ? (
          <FieldError>{copy.common.degrade.errorBody}</FieldError>
        ) : null}
        {config ? <SourceRef value={config.sourceRef} /> : null}
      </section>
    )
  }

  // Confirm receipt (§7.1 custom body): one receipt plate — the identity head carries
  // name + symbol, the rule rows restate every registration parameter that costs money or
  // decides where the verse lands. The omni deploy fee rides the same fresh quote that
  // funds the send (setFanOutFee at submit), and hides at zero exactly like the form's
  // fee card. Name lookups come from the page chain list: the wallet's chain list need
  // not contain every deployable spoke (the old fallback printed bare chain ids).
  const confirmReview: ConfirmReview = {
    kind: 'custom',
    content: (
      <div className="tx-confirm__plate">
        <div className="create-review__identity">
          <span className="create-review__name">{name.trim()}</span>
          <span className="create-review__symbol ax-ticker">{symbol.trim()}</span>
        </div>
        <dl className="swap-review__extra">
          <div className="swap-review__meta-row">
            <dt>{copy.create.fundTypeLabel}</dt>
            <dd>{fundType}</dd>
          </div>
          {govChainOption ? (
            <div className="swap-review__meta-row">
              <dt>{copy.create.govChainLabel}</dt>
              <dd>{govChainOption.name}</dd>
            </div>
          ) : null}
          <div className="swap-review__meta-row">
            <dt>{copy.create.chainsLabel}</dt>
            <dd>
              {selectedChains.length > 0
                ? selectedChains.map((chain, index) => (
                    <Fragment key={chain.chainId}>
                      {/* Each name stays whole — a break inside a chain name reads as two
                          chains; breaks happen at the separators only */}
                      {index > 0 ? ' · ' : null}
                      <span className="create-review__chain">{chain.name}</span>
                    </Fragment>
                  ))
                : copy.create.noneYet}
            </dd>
          </div>
          <div className="swap-review__meta-row">
            <dt>{copy.create.durationLabel}</dt>
            <dd data-numeric>
              {numericDuration}{' '}
              {numericDuration === 1 ? copy.create.dayUnitOne : copy.create.dayUnit}
            </dd>
          </div>
          <div className="swap-review__meta-row">
            <dt>{copy.create.fastLabel}</dt>
            <dd>{fast ? copy.create.enabled : copy.create.disabled}</dd>
          </div>
          {showFee ? (
            <div className="swap-review__meta-row">
              <dt>{copy.create.quoteTitle}</dt>
              <dd data-numeric>
                {formatBaseUnits(fanOutFee, 18, locale)} {nativeSymbol}
              </dd>
            </div>
          ) : null}
        </dl>
      </div>
    ),
  }

  return (
    <>
    <div className="create-layout">
      <div className="workbench-primary">
        {/* required only carries the required-field semantics for screen-reader announcement;
            validation goes through handleSubmit (noValidate disables native constraints) */}
        <form id="create-form" className="create-form" onSubmit={handleSubmit} noValidate autoComplete="off">
          {/* First form item: Fast Genesis = label + ⊙ + toggle switch; off by default so it is
              naturally optional, no badge attached */}
          <Field>
            <div className="create-fast-row">
              <span className="create-fast__label">{copy.create.fastLabel}</span>
              <FieldInfo text={copy.create.fastNote} />
              <Switch
                aria-label={copy.create.fastLabel}
                checked={fast}
                onCheckedChange={(checked) => setFast(checked)}
              />
            </div>
          </Field>

          <FieldSet>
            <FieldGroup>
              <div className="create-identity">
                <Field
                  className="create-identity__logo"
                  data-invalid={logoFieldInvalid ? true : undefined}
                >
                  <FieldLabel htmlFor="create-logo">
                    {copy.create.logoLabel}
                    <FieldInfo text={copy.create.logoHint} />
                  </FieldLabel>
                  <div className="create-logo">
                    {/* Replace = click the box itself: the label always re-opens the picker,
                        no separate action buttons */}
                    <label className="create-logo__box" htmlFor="create-logo">
                      {logoUrl ? (
                        <img src={logoUrl} alt="" />
                      ) : (
                        <>
                          <ImagePlus aria-hidden="true" />
                          <span>{copy.create.logoChoose}</span>
                        </>
                      )}
                      {logoUpload.kind === 'uploading' ? (
                        <span className="create-logo__status">{copy.create.logoUploading}</span>
                      ) : null}
                    </label>
                  </div>
                  <input
                    ref={logoInputRef}
                    id="create-logo"
                    name="create-logo"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="sr-only"
                    required
                    /* aria-label pins the name: overrides the multi-label concatenation so screen
                       readers announce only the field name, without the target box copy */
                    aria-label={copy.create.logoLabel}
                    aria-invalid={logoFieldInvalid ? true : undefined}
                    aria-describedby={logoFieldInvalid ? logoErrorId : undefined}
                    onChange={(event) => pickLogo(event.target.files?.[0])}
                  />
                  {logoReject ? (
                    <FieldError id={logoErrorId}>
                      {logoReject === 'size'
                        ? copy.create.logoTooLarge
                        : logoReject === 'small'
                          ? copy.create.logoTooSmall
                          : logoReject === 'encode'
                            ? copy.create.logoEncodeFailed
                            : copy.create.logoUnsupported}
                    </FieldError>
                  ) : logoUpload.kind === 'failed' ? (
                    <FieldError id={logoErrorId}>
                      {copy.create.logoUploadFailed}{' '}
                      <button
                        type="button"
                        className="login__retry"
                        onClick={retryLogoUpload}
                      >
                        {copy.create.logoUploadRetry}
                      </button>
                    </FieldError>
                  ) : logoInvalid ? (
                    <FieldError id={logoErrorId}>{copy.create.logoRequired}</FieldError>
                  ) : null}
                </Field>
                {logoCrop ? (
                  <LogoCropDialog
                    key={logoCrop.imageUrl}
                    locale={locale}
                    source={logoCrop.source}
                    imageUrl={logoCrop.imageUrl}
                    onConfirm={acceptCroppedLogo}
                    onDiscard={clearLogoCrop}
                    onError={cropFailed}
                  />
                ) : null}
                <Field data-invalid={nameInvalid ? true : undefined}>
                  <div className="create-label-row">
                    <FieldLabel htmlFor="create-name">{copy.create.nameLabel}</FieldLabel>
                    {/* Byte counter = the contract's own unit (1–31 bytes), so the error copy
                        stays short and the number explains the limit while typing */}
                    <span className="create-counter" data-numeric>
                      {nameBytes}/{NAME_SYMBOL_MAX_BYTES}
                    </span>
                  </div>
                  <Input
                    id="create-name"
                    name="create-name"
                    value={name}
                    maxLength={NAME_SYMBOL_MAX_BYTES * 4}
                    autoComplete="off"
                    required
                    aria-invalid={nameInvalid ? true : undefined}
                    aria-describedby={nameInvalid ? nameErrorId : undefined}
                    placeholder={copy.create.namePlaceholder}
                    onChange={(event) => setName(event.target.value)}
                    onBlur={() => setNameTouched(true)}
                    onKeyDown={guardImeEnter}
                  />
                  {nameInvalid ? (
                    <FieldError id={nameErrorId}>{copy.create.nameError}</FieldError>
                  ) : null}
                </Field>
                <Field data-invalid={symbolInvalid ? true : undefined}>
                  <div className="create-label-row">
                    <FieldLabel htmlFor="create-symbol">{copy.create.symbolLabel}</FieldLabel>
                    <span className="create-counter" data-numeric>
                      {symbolBytes}/{NAME_SYMBOL_MAX_BYTES}
                    </span>
                  </div>
                  <Input
                    id="create-symbol"
                    name="create-symbol"
                    value={symbol}
                    maxLength={NAME_SYMBOL_MAX_BYTES * 4}
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    className="num"
                    required
                    aria-invalid={symbolInvalid ? true : undefined}
                    aria-describedby={symbolInvalid ? symbolErrorId : undefined}
                    placeholder={copy.create.symbolPlaceholder}
                    onChange={(event) => setSymbol(event.target.value)}
                    onBlur={() => setSymbolTouched(true)}
                    onKeyDown={guardImeEnter}
                  />
                  {symbolInvalid ? (
                    <FieldError id={symbolErrorId}>
                      {symbolTaken ? copy.create.symbolTaken : copy.create.symbolError}
                    </FieldError>
                  ) : null}
                </Field>

                {/* Row placement: Duration and Fund Type sit side by side in the space right
                    of the logo */}
                <Field data-invalid={durationInvalid ? true : undefined}>
                  <FieldLabel htmlFor="create-duration">
                    {copy.create.durationLabel}
                    <FieldInfo
                      text={
                        config
                          ? `${copy.create.durationInfo} ${fill(copy.create.durationNote, {
                              min: String(config.minDurationDays),
                              max: String(config.maxDurationDays),
                            })}`
                          : copy.discovery.unavailable
                      }
                    />
                  </FieldLabel>
                  <div className="create-suffix">
                    <Input
                      id="create-duration"
                      name="create-duration"
                      className="numeric-input"
                      data-numeric
                      inputMode="numeric"
                      autoComplete="off"
                      required
                      value={duration}
                      aria-invalid={durationInvalid ? true : undefined}
                      aria-describedby={durationInvalid ? durationErrorId : undefined}
                      placeholder={config ? `${config.minDurationDays}–${config.maxDurationDays}` : ''}
                      onChange={(event) => {
                        const digits = event.target.value.replace(/[^\d]/g, '')
                        // Out-of-range input is force-clamped back to [min,max]:
                        // e.g. entering 9 → clamped to 3
                        if (config && digits !== '') {
                          const clamped = String(
                            Math.min(Math.max(Number(digits), config.minDurationDays), config.maxDurationDays),
                          )
                          setDuration(clamped)
                          return
                        }
                        setDuration(digits)
                      }}
                      onKeyDown={guardImeEnter}
                      onBlur={() => setDurationTouched(true)}
                    />
                    <span data-numeric>{copy.create.dayUnit}</span>
                  </div>
                  {config ? (
                    <FieldDescription>
                      {fill(copy.create.durationNote, {
                        min: String(config.minDurationDays),
                        max: String(config.maxDurationDays),
                      })}
                    </FieldDescription>
                  ) : null}
                  {durationInvalid ? (
                    <FieldError id={durationErrorId}>{copy.create.durationError}</FieldError>
                  ) : null}
                </Field>
                <Field>
                  <FieldLabel htmlFor="create-fund-type">
                    {copy.create.fundTypeLabel}
                    <FieldInfo text={copy.create.fundTypeHint} />
                  </FieldLabel>
                  <Select
                    name="create-fund-type"
                    items={assets.map((asset) => ({ value: asset.symbol, label: asset.symbol }))}
                    value={fundType}
                    onValueChange={(value) => {
                      if (value) setFundType(value)
                    }}
                  >
                    <SelectTrigger id="create-fund-type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent alignItemWithTrigger={false} align="start">
                      <SelectGroup>
                        {assets.map((asset) => (
                          <SelectItem key={asset.id} value={asset.symbol}>
                            {asset.symbol}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
              </div>

              <div className="create-row create-row--2">
                <Field>
                  <FieldLabel htmlFor="create-gov-chain">
                    {copy.create.govChainLabel}
                    <FieldInfo text={copy.create.govChainNote} />
                  </FieldLabel>
                  <Select
                    name="create-gov-chain"
                    items={chains.map((chain) => ({
                      value: String(chain.chainId),
                      label: chain.name,
                    }))}
                    value={govChain}
                    onValueChange={(value) => {
                      if (!value) return
                      setGovChain(value)
                      setSelectedChainIds(selectedChainIds.filter((id) => id !== value))
                    }}
                  >
                    <SelectTrigger id="create-gov-chain">
                      {/* The trigger also shows the selected chain's icon:
                          the children function receives the selected value */}
                      <SelectValue>
                        {(value: string | null) => {
                          const chain = chains.find((c) => String(c.chainId) === String(value))
                          return (
                            <>
                              {chain ? <ChainLogoMark chainId={chain.chainId} size={16} /> : null}
                              {chain?.name ?? ''}
                            </>
                          )
                        }}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent alignItemWithTrigger={false} align="start">
                      <SelectGroup>
                        {chains.map((chain) => (
                          <SelectItem key={chain.chainId} value={String(chain.chainId)}>
                            <ChainLogoMark chainId={chain.chainId} size={16} />
                            {chain.name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel>
                    {copy.create.chainsLabel}
                    <FieldInfo text={copy.create.chainsHint} />
                    <span className="create-optional-tag">{copy.create.optionalTag}</span>
                  </FieldLabel>
                  {/* "Select Chains" multi-select dropdown; options = Spoke chains other than
                      the governance chain */}
                  <Select
                    name="create-spoke-chains"
                    multiple
                    items={spokeOptions.map((chain) => ({
                      value: String(chain.chainId),
                      label: chain.name,
                    }))}
                    value={selectedChainIds}
                    onValueChange={(value) => setSelectedChainIds(value)}
                  >
                    <SelectTrigger aria-label={copy.create.chainsLabel}>
                      <SelectValue placeholder={copy.create.chainsSelectPlaceholder} />
                    </SelectTrigger>
                    <SelectContent alignItemWithTrigger={false} align="start">
                      <SelectGroup>
                        {spokeOptions.map((chain) => (
                          <SelectItem key={chain.chainId} value={String(chain.chainId)}>
                            <ChainLogoMark chainId={chain.chainId} size={16} />
                            {chain.name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
              </div>

              <Field data-invalid={descInvalid ? true : undefined}>
                <div className="create-label-row">
                  <FieldLabel htmlFor="create-desc">{copy.create.descLabel}</FieldLabel>
                  <span className="create-counter" data-numeric>
                    {descBytes}/{DESC_MAX_BYTES}
                  </span>
                </div>
                <Textarea
                  id="create-desc"
                  name="create-desc"
                  value={desc}
                  required
                  aria-invalid={descInvalid ? true : undefined}
                  aria-describedby={descInvalid ? descErrorId : undefined}
                  placeholder={copy.create.descPlaceholder}
                  onChange={(event) => setDesc(event.target.value)}
                  onBlur={() => setDescTouched(true)}
                />
                {descInvalid ? (
                  <FieldError id={descErrorId}>
                    {descBytes > DESC_MAX_BYTES
                      ? copy.create.descError
                      : descIssueState === 'blank-lines'
                        ? copy.create.descBlankLinesError
                        : copy.create.descRequired}
                  </FieldError>
                ) : null}
              </Field>

              {/* Disclosure panel: Communities (icons inside the inputs, all optional). The
                  X/Telegram/Discord placeholders ARE the wire prefix; typing snaps it into the
                  value (withCommunityPrefix) so each tile shows one centered string, stored
                  as-is by buildCommunities */}
              <div className="create-disclosure">
                <button
                  type="button"
                  className="create-disclosure__trigger"
                  aria-expanded={linksOpen}
                  aria-describedby={linksNoteId}
                  onClick={() => setLinksOpen((open) => !open)}
                >
                  <span className="create-disclosure__label">
                    {copy.create.linksLegend}
                    <FieldInfo text={copy.create.linksInfo} hoverOnly />
                    <span className="create-optional-tag">{copy.create.optionalTag}</span>
                  </span>
                  <ChevronDown data-open={linksOpen || undefined} aria-hidden="true" />
                </button>
                {/* sr-only placed outside the button: inside it would be merged into the button's
                    accessible name; the description should be announced separately via describedby */}
                <span id={linksNoteId} className="sr-only">
                  {copy.create.linksInfo}
                </span>
                {linksOpen ? (
                  <>
                    <div className="create-links">
                      <label className="create-social">
                        <Globe aria-hidden="true" />
                        <Input
                          name="create-website"
                          type="url"
                          value={website}
                          autoComplete="off"
                          aria-label={copy.create.websitePlaceholder}
                          placeholder={copy.create.websitePlaceholder}
                          aria-invalid={linksJudged && !websiteFieldOk ? true : undefined}
                          aria-describedby={linksInvalid ? linksErrorId : undefined}
                          onChange={(event) => setWebsite(event.target.value)}
                          onBlur={() => setLinksTouched(true)}
                        />
                      </label>
                      {[
                        {
                          icon: <XIcon aria-hidden="true" />,
                          name: 'create-x',
                          prefix: COMMUNITY_PREFIXES.x,
                          label: copy.create.linkX,
                          value: xHandle,
                          onValue: setXHandle,
                          fieldOk: xFieldOk,
                        },
                        {
                          icon: <DiscordIcon aria-hidden="true" />,
                          name: 'create-discord',
                          prefix: COMMUNITY_PREFIXES.discord,
                          label: copy.create.linkDiscord,
                          value: discord,
                          onValue: setDiscord,
                          fieldOk: discordFieldOk,
                        },
                        {
                          icon: <TelegramIcon aria-hidden="true" />,
                          name: 'create-telegram',
                          prefix: COMMUNITY_PREFIXES.telegram,
                          label: copy.create.linkTelegram,
                          value: telegram,
                          onValue: setTelegram,
                          fieldOk: telegramFieldOk,
                        },
                      ].map((tile) => (
                        <CommunityTile
                          key={tile.name}
                          {...tile}
                          linksJudged={linksJudged}
                          linksInvalid={linksInvalid}
                          linksErrorId={linksErrorId}
                          onTouched={() => setLinksTouched(true)}
                        />
                      ))}
                    </div>
                    <p className="create-disclosure__note">{copy.create.linksOptional}</p>
                    {linksInvalid ? (
                      <FieldError id={linksErrorId}>{copy.create.linksError}</FieldError>
                    ) : null}
                  </>
                ) : null}
              </div>
            </FieldGroup>
          </FieldSet>
          {renderLaunchFoot()}
        </form>
      </div>
    </div>
      <TxConfirmDialog
        locale={locale}
        confirm={confirm}
        title={copy.create.reviewTitle}
        confirmLabel={copy.create.submit}
        reviseLabel={copy.create.revise}
        review={confirmReview}
      />
      {launch != null ? (
        <>
          {/* House dialog-sequence discipline: the write's own progress is a button-less
              dialog that never shares a shell with the per-chain status — confirmed hands off
              to the spread dialog (effect at the top), failures stay here until dismissed. */}
          <TxProgressDialog
            locale={locale}
            title={copy.create.launchTxTitle}
            state={tx.display}
            txHash={tx.context.txHash}
            txChainId={tx.context.chainId}
            errorKind={tx.context.errorKind}
            submitted={tx.context.submitted}
            open={txOpen}
            onDismiss={dismissTxDialog}
          />
          <RegistrationSpreadDialog
            locale={locale}
            open={spreadOpen}
            symbol={launch.symbol}
            startedAt={launch.startedAt}
            chainIds={launch.chainIds}
            governanceChainId={launch.governanceChainId}
            chains={walletChains}
            onClose={closeSpread}
          />
        </>
      ) : null}
    </>
  )
}
