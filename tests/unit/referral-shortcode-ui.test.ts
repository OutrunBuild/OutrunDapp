// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hex } from 'viem';

const providerMock = vi.hoisted(() => ({
  getActive: vi.fn(),
}));

vi.mock('@/lib/web3/active-provider', () => ({
  isWeb3Configured: () => false,
  getActiveEip1193Provider: providerMock.getActive,
  useActiveEip1193Provider: () => providerMock.getActive(),
}));

import { ReferralLinkPanel } from '@/components/referral/referral-link-panel';
import {
  resetReferralCodeClientCache,
  useReferralCode,
} from '@/components/referral/use-referral-code';
import { getStoredReferrer } from '@/lib/web3/referral-storage';

const ACCOUNT = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as Hex;
const SIGNATURE = `0x${'ab'.repeat(65)}`;

function HookHarness({ address }: { address: Hex }) {
  const { state, code, createShortCode } = useReferralCode(address);
  return createElement(
    'div',
    null,
    createElement('span', { 'data-testid': 'status' }, state.status),
    createElement('span', { 'data-testid': 'code' }, code ?? ''),
    createElement(ReferralLinkPanel, {
      locale: 'en',
      url: code ? `https://outrun.build/ref/${code}` : undefined,
      create: {
        state,
        onCreate: () => void createShortCode(),
      },
    }),
  );
}

describe('req.referral.short-code', () => {
  beforeEach(() => {
    resetReferralCodeClientCache();
    providerMock.getActive.mockReset();
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    resetReferralCodeClientCache();
  });

  it('shows only the yellow Create Short Link action (no link, no address) until signed, then switches to /ref/<CODE>', async () => {
    const requestMock = vi.fn(async ({ method }: { method: string }) => {
      if (method === 'eth_chainId') return '0xaa36a7';
      if (method === 'eth_signTypedData_v4') return SIGNATURE;
      throw new Error(`unexpected ${method}`);
    });
    providerMock.getActive.mockReturnValue({ request: requestMock });

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            configured: true,
            code: null,
            address: ACCOUNT,
            createdAt: null,
            appDomain: 'outrun.build',
            allowedChainIds: [11155111, 84532, 421614],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 'K9X2M7P4',
            address: ACCOUNT,
            createdAt: '2027-01-01T00:00:00.000000Z',
            created: true,
          }),
          { status: 201 },
        ),
      );

    render(createElement(HookHarness, { address: ACCOUNT }));

    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('uncreated');
    });
    expect(screen.queryByRole('button', { name: 'Copy Link' })).toBeNull();
    expect(document.body.textContent).not.toContain('0x');

    fireEvent.click(screen.getByRole('button', { name: 'Create Short Link' }));

    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('ready');
    });
    expect(screen.getByTestId('code').textContent).toBe('K9X2M7P4');
    expect(screen.getByText('/ref/K9X2M7P4')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create Short Link' })).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(requestMock).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'eth_signTypedData_v4' }),
    );
  });

  it('surfaces localized error and retry button on wallet signature rejection', async () => {
    providerMock.getActive.mockReturnValue({
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === 'eth_chainId') return '0xaa36a7';
        if (method === 'eth_signTypedData_v4') throw { code: 4001, message: 'User rejected' };
        throw new Error(`unexpected ${method}`);
      }),
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          configured: true,
          code: null,
          address: ACCOUNT,
          createdAt: null,
          appDomain: 'outrun.build',
          allowedChainIds: [11155111],
        }),
        { status: 200 },
      ),
    );

    render(createElement(HookHarness, { address: ACCOUNT }));
    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('uncreated');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Create Short Link' }));
    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('error');
    });
    expect(screen.getByText('Signature cancelled. Try again when ready.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry Short Link' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copy Link' })).toBeNull();
  });

  it('renders bilingual zh copy for uncreated and error states cleanly', () => {
    render(
      createElement(ReferralLinkPanel, {
        locale: 'zh',
        create: {
          state: { status: 'error', code: 'rate-limited', retryable: true },
          onCreate: () => {},
        },
      }),
    );
    expect(screen.getByRole('button', { name: '重试生成短链接' })).toBeTruthy();
    expect(screen.getByText('请求过于频繁，请稍后再试。')).toBeTruthy();
    expect(getStoredReferrer()).toBeNull();
  });

  it('renders nothing while loading or when the referral API is unconfigured', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          configured: false,
          code: null,
          address: ACCOUNT,
          createdAt: null,
          appDomain: null,
          allowedChainIds: [],
        }),
        { status: 200 },
      ),
    );

    render(createElement(HookHarness, { address: ACCOUNT }));
    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('unavailable');
    });
    expect(screen.queryByRole('button', { name: 'Create Short Link' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy Link' })).toBeNull();
    expect(document.querySelector('.ref-link')).toBeNull();
  });

  it('surfaces a retryable error when the initial lookup fails instead of hiding the card', async () => {
    providerMock.getActive.mockReturnValue({
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === 'eth_chainId') return '0xaa36a7';
        if (method === 'eth_signTypedData_v4') return SIGNATURE;
        throw new Error(`unexpected ${method}`);
      }),
    });

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{}', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            configured: true,
            code: null,
            address: ACCOUNT,
            createdAt: null,
            appDomain: 'outrun.build',
            allowedChainIds: [11155111],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 'QNW1RREX',
            address: ACCOUNT,
            createdAt: '2027-01-01T00:00:00.000000Z',
            created: true,
          }),
          { status: 201 },
        ),
      );

    render(createElement(HookHarness, { address: ACCOUNT }));
    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('error');
    });
    expect(screen.getByText('Short link service is temporarily unavailable.')).toBeTruthy();
    const retry = screen.getByRole('button', { name: 'Retry Short Link' });
    expect(document.querySelector('.ref-link')).not.toBeNull();

    fireEvent.click(retry);
    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('ready');
    });
    expect(screen.getByText('/ref/QNW1RREX')).toBeTruthy();
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('keeps the create button lit and single-flight while the signature is pending', async () => {
    let releaseSign!: (value: string) => void;
    const signGate = new Promise<string>((resolve) => {
      releaseSign = resolve;
    });
    const requestMock = vi.fn(async ({ method }: { method: string }) => {
      if (method === 'eth_chainId') return '0xaa36a7';
      if (method === 'eth_signTypedData_v4') return signGate;
      throw new Error(`unexpected ${method}`);
    });
    providerMock.getActive.mockReturnValue({ request: requestMock });

    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            configured: true,
            code: null,
            address: ACCOUNT,
            createdAt: null,
            appDomain: 'outrun.build',
            allowedChainIds: [11155111],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 'QNW1RREX', address: ACCOUNT, created: true }), {
          status: 201,
        }),
      );

    render(createElement(HookHarness, { address: ACCOUNT }));
    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('uncreated');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Create Short Link' }));
    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('signing');
    });
    const busy = screen.getByRole('button', { name: /Waiting for signature/i });
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect(busy.getAttribute('aria-disabled')).toBe('true');
    expect((busy as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(busy);
    releaseSign(SIGNATURE);
    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('ready');
    });
    expect(
      requestMock.mock.calls.filter(([arg]) => arg.method === 'eth_signTypedData_v4'),
    ).toHaveLength(1);
  });
});
