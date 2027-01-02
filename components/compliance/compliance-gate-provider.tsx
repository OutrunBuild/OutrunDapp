'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import {
  canConfirmComplianceAck,
  createInitialComplianceAckState,
  reduceComplianceAck,
  type ComplianceAckEvent,
  type ComplianceAckState,
} from '@/lib/compliance/ack-machine';
import {
  isCurrentLegalAck,
  LEGAL_ACK_STORAGE_KEY,
  readStoredLegalAck,
  writeStoredLegalAck,
} from '@/lib/compliance/legal-ack';
import { LEGAL_TERMS_VERSION } from '@/lib/compliance/legal-config';
import type { Locale } from '@/lib/data/types';

import { ComplianceAckDialog } from './compliance-ack-dialog';

export interface ComplianceGateContextValue {
  ensureAccepted: () => Promise<boolean>;
  status: ComplianceAckState['status'];
}

const DEFAULT_COMPLIANCE_GATE: ComplianceGateContextValue = {
  ensureAccepted: () => Promise.resolve(true),
  status: 'accepted',
};

const ComplianceGateContext = createContext<ComplianceGateContextValue>(DEFAULT_COMPLIANCE_GATE);

const INITIAL_COMPLIANCE_ACK_STATE: ComplianceAckState = createInitialComplianceAckState(
  null,
  LEGAL_TERMS_VERSION,
);

interface PendingGate {
  promise: Promise<boolean>;
  resolve: (accepted: boolean) => void;
}

export function ComplianceGateProvider({
  locale,
  children,
}: {
  locale: Locale;
  children: ReactNode;
}) {
  // Server render carries no storage; hydrate deterministically and sync localStorage on mount.
  const [state, dispatch] = useReducer(reduceComplianceAck, INITIAL_COMPLIANCE_ACK_STATE);
  const [priorVersion, setPriorVersion] = useState<string | null>(null);
  const stateRef = useRef<ComplianceAckState>(state);
  const pendingRef = useRef<PendingGate | null>(null);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const applyEvent = useCallback((event: ComplianceAckEvent): ComplianceAckState => {
    const next = reduceComplianceAck(stateRef.current, event);
    stateRef.current = next;
    dispatch(event);
    return next;
  }, []);

  const settlePending = useCallback((accepted: boolean) => {
    const pending = pendingRef.current;
    if (!pending) return;
    pendingRef.current = null;
    pending.resolve(accepted);
  }, []);

  useEffect(() => {
    const stored = readStoredLegalAck();
    if (!stored || !isCurrentLegalAck(stored, LEGAL_TERMS_VERSION)) return;
    applyEvent({
      type: 'SYNC_ACCEPTED',
      version: stored.version,
      acceptedAt: stored.acceptedAt,
      persisted: true,
    });
    setPriorVersion(null);
    settlePending(true);
  }, [applyEvent, settlePending]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== LEGAL_ACK_STORAGE_KEY) return;
      const record = readStoredLegalAck();
      if (!record || !isCurrentLegalAck(record, LEGAL_TERMS_VERSION)) return;
      applyEvent({
        type: 'SYNC_ACCEPTED',
        version: record.version,
        acceptedAt: record.acceptedAt,
        persisted: true,
      });
      setPriorVersion(null);
      settlePending(true);
    };
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('storage', onStorage);
    };
  }, [applyEvent, settlePending]);

  useEffect(() => {
    return () => {
      settlePending(false);
    };
  }, [settlePending]);

  const ensureAccepted = useCallback((): Promise<boolean> => {
    const current = stateRef.current;
    if (current.status === 'accepted' && current.version === LEGAL_TERMS_VERSION) {
      return Promise.resolve(true);
    }

    const stored = readStoredLegalAck();
    if (stored && isCurrentLegalAck(stored, LEGAL_TERMS_VERSION)) {
      applyEvent({
        type: 'SYNC_ACCEPTED',
        version: stored.version,
        acceptedAt: stored.acceptedAt,
        persisted: true,
      });
      setPriorVersion(null);
      settlePending(true);
      return Promise.resolve(true);
    }

    if (pendingRef.current) {
      return pendingRef.current.promise;
    }

    setPriorVersion(stored ? stored.version : null);

    let resolvePending!: (accepted: boolean) => void;
    const promise = new Promise<boolean>((resolve) => {
      resolvePending = resolve;
    });
    pendingRef.current = { promise, resolve: resolvePending };

    applyEvent({ type: 'REQUEST_GATE', requiredVersion: LEGAL_TERMS_VERSION });
    return promise;
  }, [applyEvent, settlePending]);

  const handleToggleTerms = useCallback(
    (checked: boolean) => {
      applyEvent({ type: 'TOGGLE_TERMS', checked });
    },
    [applyEvent],
  );

  const handleToggleRisk = useCallback(
    (checked: boolean) => {
      applyEvent({ type: 'TOGGLE_RISK', checked });
    },
    [applyEvent],
  );

  const handleConfirm = useCallback(() => {
    if (!canConfirmComplianceAck(stateRef.current)) return;
    const acceptedAt = new Date().toISOString();
    const persisted = writeStoredLegalAck({
      version: LEGAL_TERMS_VERSION,
      acceptedAt,
    });
    const next = applyEvent({
      type: 'CONFIRM',
      requiredVersion: LEGAL_TERMS_VERSION,
      acceptedAt,
      persisted,
    });
    if (next.status === 'accepted') {
      setPriorVersion(null);
      settlePending(true);
    }
  }, [applyEvent, settlePending]);

  const handleDismiss = useCallback(() => {
    if (stateRef.current.status !== 'prompting') return;
    applyEvent({ type: 'DISMISS' });
    setPriorVersion(null);
    settlePending(false);
  }, [applyEvent, settlePending]);

  const contextValue = useMemo<ComplianceGateContextValue>(
    () => ({
      ensureAccepted,
      status: state.status,
    }),
    [ensureAccepted, state.status],
  );

  const isPrompting = state.status === 'prompting';
  const updatedFromVersion = isPrompting ? priorVersion : null;

  return (
    <ComplianceGateContext.Provider value={contextValue}>
      {children}
      <ComplianceAckDialog
        locale={locale}
        open={isPrompting}
        updatedFromVersion={updatedFromVersion}
        termsChecked={isPrompting ? state.termsChecked : false}
        riskChecked={isPrompting ? state.riskChecked : false}
        onToggleTerms={handleToggleTerms}
        onToggleRisk={handleToggleRisk}
        onConfirm={handleConfirm}
        onDismiss={handleDismiss}
      />
    </ComplianceGateContext.Provider>
  );
}

export function useComplianceGate(): ComplianceGateContextValue {
  return useContext(ComplianceGateContext);
}
