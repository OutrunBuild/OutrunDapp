import { describe, expect, it } from 'vitest';

import {
  canConfirmComplianceAck,
  createInitialComplianceAckState,
  reduceComplianceAck,
  type ComplianceAckState,
} from '@/lib/compliance/ack-machine';
import {
  isCurrentLegalAck,
  LEGAL_ACK_STORAGE_KEY,
  readStoredLegalAck,
  writeStoredLegalAck,
  type StoredLegalAck,
} from '@/lib/compliance/legal-ack';
import { LEGAL_TERMS_VERSION } from '@/lib/compliance/legal-config';

const SAMPLE_ACCEPTED_AT = '2027-01-02T08:00:00.000Z';

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string): string | null {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
    snapshot(): Record<string, string> {
      return Object.fromEntries(map.entries());
    },
  };
}

describe('compliance acknowledgement state machine', () => {
  it('initializes from null, mismatched version, and matching version', () => {
    expect(createInitialComplianceAckState(null, '1.0')).toEqual({
      status: 'unaccepted',
      storedVersion: null,
    });

    expect(
      createInitialComplianceAckState({ version: '0.9', acceptedAt: SAMPLE_ACCEPTED_AT }, '1.0'),
    ).toEqual({
      status: 'unaccepted',
      storedVersion: '0.9',
    });

    expect(
      createInitialComplianceAckState({ version: '1.0', acceptedAt: SAMPLE_ACCEPTED_AT }, '1.0'),
    ).toEqual({
      status: 'accepted',
      version: '1.0',
      acceptedAt: SAMPLE_ACCEPTED_AT,
      persisted: true,
    });
  });

  it('transitions unaccepted to prompting with both checkboxes unchecked on REQUEST_GATE', () => {
    const fresh = createInitialComplianceAckState(null, '1.0');
    expect(reduceComplianceAck(fresh, { type: 'REQUEST_GATE', requiredVersion: '1.0' })).toEqual({
      status: 'prompting',
      storedVersion: null,
      termsChecked: false,
      riskChecked: false,
    });

    const stale = createInitialComplianceAckState(
      { version: '0.9', acceptedAt: SAMPLE_ACCEPTED_AT },
      '1.0',
    );
    expect(reduceComplianceAck(stale, { type: 'REQUEST_GATE', requiredVersion: '1.0' })).toEqual({
      status: 'prompting',
      storedVersion: '0.9',
      termsChecked: false,
      riskChecked: false,
    });
  });

  it('keeps prompting state intact on repeated REQUEST_GATE to avoid duplicate modals', () => {
    const prompting: ComplianceAckState = {
      status: 'prompting',
      storedVersion: '0.9',
      termsChecked: true,
      riskChecked: false,
    };

    const next = reduceComplianceAck(prompting, { type: 'REQUEST_GATE', requiredVersion: '1.0' });
    expect(next).toBe(prompting);
  });

  it('enforces sync guard so CONFIRM stays prompting unless both checkboxes are checked', () => {
    const basePrompt: ComplianceAckState = {
      status: 'prompting',
      storedVersion: null,
      termsChecked: false,
      riskChecked: false,
    };
    const confirmEvent = {
      type: 'CONFIRM' as const,
      requiredVersion: '1.0',
      acceptedAt: SAMPLE_ACCEPTED_AT,
      persisted: true,
    };

    expect(canConfirmComplianceAck(basePrompt)).toBe(false);
    expect(reduceComplianceAck(basePrompt, confirmEvent)).toBe(basePrompt);

    const onlyTerms = reduceComplianceAck(basePrompt, { type: 'TOGGLE_TERMS', checked: true });
    expect(canConfirmComplianceAck(onlyTerms)).toBe(false);
    expect(reduceComplianceAck(onlyTerms, confirmEvent)).toBe(onlyTerms);

    const onlyRisk = reduceComplianceAck(basePrompt, { type: 'TOGGLE_RISK', checked: true });
    expect(canConfirmComplianceAck(onlyRisk)).toBe(false);
    expect(reduceComplianceAck(onlyRisk, confirmEvent)).toBe(onlyRisk);
  });

  it('transitions prompting to accepted after both checkboxes are checked and CONFIRM fires', () => {
    const start = reduceComplianceAck(createInitialComplianceAckState(null, '1.0'), {
      type: 'REQUEST_GATE',
      requiredVersion: '1.0',
    });
    const withTerms = reduceComplianceAck(start, { type: 'TOGGLE_TERMS', checked: true });
    const withBoth = reduceComplianceAck(withTerms, { type: 'TOGGLE_RISK', checked: true });

    expect(canConfirmComplianceAck(withBoth)).toBe(true);

    const uncheckedAgain = reduceComplianceAck(withBoth, { type: 'TOGGLE_TERMS', checked: false });
    expect(canConfirmComplianceAck(uncheckedAgain)).toBe(false);

    const acceptedPersisted = reduceComplianceAck(withBoth, {
      type: 'CONFIRM',
      requiredVersion: '1.0',
      acceptedAt: SAMPLE_ACCEPTED_AT,
      persisted: true,
    });
    expect(acceptedPersisted).toEqual({
      status: 'accepted',
      version: '1.0',
      acceptedAt: SAMPLE_ACCEPTED_AT,
      persisted: true,
    });
    expect(canConfirmComplianceAck(acceptedPersisted)).toBe(false);

    const acceptedInMemory = reduceComplianceAck(withBoth, {
      type: 'CONFIRM',
      requiredVersion: '1.0',
      acceptedAt: SAMPLE_ACCEPTED_AT,
      persisted: false,
    });
    expect(acceptedInMemory).toEqual({
      status: 'accepted',
      version: '1.0',
      acceptedAt: SAMPLE_ACCEPTED_AT,
      persisted: false,
    });
  });

  it('stays accepted for current version on REQUEST_GATE and re-prompts on version bump', () => {
    const accepted: ComplianceAckState = {
      status: 'accepted',
      version: '1.0',
      acceptedAt: SAMPLE_ACCEPTED_AT,
      persisted: true,
    };

    expect(reduceComplianceAck(accepted, { type: 'REQUEST_GATE', requiredVersion: '1.0' })).toBe(
      accepted,
    );

    expect(reduceComplianceAck(accepted, { type: 'REQUEST_GATE', requiredVersion: '2.0' })).toEqual(
      {
        status: 'prompting',
        storedVersion: '1.0',
        termsChecked: false,
        riskChecked: false,
      },
    );
  });

  it('returns to unaccepted preserving storedVersion on DISMISS', () => {
    const promptingFresh: ComplianceAckState = {
      status: 'prompting',
      storedVersion: null,
      termsChecked: true,
      riskChecked: true,
    };
    expect(reduceComplianceAck(promptingFresh, { type: 'DISMISS' })).toEqual({
      status: 'unaccepted',
      storedVersion: null,
    });

    const promptingUpgrade: ComplianceAckState = {
      status: 'prompting',
      storedVersion: '0.9',
      termsChecked: true,
      riskChecked: false,
    };
    expect(reduceComplianceAck(promptingUpgrade, { type: 'DISMISS' })).toEqual({
      status: 'unaccepted',
      storedVersion: '0.9',
    });
  });

  it('synchronizes external acceptance via SYNC_ACCEPTED across unaccepted and prompting states', () => {
    const unaccepted = createInitialComplianceAckState(null, '1.0');
    const synced = reduceComplianceAck(unaccepted, {
      type: 'SYNC_ACCEPTED',
      version: '1.0',
      acceptedAt: SAMPLE_ACCEPTED_AT,
    });
    expect(synced).toEqual({
      status: 'accepted',
      version: '1.0',
      acceptedAt: SAMPLE_ACCEPTED_AT,
      persisted: true,
    });

    const prompting: ComplianceAckState = {
      status: 'prompting',
      storedVersion: '0.9',
      termsChecked: false,
      riskChecked: false,
    };
    expect(
      reduceComplianceAck(prompting, {
        type: 'SYNC_ACCEPTED',
        version: '1.0',
        acceptedAt: SAMPLE_ACCEPTED_AT,
      }),
    ).toEqual({
      status: 'accepted',
      version: '1.0',
      acceptedAt: SAMPLE_ACCEPTED_AT,
      persisted: true,
    });

    // Idempotent when identical
    expect(
      reduceComplianceAck(synced, {
        type: 'SYNC_ACCEPTED',
        version: '1.0',
        acceptedAt: SAMPLE_ACCEPTED_AT,
        persisted: true,
      }),
    ).toBe(synced);
  });

  it('ignores non-applicable events outside prompting state', () => {
    const unaccepted = createInitialComplianceAckState(null, '1.0');
    expect(canConfirmComplianceAck(unaccepted)).toBe(false);
    expect(reduceComplianceAck(unaccepted, { type: 'TOGGLE_TERMS', checked: true })).toBe(
      unaccepted,
    );
    expect(reduceComplianceAck(unaccepted, { type: 'TOGGLE_RISK', checked: true })).toBe(
      unaccepted,
    );
    expect(reduceComplianceAck(unaccepted, { type: 'DISMISS' })).toBe(unaccepted);
    expect(
      reduceComplianceAck(unaccepted, {
        type: 'CONFIRM',
        requiredVersion: '1.0',
        acceptedAt: SAMPLE_ACCEPTED_AT,
        persisted: true,
      }),
    ).toBe(unaccepted);
  });
});

