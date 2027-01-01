// Vault stake + delegate on a **Locked** verse (fork execution, batch-content truth): the yield
// vault and its share token deploy at Genesis→Locked, and share votes are opt-in — a mint
// credits the account's standing delegate, the zero address until the holder delegates — so the
// stake batch the site builds is deposit → delegate(delegatee). The legs come from the REAL
// session-actions builders and go out one by one from the seeded staker — exactly the legs a
// wallet executes inside the single batch transaction.
//
//   anvil --fork-url <archive RPC for the chain> --port 8545
//   bash script/seed-integration-verse.sh http://localhost:8545 11155111
//   bash script/seed-integration-vault-verse.sh http://localhost:8545 11155111
//   TEST_CHAIN_ID=11155111 ANVIL_URL=http://localhost:8545 VERSE_ID=1000000000000000000000001 \
//     VAULT_VERSE_ID=<printed> VAULT_STAKER_KEY=<printed> \
//     pnpm exec vitest run tests/integration --no-file-parallelism
//
// Skips without ANVIL_URL, and without the vault seed's two variables (its header explains the
// seed). The staker keeps its state across runs on one fork (shares, allowance, delegate), so
// every case sets the delegate it starts from and measures deltas.
import {
  createPublicClient,
  createWalletClient,
  getAddress,
  http,
  type Abi,
  type Chain,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

import { WALLET_CHAINS } from '../../lib/web3/wallet-chains';
import { erc20ReadAbi, launcherAbi, yieldVaultAbi } from '../../lib/web3/abis';
import {
  approvalCall,
  buildSessionWrite,
  vaultDelegateCall,
  vaultDepositCall,
  type BatchExecution,
} from '../../lib/web3/session-actions';

const ANVIL_URL = process.env.ANVIL_URL ?? '';
const VAULT_VERSE_ID = process.env.VAULT_VERSE_ID ?? '';
const STAKER_KEY = process.env.VAULT_STAKER_KEY ?? '';
// Default = the first registered testnet; the chain object must follow TEST_CHAIN_ID, because
// the suite's wallet client signs for whatever TEST_CHAIN_ID names.
const TEST_CHAIN_ID = Number(process.env.TEST_CHAIN_ID ?? 421614);
const CHAIN: Chain = WALLET_CHAINS.find((chain) => chain.id === TEST_CHAIN_ID) ?? WALLET_CHAINS[0];

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const AMOUNT = 10n ** 18n;
const OTHER: Hex = `0x${'ee'.repeat(20)}`;
// What the site puts on the wire for an address typed into the Custom field: lowercased before
// it is encoded.
const CUSTOM: Hex = `0x${'ab'.repeat(20)}`;

const seeded = Boolean(ANVIL_URL && VAULT_VERSE_ID && STAKER_KEY);

describe.skipIf(!seeded)(
  'vault stake batch fork execution (seed-integration-vault-verse.sh)',
  () => {
    const deployment = ANVIL_URL
      ? (JSON.parse(
          readFileSync(join(repo, 'deployments', 'testnet', `${TEST_CHAIN_ID}.json`), 'utf8'),
        ).contracts as Record<string, Hex>)
      : ({} as Record<string, Hex>);
    const transport = http(ANVIL_URL || 'http://127.0.0.1:1');
    const publicClient = createPublicClient({ chain: CHAIN, transport });
    // Vitest runs this body at collection even for a skipped suite, so every line here must be
    // reachable with no env at all: an empty key would throw and fail the whole file.
    const staker = STAKER_KEY
      ? privateKeyToAccount(`0x${STAKER_KEY.replace(/^0x/, '')}` as `0x${string}`)
      : (null as never);
    const wallet = createWalletClient({ account: staker, chain: CHAIN, transport });
    const verseId = BigInt(VAULT_VERSE_ID || '0');

    const read = <T>(address: Hex, abi: Abi, functionName: string, args: readonly unknown[] = []) =>
      publicClient.readContract({ address, abi, functionName, args }) as Promise<T>;
    // Legs go out under a fixed limit, not an estimate. A checkpoint write costs by the block
    // second — the trace appends an entry when the second differs from its last entry's key and
    // updates in place when it matches — so an estimate taken in the same second as the previous
    // leg's write (viem forwards the node's number unscaled) is far below what the leg costs
    // once the next block opens a new second. The limit sits well above the largest leg, a
    // first deposit into an empty vault.
    const LEG_GAS = 3_000_000n;
    const send = async (call: BatchExecution): Promise<void> => {
      const hash = await wallet.sendTransaction({
        to: call.target,
        data: call.callData,
        value: call.value,
        gas: LEG_GAS,
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      expect(receipt.status, `${call.target}${call.callData.slice(0, 10)}`).toBe('success');
    };

    let vault: Hex;
    let memecoin: Hex;

    beforeAll(async () => {
      const launcher = deployment.MemeverseLauncher;
      expect(
        launcher,
        `deployments/testnet/${TEST_CHAIN_ID}.json must carry the launcher`,
      ).toBeDefined();
      vault = await read<Hex>(launcher as Hex, launcherAbi, 'getYieldVaultByVerseId', [verseId]);
      memecoin = await read<Hex>(vault, yieldVaultAbi, 'asset');
    });

    /** The site's same-chain stake batch: approve → deposit, then the delegate leg when there is one. */
    const stakeBatch = (delegatee: Hex | null): BatchExecution[] =>
      buildSessionWrite({
        hook: deployment.MemeverseUniswapHook as Hex,
        approval: approvalCall(memecoin, vault, AMOUNT),
        action: vaultDepositCall(vault, AMOUNT, staker.address),
        ...(delegatee ? { postActions: [vaultDelegateCall(vault, delegatee)] } : {}),
      }).calls;
    const sharesOf = (owner: Hex) => read<bigint>(vault, erc20ReadAbi, 'balanceOf', [owner]);
    const votesOf = (account: Hex) => read<bigint>(vault, yieldVaultAbi, 'getVotes', [account]);
    const delegateOf = () => read<Hex>(vault, yieldVaultAbi, 'delegates', [staker.address]);

    it('deposit then delegate(self): the vault shares vote for the staker', async () => {
      // Start from a delegate that is not the staker, so the leg is what moves it.
      await send(vaultDelegateCall(vault, OTHER));
      const before = await sharesOf(staker.address);

      for (const call of stakeBatch(staker.address)) await send(call);

      expect(await delegateOf()).toBe(staker.address);
      expect(await sharesOf(staker.address)).toBeGreaterThan(before);
      expect(await votesOf(staker.address)).toBeGreaterThan(0n);
    }, 240_000);

    it('a deposit without the delegate leg mints shares that carry no votes', async () => {
      // Undelegated = the zero address: the state a first-time staker is in on-chain.
      await send(vaultDelegateCall(vault, ZERO_ADDRESS));
      const before = await sharesOf(staker.address);

      for (const call of stakeBatch(null)) await send(call);

      expect(await delegateOf()).toBe(ZERO_ADDRESS);
      expect(await sharesOf(staker.address)).toBeGreaterThan(before);
      expect(await votesOf(staker.address)).toBe(0n);
    }, 240_000);

    it('a custom delegatee receives the votes', async () => {
      for (const call of stakeBatch(CUSTOM)) await send(call);

      expect(await delegateOf()).toBe(getAddress(CUSTOM));
      expect(await votesOf(CUSTOM)).toBeGreaterThan(0n);
    }, 240_000);
  },
);
