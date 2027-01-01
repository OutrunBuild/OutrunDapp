'use server';

// Hub-side registration reads for spoke-origin launches. The registration center (hub) lives on
// one chain only (REGISTRATION_HUB — deployments carrying MemeverseRegistrationCenter), while a
// spoke-origin wallet sits on its own chain and the client can only read through the wallet
// provider (§2.3) — so the two hub-side facts the spoke path needs, the fan-out value that must
// fund the hub-side registration and the symbol-occupancy verdict, come from these explicit
// client-initiated server actions (verse-reads.ts pattern). Both degrade to null on any failure —
// never a fabricated number, never "available".

import { getPublicClient } from '@/lib/web3/public-client';
import { getChainConfig } from '@/lib/web3/chains.server';
import { hubChainId } from '@/lib/web3/environment';
import type { Hex } from 'viem';
import { registrationCenterAbi } from '@/lib/web3/abis';
import {
  encodeRegistrationFanOutMessage,
  type RegistrationQuoteShape,
} from '@/lib/web3/registration-message';

const REGISTRATION_HUB = hubChainId();

/** Hub-side fan-out cost (native base units, string-serialized) that `registration()` will
 *  demand as msg.value for this target set (MemeverseRegistrationCenterUpgradeable.sol:248-253,
 *  the InsufficientLzFee gate, priced fresh at delivery). This is the native-drop value a
 *  spoke-origin `registerAtCenter(param, value)` must carry. Null = hub RPC unavailable or quote
 *  reverted — the caller fails closed instead of sending an underfunded (packet-sticking) send. */
export async function quoteHubRegistrationFanOutFee(
  shape: RegistrationQuoteShape,
): Promise<string | null> {
  const client = getPublicClient(REGISTRATION_HUB);
  const resolvedContracts = hubCenterAddress();
  if (client == null || resolvedContracts == null) return null;
  try {
    const tuple = await client.readContract({
      address: resolvedContracts,
      abi: registrationCenterAbi,
      functionName: 'quoteSend',
      args: [[...shape.omnichainIds], encodeRegistrationFanOutMessage(shape)],
    });
    const totalFee = (tuple as readonly unknown[])[0];
    return BigInt(String(totalFee)).toString();
  } catch {
    return null;
  }
}

/** Hub-side symbol occupancy (`previewRegistration`, the same comparison `registration()` enforces
 *  at MemeverseRegistrationCenterUpgradeable.sol:180). Null = unreadable — an unresolved verdict
 *  is never "available" (same discipline as the wallet-provider probe). */
export async function readHubSymbolAvailability(symbol: string): Promise<boolean | null> {
  const client = getPublicClient(REGISTRATION_HUB);
  const center = hubCenterAddress();
  if (client == null || center == null) return null;
  try {
    return (
      (await client.readContract({
        address: center,
        abi: registrationCenterAbi,
        functionName: 'previewRegistration',
        args: [symbol],
      })) === true
    );
  } catch {
    return null;
  }
}

function hubCenterAddress(): Hex | null {
  const resolved = getChainConfig(REGISTRATION_HUB);
  if (resolved.status !== 'ok' || resolved.config.contracts.status !== 'deployed') return null;
  return (resolved.config.contracts.addresses.MemeverseRegistrationCenter ?? null) as Hex | null;
}