describe('compliance legal acknowledgement storage persistence', () => {
  it('uses the versioned storage key outrun:legal-ack:v1', () => {
    expect(LEGAL_ACK_STORAGE_KEY).toBe('outrun:legal-ack:v1');
  });

  it('returns null safely for missing key, null storage, invalid JSON, missing/non-string fields, and throwing Storage', () => {
    const emptyStorage = createMemoryStorage();
    expect(readStoredLegalAck(emptyStorage)).toBeNull();
    expect(readStoredLegalAck(null)).toBeNull();

    const invalidPayloads = [
      '{not-json',
      'null',
      '[]',
      '"1.0"',
      '42',
      JSON.stringify({}),
      JSON.stringify({ version: '1.0' }),
      JSON.stringify({ acceptedAt: SAMPLE_ACCEPTED_AT }),
      JSON.stringify({ version: '', acceptedAt: SAMPLE_ACCEPTED_AT }),
      JSON.stringify({ version: '1.0', acceptedAt: '   ' }),
      JSON.stringify({ version: 1, acceptedAt: SAMPLE_ACCEPTED_AT }),
      JSON.stringify({ version: '1.0', acceptedAt: 1700000000 }),
    ];

    for (const raw of invalidPayloads) {
      const storage = createMemoryStorage({ [LEGAL_ACK_STORAGE_KEY]: raw });
      expect(readStoredLegalAck(storage)).toBeNull();
    }

    const throwingStorage = {
      getItem(): string | null {
        throw new Error('SecurityError: storage disabled');
      },
    };
    expect(() => readStoredLegalAck(throwingStorage)).not.toThrow();
    expect(readStoredLegalAck(throwingStorage)).toBeNull();
  });

  it('reads valid records and strips any extraneous properties', () => {
    const storage = createMemoryStorage({
      [LEGAL_ACK_STORAGE_KEY]: JSON.stringify({
        version: '1.0',
        acceptedAt: SAMPLE_ACCEPTED_AT,
        address: '0x1234',
      }),
    });

    const parsed = readStoredLegalAck(storage);
    expect(parsed).toEqual({
      version: '1.0',
      acceptedAt: SAMPLE_ACCEPTED_AT,
    });
    expect(Object.keys(parsed ?? {}).sort()).toEqual(['acceptedAt', 'version']);
  });

  it('writes strictly version and acceptedAt with zero PII and handles private-mode failures', () => {
    const storage = createMemoryStorage();
    const recordWithExtra = {
      version: LEGAL_TERMS_VERSION,
      acceptedAt: SAMPLE_ACCEPTED_AT,
      walletAddress: '0x000000000000000000000000000000000000dead',
      email: 'user@example.com',
    } as StoredLegalAck;

    expect(writeStoredLegalAck(recordWithExtra, storage)).toBe(true);

    const raw = storage.snapshot()[LEGAL_ACK_STORAGE_KEY];
    expect(raw).toBeDefined();
    const parsed = JSON.parse(raw!) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(['acceptedAt', 'version']);
    expect(parsed).toEqual({
      version: LEGAL_TERMS_VERSION,
      acceptedAt: SAMPLE_ACCEPTED_AT,
    });
    expect(readStoredLegalAck(storage)).toEqual({
      version: LEGAL_TERMS_VERSION,
      acceptedAt: SAMPLE_ACCEPTED_AT,
    });

    const throwingStorage = {
      setItem(): void {
        throw new Error('QuotaExceededError');
      },
    };
    expect(() =>
      writeStoredLegalAck({ version: '1.0', acceptedAt: SAMPLE_ACCEPTED_AT }, throwingStorage),
    ).not.toThrow();
    expect(
      writeStoredLegalAck({ version: '1.0', acceptedAt: SAMPLE_ACCEPTED_AT }, throwingStorage),
    ).toBe(false);
    expect(writeStoredLegalAck({ version: '1.0', acceptedAt: SAMPLE_ACCEPTED_AT }, null)).toBe(
      false,
    );
    expect(writeStoredLegalAck({ version: '', acceptedAt: SAMPLE_ACCEPTED_AT }, storage)).toBe(
      false,
    );
  });

  it('uses globalThis.localStorage by default and handles throwing localStorage getter', () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    try {
      const storage = createMemoryStorage();
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get: () => storage,
      });

      expect(writeStoredLegalAck({ version: '1.0', acceptedAt: SAMPLE_ACCEPTED_AT })).toBe(true);
      expect(readStoredLegalAck()).toEqual({ version: '1.0', acceptedAt: SAMPLE_ACCEPTED_AT });

      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get() {
          throw new Error('SecurityError: localStorage getter blocked');
        },
      });

      expect(() => readStoredLegalAck()).not.toThrow();
      expect(readStoredLegalAck()).toBeNull();
      expect(() =>
        writeStoredLegalAck({ version: '1.0', acceptedAt: SAMPLE_ACCEPTED_AT }),
      ).not.toThrow();
      expect(writeStoredLegalAck({ version: '1.0', acceptedAt: SAMPLE_ACCEPTED_AT })).toBe(false);
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, 'localStorage', originalDescriptor);
      } else {
        delete (globalThis as { localStorage?: Storage }).localStorage;
      }
    }
  });

  it('validates current legal acknowledgement version defaulting to LEGAL_TERMS_VERSION', () => {
    expect(isCurrentLegalAck(null)).toBe(false);
    expect(isCurrentLegalAck({ version: '0.9', acceptedAt: SAMPLE_ACCEPTED_AT })).toBe(false);
    expect(
      isCurrentLegalAck({ version: LEGAL_TERMS_VERSION, acceptedAt: SAMPLE_ACCEPTED_AT }),
    ).toBe(true);
    expect(isCurrentLegalAck({ version: '2.0', acceptedAt: SAMPLE_ACCEPTED_AT }, '2.0')).toBe(true);
    expect(
      isCurrentLegalAck({ version: LEGAL_TERMS_VERSION, acceptedAt: SAMPLE_ACCEPTED_AT }, '2.0'),
    ).toBe(false);
  });
});
