// Single capability / environment guard used by pages, server actions, APIs and write
// planning. Active environment membership and capabilities come from the manifest only.

import {
  activeChainIds,
  activeEnvironment,
  hasChainCapability,
  hasEnvironmentCapability,
} from './environment';
import type { Capability } from './manifest-types';

export class CapabilityError extends Error {
  readonly code = 'CAPABILITY_UNAVAILABLE';
  constructor(message: string) {
    super(message);
    this.name = 'CapabilityError';
  }
}

export function requireActiveChain(chainId: number): void {
  if (!activeChainIds().includes(chainId)) {
    throw new CapabilityError(
      `chain ${chainId} is not part of the active ${activeEnvironment} environment`,
    );
  }
}

export function requireChainCapability(chainId: number, capability: Capability): void {
  requireActiveChain(chainId);
  if (!hasChainCapability(chainId, capability)) {
    throw new CapabilityError(
      `chain ${chainId} lacks capability ${capability} in the active ${activeEnvironment} environment`,
    );
  }
}

export function requireEnvironmentCapability(capability: Capability): void {
  if (!hasEnvironmentCapability(capability)) {
    throw new CapabilityError(
      `capability ${capability} is not available in the active ${activeEnvironment} environment`,
    );
  }
}

/** Write-path guard: the target chain must be active and writable. */
export function requireWritableChain(chainId: number): void {
  requireChainCapability(chainId, 'write');
}
