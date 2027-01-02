'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getAddress, type Hex } from 'viem';

import { useComplianceGate } from '@/components/compliance/compliance-gate-provider';

import {
  REFERRAL_CREATE_ACTION,
  REFERRAL_DEFAULT_DEADLINE_TTL_SECONDS,
  ReferralSignError,
  randomBytes32Hex,
  readReferralProviderChainId,
  signCreateReferralCode,
} from '@/lib/referral/typed-data';
import { getActiveEip1193Provider } from '@/lib/web3/active-provider';
import { parseReferralShortCode, parseReferrerParam } from '@/lib/web3/referral-storage';

export type ReferralCodeErrorReason =
  | 'user-rejected'
  | 'wrong-network'
  | 'rate-limited'
  | 'unavailable';

export type ReferralCodeState =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | { status: 'uncreated' }
  | { status: 'signing' }
  | { status: 'submitting' }
  | { status: 'ready'; code: string }
  | { status: 'error'; code: ReferralCodeErrorReason; retryable: true };

interface CachedAccountCode {
  configured: boolean;
  code: string | null;
  appDomain: string | null;
  allowedChainIds: number[];
}

const accountCodeCache = new Map<string, CachedAccountCode>();
const inFlightLookups = new Map<string, Promise<CachedAccountCode | null>>();
const listeners = new Set<() => void>();
const creatingKeys = new Set<string>();

function notifyListeners(): void {
  for (const listener of listeners) listener();
}

export function resetReferralCodeClientCache(): void {
  accountCodeCache.clear();
  inFlightLookups.clear();
}

