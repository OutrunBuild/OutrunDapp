'use client'

/**
 * Shared primitives for transaction dialogs:
 * ActionDialogShell (.pol-mint card shell) / AmountField (.swap-panel__field
 * family amount field) / DetailRows (detail row group) / DialogCta (disconnected =
 * clickable Connect; disabled by default with a gating predicate; onAction arms the
 * real pipeline — without it the button stays inert). The CSS layer fully reuses the verse page's
 * existing classes; the sole React implementation lives in this file;
 * consumers = portfolio dialog family + verse trade dialog family
 * (mint/add liquidity/remove liquidity/flash-swap/redeem LP/redeem PT-YT/split-merge/
 * token select/DAO fund), plus the faucet swap dialog, the portfolio protection-exit
 * dialog and the verse share dialog.
 */
import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import { formatUnits } from 'viem'
import { toBaseUnits } from '@/lib/web3/base-units'
import type { Locale } from '@/lib/data/site-data'

import { getCopy } from './copy'
import { fmtTokenAmountExact } from './amount-format'
import { formatAmount } from './signal-ui'
import {
  AMOUNT_MAX_CHARS,
  amountToInputString,
  evaluateAmountBalance,
  sanitizeAmount,
  trimFractionZeros,
} from './amount-input'
import { Button } from '@/components/ui/button'
import { DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'

/** Dialog shell: title + toolbar slot (optional, left of the ✕ — e.g. settings gear) +
 * content (reuses the .pol-mint card signature); compactTop pulls the title one spacing
 * step closer to the top edge (receipt dialogs). Menu-like popups drop the glow signature
 * or carry their own DialogContent skin via glow/contentClass. */
export function ActionDialogShell({
  title,
  titleClassName,
  closeLabel,
  toolbar,
  compactTop,
  glow = true,
  contentClass = 'pol-mint-pop',
  dataStage,
  children,
}: {
  title: React.ReactNode
  /** Extra class on the title (rich-title heads, e.g. the verse share card) */
  titleClassName?: string
  closeLabel: string
  toolbar?: ReactNode
  /** Receipt density: smaller title-to-edge gap (TxSuccessDialog only) */
  compactTop?: boolean
  /** ax-glow-card signature on the .pol-mint card; menu-like popups (token select /
   * DAO fund / verse share) turn it off */
  glow?: boolean
  /** DialogContent skin class; .pol-mint-pop is the standard action-dialog skin */
  contentClass?: string
  /** data-stage hook on DialogContent (stage-skinned dialogs, e.g. verse share) */
  dataStage?: string
  children: React.ReactNode
}) {
  const cardClass = ['pol-mint', glow && 'ax-glow-card', compactTop && 'pol-mint--compact-top']
    .filter(Boolean)
    .join(' ')
  return (
    <DialogContent className={contentClass} data-stage={dataStage}>
      <div className={cardClass}>
        <header className="pol-mint__head">
          <DialogTitle
            className={titleClassName ? `pol-mint__title ${titleClassName}` : 'pol-mint__title'}
          >
            {title}
          </DialogTitle>
          <div className="pol-mint__controls">
            {toolbar}
            <DialogClose render={<button type="button" className="pol-mint__close" aria-label={closeLabel} />}>
              <X aria-hidden="true" size={17} />
            </DialogClose>
          </div>
        </header>
        {children}
      </div>
    </DialogContent>
  )
}

/** Amount field (.swap-panel__field family): label + balance/Max + input + token
 * symbol on the right */
export function AmountField({
  locale,
  label,
  balance,
  exactBalance,
  maxValue,
  balanceLabel,
  maxLabel,
  value,
  onValue,
  tokenSymbol,
  ariaLabel,
  showDisabledMax = false,
  numericBalance = false,
  footer,
}: {
  locale: Locale
  label: string
  balance: number | null
  /** Exact wallet read (raw base units + decimals); wins over `balance` for the gate, the
   * Max fill and the balance display when present — float64 balances can round a real
   * balance upward and would let the gate reject the very Max fill it prefilled */
  exactBalance?: { base: bigint; decimals: number } | null
  /** Ceiling for the Max fill (a repay can't exceed the outstanding debt); the balance row
   * keeps showing the true wallet balance. Clamps both fill paths, floored so a prefill can
   * never sit above the ceiling */
  maxValue?: number
  balanceLabel: string
  maxLabel: string
  value: string
  onValue: (next: string) => void
  tokenSymbol: string
  ariaLabel: string
  /** Keep the Max button rendered when it has nothing to fill, natively disabled instead of
   * hidden (verse dialogs' contract: disabled Max at zero/unknown balance). */
  showDisabledMax?: boolean
  /** Wrap a known balance text in `<span data-numeric>` (the numeric typography marker);
   * the '--' unknown slot stays plain text. */
  numericBalance?: boolean
  /** Optional line rendered after the input row inside the field (e.g. USD conversion). */
  footer?: ReactNode
}) {
  // Insufficient balance: balance is known and input > balance. The predicate lives in
  // amount-input so the CTA gate/label and this aria flag cannot drift; the readable
  // reason rides the CTA's text, not a field error row.
  const { overBalance } = evaluateAmountBalance(value, balance, exactBalance)
  const balanceText =
    exactBalance != null
      ? fmtTokenAmountExact(exactBalance.base, exactBalance.decimals, locale)
      : balance == null
        ? '--'
        : formatAmount(balance, locale)
  const maxEnabled =
    exactBalance != null ? exactBalance.base > 0n : balance != null && balance > 0
  return (
    <div className="swap-panel__field">
      <div className="swap-panel__field-head">
        <span>{label}</span>
        <span className="swap-panel__balance">
          {/* Token symbol is already shown on the right of the input; the balance row does
              not repeat it */}
          {numericBalance && balanceText !== '--' ? (
            <>
              {`${balanceLabel}: `}
              <span data-numeric>{balanceText}</span>
            </>
          ) : (
            `${balanceLabel}: ${balanceText}`
          )}
          {showDisabledMax || maxEnabled ? (
            <button
              type="button"
              className="swap-panel__max"
              disabled={showDisabledMax ? !maxEnabled : undefined}
              onClick={() => {
                if (exactBalance != null) {
                  // Cap at base units: toBaseUnits floors, so the clamp can't round the
                  // prefill back above the ceiling
                  const capBase =
                    maxValue != null ? toBaseUnits(String(maxValue), exactBalance.decimals) : null
                  const fillBase =
                    capBase != null && capBase < exactBalance.base ? capBase : exactBalance.base
                  onValue(trimFractionZeros(formatUnits(fillBase, exactBalance.decimals)))
                  return
                }
                onValue(
                  amountToInputString(Math.min(balance ?? 0, maxValue ?? Number.POSITIVE_INFINITY)),
                )
              }}
            >
              {maxLabel}
            </button>
          ) : null}
        </span>
      </div>
      <div className="swap-panel__field-row">
        <Input
          className="numeric-input"
          data-numeric
          inputMode="decimal"
          placeholder="0.00"
          value={value}
          maxLength={AMOUNT_MAX_CHARS}
          aria-label={ariaLabel}
          aria-invalid={overBalance || undefined}
          onChange={(event) => onValue(sanitizeAmount(event.target.value))}
        />
        <div className="swap-panel__token">
          <strong>{tokenSymbol}</strong>
        </div>
      </div>
      {footer}
    </div>
  )
}

/** Detail row group (.swap-panel__details) */
export function DetailRows({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  return (
    <dl className="swap-panel__details">
      {rows.map(([term, data]) => (
        <div key={term}>
          <dt>{term}</dt>
          <dd>{data}</dd>
        </div>
      ))}
    </dl>
  )
}

/** The content of an action button while its write is being prepared: the site's pending
 *  spinner leading one shared status line, with the action's own name kept for assistive
 *  tech — a button that only says "preparing" does not tell which action is busy.
 *  `DialogCta` draws it for `busy`; a host that rolls its own action button spreads
 *  `ctaBusyProps` over the button and renders this inside. */
export function CtaBusyLabel({
  locale,
  action,
  status,
}: {
  locale: Locale
  action: string
  /** Status copy override; defaults to the shared preparing line. */
  status?: string
}) {
  return (
    <>
      <span className="swap-panel__pending-spinner swap-panel__cta-busy" aria-hidden="true" />
      <span className="sr-only">{action}</span>
      <span role="status" aria-live="polite">
        {status ?? getCopy(locale).common.preparing}
      </span>
    </>
  )
}

/** Button attributes for the preparing stretch. Busy is not the native disabled attribute:
 *  that greys the button into "this form cannot be used" — it stays lit and merely inert, so
 *  the caller drops `disabled` while busy and returns early from its click handler. */
export function ctaBusyProps(busy: boolean): {
  'aria-busy': 'true' | undefined
  'aria-disabled': 'true' | undefined
} {
  return busy
    ? { 'aria-busy': 'true', 'aria-disabled': 'true' }
    : { 'aria-busy': undefined, 'aria-disabled': undefined }
}

/** Primary CTA: disconnected = Connect (clickable); connected = action button (disabled
 * by default — no faked execution; pass a conditional predicate to disabled for gating,
 * e.g. PSM Mint's balance/allowance predicate). Pass onAction to arm the real pipeline (review → Type-4);
 * without it the button stays inert, exactly the prototype convention.
 *
 * `busy` is the stretch between the click and the review card: the chain reads that stage the
 * write (alignment, allowance, gas) take seconds on a slow link. The button says it is working
 * in place instead of only going grey, which reads as a frozen form. Hosts that draw their own
 * action button use the same two pieces: `ctaBusyProps` and `CtaBusyLabel`. */
export function DialogCta({
  locale,
  connected,
  onConnect,
  onAction,
  label,
  disabled = true,
  connectLabel,
  busy = false,
}: {
  locale: Locale
  connected: boolean
  onConnect: () => void
  /** Real-pipeline entry (optional): clicked instead of staying disabled when connected */
  onAction?: () => void
  label: string
  /** Disabled predicate for the connected action button (default = always disabled,
   * prototype convention) */
  disabled?: boolean
  /** Copy override for the disconnected button (default = common.connect; verse trading
   * contexts use verseDesk.swapCta) */
  connectLabel?: string
  /** The write is being prepared: the button takes no click but keeps its lit skin and
   * announces that it is working. */
  busy?: boolean
}) {
  if (!connected) {
    return (
      <Button className="swap-panel__cta" onClick={onConnect}>
        {connectLabel ?? getCopy(locale).common.connect}
      </Button>
    )
  }
  return (
    <Button
      className="swap-panel__cta"
      disabled={busy ? false : onAction ? disabled : true}
      {...ctaBusyProps(busy)}
      onClick={busy ? undefined : onAction}
    >
      {busy ? <CtaBusyLabel locale={locale} action={label} /> : label}
    </Button>
  )
}
