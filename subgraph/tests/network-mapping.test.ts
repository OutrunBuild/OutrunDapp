// Network -> chainId mapping. Every entity primary key embeds chainId() and every row stores
// chainIdInt(), both derived from dataSource.network(). A network name without a branch is
// silent: the id falls back to the bare name and the numeric field to 0, so the frontend's
// "{chainId}-…" lookups never match the stored rows. The table itself is held equal to the
// NETWORKS table in scripts/gen-subgraph-config.mjs by scripts/check-subgraph-network-mapping.mjs;
// this suite pins what the mapping returns at run time for each in-service name, plus the fallthrough.
import { assert, dataSourceMock, test } from 'matchstick-as/assembly/index';
import { chainId, chainIdInt } from '../src/utils';

function pins(network: string, chainIdText: string, chainIdNumber: i32): void {
  dataSourceMock.setNetwork(network);
  assert.assertTrue(chainId() == chainIdText);
  assert.assertTrue(chainIdInt() == chainIdNumber);
}

test('sepolia (the registration hub) maps to chainId 11155111', () => {
  pins('sepolia', '11155111', 11155111);
});

test('arbitrum-sepolia maps to chainId 421614', () => {
  pins('arbitrum-sepolia', '421614', 421614);
});

test('base-sepolia maps to chainId 84532', () => {
  pins('base-sepolia', '84532', 84532);
});

test('a network without a mapping keeps its name and stores chainId 0', () => {
  // a name no NETWORKS table will ever declare — mainnet is a planned chain, and the gate refuses
  // it unmapped rather than letting this fallthrough stand in for it
  pins('unlisted-network', 'unlisted-network', 0);
});

test('the retired BSC testnet name is no longer a mapped network', () => {
  pins('chapel', 'chapel', 0);
});
