import { isCurrentLegalAck, type StoredLegalAck } from './legal-ack';

export type ComplianceAckState =
  | { readonly status: 'unaccepted'; readonly storedVersion: string | null }
  | {
      readonly status: 'prompting';
      readonly storedVersion: string | null;
      readonly termsChecked: boolean;
      readonly riskChecked: boolean;
    }
  | {
      readonly status: 'accepted';
      readonly version: string;
      readonly acceptedAt: string;
      readonly persisted: boolean;
    };

export type ComplianceAckEvent =
  | { readonly type: 'REQUEST_GATE'; readonly requiredVersion: string }
  | { readonly type: 'TOGGLE_TERMS'; readonly checked: boolean }
  | { readonly type: 'TOGGLE_RISK'; readonly checked: boolean }
  | {
      readonly type: 'CONFIRM';
      readonly requiredVersion: string;
      readonly acceptedAt: string;
      readonly persisted: boolean;
    }
  | { readonly type: 'DISMISS' }
  | {
      readonly type: 'SYNC_ACCEPTED';
      readonly version: string;
      readonly acceptedAt: string;
      readonly persisted?: boolean;
    };

export function createInitialComplianceAckState(
  stored: StoredLegalAck | null,
  requiredVersion: string,
): ComplianceAckState {
  if (stored && isCurrentLegalAck(stored, requiredVersion)) {
    return {
      status: 'accepted',
      version: stored.version,
      acceptedAt: stored.acceptedAt,
      persisted: true,
    };
  }
  return {
    status: 'unaccepted',
    storedVersion: stored ? stored.version : null,
  };
}

export function canConfirmComplianceAck(state: ComplianceAckState): boolean {
  return state.status === 'prompting' && state.termsChecked && state.riskChecked;
}

export function reduceComplianceAck(
  state: ComplianceAckState,
  event: ComplianceAckEvent,
): ComplianceAckState {
  switch (event.type) {
    case 'REQUEST_GATE': {
      if (state.status === 'prompting') return state;
      if (state.status === 'accepted') {
        if (state.version === event.requiredVersion) return state;
        return {
          status: 'prompting',
          storedVersion: state.version,
          termsChecked: false,
          riskChecked: false,
        };
      }
      return {
        status: 'prompting',
        storedVersion: state.storedVersion,
        termsChecked: false,
        riskChecked: false,
      };
    }

    case 'TOGGLE_TERMS': {
      if (state.status !== 'prompting' || state.termsChecked === event.checked) return state;
      return { ...state, termsChecked: event.checked };
    }

    case 'TOGGLE_RISK': {
      if (state.status !== 'prompting' || state.riskChecked === event.checked) return state;
      return { ...state, riskChecked: event.checked };
    }

    case 'CONFIRM': {
      if (
        !canConfirmComplianceAck(state) ||
        !event.requiredVersion.trim() ||
        !event.acceptedAt.trim()
      ) {
        return state;
      }
      return {
        status: 'accepted',
        version: event.requiredVersion,
        acceptedAt: event.acceptedAt,
        persisted: event.persisted,
      };
    }

    case 'DISMISS': {
      if (state.status !== 'prompting') return state;
      return {
        status: 'unaccepted',
        storedVersion: state.storedVersion,
      };
    }

    case 'SYNC_ACCEPTED': {
      if (!event.version.trim() || !event.acceptedAt.trim()) return state;
      const persisted = event.persisted ?? true;
      if (
        state.status === 'accepted' &&
        state.version === event.version &&
        state.acceptedAt === event.acceptedAt &&
        state.persisted === persisted
      ) {
        return state;
      }
      return {
        status: 'accepted',
        version: event.version,
        acceptedAt: event.acceptedAt,
        persisted,
      };
    }
  }
}
