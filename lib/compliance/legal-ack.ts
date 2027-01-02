import { safeLocalStorage } from '../web3/browser-storage';
import { LEGAL_TERMS_VERSION } from './legal-config';

export const LEGAL_ACK_STORAGE_KEY = 'outrun:legal-ack:v1';

export interface StoredLegalAck {
  readonly version: string;
  readonly acceptedAt: string;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function readStoredLegalAck(
  storage?: Pick<Storage, 'getItem'> | null,
): StoredLegalAck | null {
  const target = storage === undefined ? safeLocalStorage() : storage;
  if (!target) return null;

  let raw: string | null;
  try {
    raw = target.getItem(LEGAL_ACK_STORAGE_KEY);
  } catch {
    return null;
  }

  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }

  const candidate = parsed as Record<string, unknown>;
  if (!isNonEmptyString(candidate.version) || !isNonEmptyString(candidate.acceptedAt)) {
    return null;
  }

  return {
    version: candidate.version,
    acceptedAt: candidate.acceptedAt,
  };
}

export function writeStoredLegalAck(
  record: StoredLegalAck,
  storage?: Pick<Storage, 'setItem'> | null,
): boolean {
  const target = storage === undefined ? safeLocalStorage() : storage;
  if (!target) return false;
  if (!isNonEmptyString(record.version) || !isNonEmptyString(record.acceptedAt)) {
    return false;
  }

  // Persist strictly version + timestamp so wallet addresses or PII can never enter storage.
  const payload: StoredLegalAck = {
    version: record.version,
    acceptedAt: record.acceptedAt,
  };

  try {
    target.setItem(LEGAL_ACK_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function isCurrentLegalAck(
  record: StoredLegalAck | null,
  requiredVersion: string = LEGAL_TERMS_VERSION,
): boolean {
  return record !== null && record.version === requiredVersion;
}