async function fetchAccountCode(normalizedAddress: Hex): Promise<CachedAccountCode | null> {
  const key = normalizedAddress.toLowerCase();
  const existing = inFlightLookups.get(key);
  if (existing) return existing;

  const request = (async (): Promise<CachedAccountCode | null> => {
    try {
      const response = await fetch(
        `/api/referral/code?address=${encodeURIComponent(normalizedAddress)}`,
        { cache: 'no-store' },
      );
      if (!response.ok) return null;
      const payload = (await response.json()) as {
        configured?: unknown;
        code?: unknown;
        appDomain?: unknown;
        allowedChainIds?: unknown;
      };
      const configured = payload.configured === true;
      const code =
        typeof payload.code === 'string' ? parseReferralShortCode(payload.code) : null;
      const appDomain =
        typeof payload.appDomain === 'string' && payload.appDomain.trim().length > 0
          ? payload.appDomain.trim()
          : null;
      const allowedChainIds = Array.isArray(payload.allowedChainIds)
        ? payload.allowedChainIds.filter(
            (id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0,
          )
        : [];
      const entry: CachedAccountCode = { configured, code, appDomain, allowedChainIds };
      accountCodeCache.set(key, entry);
      notifyListeners();
      return entry;
    } catch {
      return null;
    } finally {
      inFlightLookups.delete(key);
    }
  })();

  inFlightLookups.set(key, request);
  return request;
}

function stateFromCache(entry: CachedAccountCode | undefined): ReferralCodeState {
  if (!entry) return { status: 'loading' };
  if (entry.code) return { status: 'ready', code: entry.code };
  if (!entry.configured || !entry.appDomain) return { status: 'unavailable' };
  return { status: 'uncreated' };
}

export interface UseReferralCodeResult {
  state: ReferralCodeState;
  code: string | null;
  createShortCode: () => Promise<void>;
}

/**
 * Shared client state machine for an account's permanent 8-character referral short code.
 * Uses a module-level cache so `/referral` and `VerseShare` stay in sync without requiring
 * `QueryClientProvider` outside the lazy wallet island.
 */
export function useReferralCode(
  address: string | null | undefined,
  options?: { ensureAllowedChain?: (chainId: number) => Promise<boolean> },
): UseReferralCodeResult {
  const compliance = useComplianceGate();
  const normalized = parseReferrerParam(address);
  const cacheKey = normalized ? normalized.toLowerCase() : null;
  const activeKeyRef = useRef(cacheKey);
  activeKeyRef.current = cacheKey;
  const unmountedRef = useRef(false);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
    };
  }, []);

  const [state, setState] = useState<ReferralCodeState>(() =>
    cacheKey ? stateFromCache(accountCodeCache.get(cacheKey)) : { status: 'unavailable' },
  );

  useEffect(() => {
    if (!normalized || !cacheKey) {
      setState({ status: 'unavailable' });
      return;
    }
    const syncFromCache = () => {
      const cached = accountCodeCache.get(cacheKey);
      setState((prev) => {
        if (prev.status === 'signing' || prev.status === 'submitting') return prev;
        if (cached?.code) return { status: 'ready', code: cached.code };
        if (prev.status === 'error') return prev;
        return stateFromCache(cached);
      });
    };
    listeners.add(syncFromCache);
    const cached = accountCodeCache.get(cacheKey);
    if (cached) {
      setState(stateFromCache(cached));
    } else {
      setState({ status: 'loading' });
      void fetchAccountCode(normalized).then((loaded) => {
        if (loaded === null) {
          // Lookup failed (network, 429, 503): surface a retryable error instead of hiding the
          // invite card as if the service were unconfigured.
          setState((prev) =>
            prev.status === 'loading'
              ? { status: 'error', code: 'unavailable', retryable: true }
              : prev,
          );
        }
      });
    }
    return () => {
      listeners.delete(syncFromCache);
    };
  }, [normalized, cacheKey]);

  const createShortCode = useCallback(async () => {
    const account = normalized
    const key = cacheKey
    if (!account || !key || creatingKeys.has(key)) return
    creatingKeys.add(key)
    try {
      let cached = accountCodeCache.get(key)
      if (!cached) {
        cached = (await fetchAccountCode(account)) ?? undefined
      }
      if (!cached || !cached.configured || !cached.appDomain) {
        setState({ status: 'error', code: 'unavailable', retryable: true })
        return
      }
      if (cached.code) {
        setState({ status: 'ready', code: cached.code });
        return;
      }

      if (!getActiveEip1193Provider()) {
        setState({ status: 'error', code: 'unavailable', retryable: true });
        return;
      }

      if (!(await compliance.ensureAccepted())) return;
      if (unmountedRef.current || activeKeyRef.current !== key) return;

      // Re-read after the compliance modal settles so a provider swap or disconnect cannot leave a stale handle.
      const provider = getActiveEip1193Provider();
      if (!provider) {
        setState({ status: 'error', code: 'unavailable', retryable: true });
        return;
      }

      setState({ status: 'signing' });
      let chainId: number;
      try {
        chainId = await readReferralProviderChainId(provider);
        if (cached.allowedChainIds.length > 0 && !cached.allowedChainIds.includes(chainId)) {
          const target = cached.allowedChainIds[0]!;
          const switched = options?.ensureAllowedChain
            ? await options.ensureAllowedChain(target)
            : false;
          if (!switched) {
            setState({ status: 'error', code: 'wrong-network', retryable: true });
            return;
          }
          chainId = await readReferralProviderChainId(provider);
          if (!cached.allowedChainIds.includes(chainId)) {
            setState({ status: 'error', code: 'wrong-network', retryable: true });
            return;
          }
        }
      } catch {
        setState({ status: 'error', code: 'wrong-network', retryable: true });
        return;
      }

      const nonce = randomBytes32Hex();
      const deadline = Math.floor(Date.now() / 1000) + REFERRAL_DEFAULT_DEADLINE_TTL_SECONDS;
      let signature: Hex;
      try {
        signature = await signCreateReferralCode(provider, {
          appDomain: cached.appDomain,
          account: getAddress(account),
          chainId,
          nonce,
          deadline,
        });
      } catch (error) {
        if (error instanceof ReferralSignError && error.code === 'user-rejected') {
          setState({ status: 'error', code: 'user-rejected', retryable: true });
        } else if (error instanceof ReferralSignError && error.code === 'wrong-network') {
          setState({ status: 'error', code: 'wrong-network', retryable: true });
        } else {
          setState({ status: 'error', code: 'unavailable', retryable: true });
        }
        return;
      }

      setState({ status: 'submitting' });
      try {
        const response = await fetch('/api/referral/code', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            account: getAddress(account),
            appDomain: cached.appDomain,
            chainId,
            action: REFERRAL_CREATE_ACTION,
            nonce,
            deadline,
            signature,
          }),
        });
        if (response.status === 429) {
          setState({ status: 'error', code: 'rate-limited', retryable: true });
          return;
        }
        if (!response.ok) {
          setState({ status: 'error', code: 'unavailable', retryable: true });
          return;
        }
        const payload = (await response.json()) as { code?: unknown };
        const code =
          typeof payload.code === 'string' ? parseReferralShortCode(payload.code) : null;
        if (!code) {
          setState({ status: 'error', code: 'unavailable', retryable: true });
          return;
        }
        accountCodeCache.set(key, { ...cached, code });
        setState({ status: 'ready', code });
        notifyListeners();
      } catch {
        setState({ status: 'error', code: 'unavailable', retryable: true });
      }
    } finally {
      creatingKeys.delete(key)
    }
  }, [normalized, cacheKey, compliance, options]);

  return {
    state,
    code: state.status === 'ready' ? state.code : null,
    createShortCode,
  };
}
