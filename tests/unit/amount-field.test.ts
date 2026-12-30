// @vitest-environment jsdom
// AmountField is the single amount-input primitive: the verse mint/redeem dialogs opt into
// the always-rendered (disabled at zero/unknown) Max button, `data-numeric` balance span and
// an optional footer; every existing consumer keeps the original defaults.
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AmountField } from '../../components/global/action-dialogs';

afterEach(cleanup);

const baseProps = (overrides: Record<string, unknown> = {}) => ({
  locale: 'en' as const,
  label: 'POL',
  balance: 12.5,
  exactBalance: { base: 125n * 10n ** 17n, decimals: 18 },
  balanceLabel: 'Balance',
  maxLabel: 'Max',
  value: '',
  onValue: vi.fn(),
  tokenSymbol: 'POL-SMPL',
  ariaLabel: 'Redeem POL POL-SMPL',
  ...overrides,
});

describe('AmountField', () => {
  it('keeps the default consumer shape: hidden Max, plain balance, no data-numeric wrapper', () => {
    render(
      createElement(
        AmountField,
        baseProps({ balance: 0, exactBalance: { base: 0n, decimals: 18 } }),
      ),
    );
    expect(screen.queryByRole('button', { name: 'Max' })).toBeNull();
    const balance = document.querySelector('.swap-panel__balance')!;
    expect(balance.textContent).toBe('Balance: 0');
    expect(balance.querySelector('[data-numeric]')).toBeNull();
    expect(document.querySelector('.swap-panel__field-usd')).toBeNull();
  });

  it('showDisabledMax keeps Max rendered and natively disabled at zero and unknown balance', () => {
    const onValue = vi.fn();
    const { rerender } = render(
      createElement(
        AmountField,
        baseProps({
          balance: 0,
          exactBalance: { base: 0n, decimals: 18 },
          showDisabledMax: true,
          numericBalance: true,
          onValue,
        }),
      ),
    );
    const button = screen.getByRole('button', { name: 'Max' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(onValue).not.toHaveBeenCalled();
    expect(document.querySelector('.swap-panel__balance [data-numeric]')!.textContent).toBe('0');

    rerender(
      createElement(
        AmountField,
        baseProps({
          balance: null,
          exactBalance: null,
          showDisabledMax: true,
          numericBalance: true,
          onValue,
        }),
      ),
    );
    expect((screen.getByRole('button', { name: 'Max' }) as HTMLButtonElement).disabled).toBe(true);
    // Unknown balance stays an unwrapped '--' slot.
    expect(document.querySelector('.swap-panel__balance')!.textContent).toBe('Balance: --Max');
    expect(document.querySelector('.swap-panel__balance [data-numeric]')).toBeNull();
  });

  it('numericBalance wraps the balance text in a data-numeric span and Max fills the exact read', () => {
    const onValue = vi.fn();
    render(
      createElement(
        AmountField,
        baseProps({
          exactBalance: { base: 125n * 10n ** 17n, decimals: 18 },
          showDisabledMax: true,
          numericBalance: true,
          onValue,
        }),
      ),
    );
    expect(document.querySelector('.swap-panel__balance [data-numeric]')!.textContent).toBe('12.5');
    const max = screen.getByRole('button', { name: 'Max' }) as HTMLButtonElement;
    expect(max.disabled).toBe(false);
    fireEvent.click(max);
    expect(onValue).toHaveBeenCalledWith('12.5');
  });

  it('renders footer after the field row inside the field', () => {
    render(
      createElement(
        AmountField,
        baseProps({
          footer: createElement('span', { className: 'swap-panel__field-usd' }, '≈ $12.50'),
        }),
      ),
    );
    const field = document.querySelector('.swap-panel__field')!;
    expect(field.lastElementChild!.className).toBe('swap-panel__field-usd');
    expect(field.lastElementChild!.textContent).toBe('≈ $12.50');
  });

  it('sanitizes typed input and flags an over-balance value', () => {
    const onValue = vi.fn();
    render(
      createElement(
        AmountField,
        baseProps({
          value: '20',
          exactBalance: { base: 125n * 10n ** 17n, decimals: 18 },
          onValue,
          showDisabledMax: true,
          numericBalance: true,
        }),
      ),
    );
    const input = screen.getByLabelText('Redeem POL POL-SMPL') as HTMLInputElement;
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('maxlength')).toBe('40');
    expect(input.getAttribute('data-numeric')).toBe('true');
    fireEvent.change(input, { target: { value: '1.2.3x' } });
    expect(onValue).toHaveBeenCalledWith('1.23');
  });
});
