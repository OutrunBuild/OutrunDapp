import { derivedAmountToInputString } from '../global/amount-input'

/** Ratio-linked side amount: multiply for the base/input side, divide for the quote side. */
export function linkedAmountInput(
  side: 'multiply' | 'divide',
  value: number,
  ratio: number,
  decimals: number,
): string {
  return derivedAmountToInputString(side === 'multiply' ? value * ratio : value / ratio, decimals)
}
