// Shared bridge fixture must model current on-chain identities: the deployed UAsset.UETH on
// every testnet, a 32-byte transaction hash, and the canonical Anvil account 0 address.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isHash } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';

import {
  ACCOUNT,
  RECEIPT_LOGS,
  SRC_TX_HASH,
  UASSET_UETH,
  bridgeDraft,
  bridgeRecord,
} from '../support/bridge-transfer-fixture';

const TESTNET_CHAINS = [11155111, 421614, 84532] as const;
const ANVIL_DEV_KEY_0 =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as const;

function deployedUeth(chainId: number): string {
  const raw = JSON.parse(
    readFileSync(resolve(process.cwd(), 'deployments', 'testnet', `${chainId}.json`), 'utf8'),
  ) as { contracts: Record<string, string> };
  const address = raw.contracts['UAsset.UETH'];
  expect(address, `deployments/testnet/${chainId}.json declares UAsset.UETH`).toBeDefined();
  return address;
}

describe('bridge-transfer-fixture identities', () => {
  it('uses the canonical lowercase Anvil account 0 address from the standard dev key', () => {
    expect(ACCOUNT).toBe(privateKeyToAccount(ANVIL_DEV_KEY_0).address.toLowerCase());
  });

  it('uses a 32-byte transaction hash accepted by viem', () => {
    expect(SRC_TX_HASH).toMatch(/^0x[0-9a-fA-F]{64}$/);
    expect(isHash(SRC_TX_HASH)).toBe(true);
    expect(bridgeRecord().id).toMatch(/^0x[0-9a-fA-F]{64}$/);
    expect(isHash(bridgeRecord().id)).toBe(true);
  });

  it('matches UAsset.UETH in every deployments/*.json', () => {
    for (const chainId of TESTNET_CHAINS) {
      expect(
        UASSET_UETH.toLowerCase(),
        `fixture UASSET_UETH vs deployments/testnet/${chainId}.json UAsset.UETH`,
      ).toBe(deployedUeth(chainId).toLowerCase());
    }
  });

  it('uses the deployed UAsset.UETH as the destination OApp identity', () => {
    const deployed = deployedUeth(84532).toLowerCase();
    expect(bridgeDraft().token.toLowerCase()).toBe(deployed);
    expect(RECEIPT_LOGS[0]!.address.toLowerCase()).toBe(deployed);
  });
});
