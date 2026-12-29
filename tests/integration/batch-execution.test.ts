// Layer-1 fork execution tests (batch-content truth): every participation flow wired into
// the batch (combined entries + Psm/Stake legs) is built with the REAL session-actions
// builders and executed on the fork from a fresh anvil burner with realistic pre-state
// (zero allowances, tokens funded through real flows). The batch's calls go out one by one
// — exactly the legs a delegator/wallet executes inside the single batch transaction.
//
//   anvil --fork-url <archive RPC> --port 8545
//   bash script/seed-integration-verse.sh http://localhost:8545 11155111
//   TEST_CHAIN_ID=11155111 ANVIL_URL=http://localhost:8545 VERSE_ID=1000000000000000000000001 \
//     pnpm exec vitest run tests/integration --no-file-parallelism
// (`--no-file-parallelism`: the suites share one Anvil fork; parallel files time out under load.)
//
// Same conventions as type4-session.test.ts: skips without ANVIL_URL, one burner per test
// (faucet cooldowns persist on the fork). Verse flows need a verse that is in **Genesis with a
// non-zero preorder capacity** — a registered-but-unfunded verse reverts the preorder legs, so
// seed one with `script/seed-integration-verse.sh`. Credit legs require a chain carrying the
// Season 1 crUUSD deployment (Ethereum Sepolia or Base Sepolia).
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  parseEventLogs,
  parseUnits,
  type Abi,
  type Chain,
  type Hex,
  type TransactionReceipt,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

import { WALLET_CHAINS } from '../../lib/web3/wallet-chains';
import {
  erc20ReadAbi,
  faucetAbi,
  genesisCreditAbi,
  launcherAbi,
  outrunRouterAbi,
  polendAbi,
  psmAbi,
  stakingPositionAbi,
} from '../../lib/web3/abis';
const mockUsdcAbi = [
  {
    type: 'function',
    name: 'mint',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'approve',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'spender', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [{ type: 'bool' }],
  },
  {
    type: 'function',
    name: 'transfer',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [{ type: 'bool' }],
  },
  {
    type: 'function',
    name: 'owner',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ type: 'address' }],
  },
] as const;
import type { Abi as JsonAbi } from 'viem';
import {
  approvalCall,
  creditGenesisAndPreorderByPsmCall,
  creditGenesisAndPreorderByUAssetCall,
  fundPsmInput,
  fundStakeInput,
  fundUAssetInput,
  genesisAndPreorderCall,
  genesisByTokenCall,
  genesisCall,
  leveragedGenesisAndPreorderCall,
  leveragedGenesisByPsmCall,
  leveragedGenesisWithCreditCall,
  preorderByPsmCall,
  preorderCall,
  type BatchExecution,
} from '../../lib/web3/session-actions';

const ANVIL_URL = process.env.ANVIL_URL ?? '';
// Default = the first registered testnet; the chain object must follow TEST_CHAIN_ID, because
// the suite's wallet client signs for whatever TEST_CHAIN_ID names. deployments/97.json does
// not exist, so no default may point at chain 97.
const TEST_CHAIN_ID = Number(process.env.TEST_CHAIN_ID ?? 421614);
const VERSE_ID = process.env.VERSE_ID ?? '';
const CHAIN: Chain = WALLET_CHAINS.find((chain) => chain.id === TEST_CHAIN_ID) ?? WALLET_CHAINS[0];

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function deploymentOf(chainId: number): Record<string, Hex> {
  const raw = JSON.parse(readFileSync(join(repo, 'deployments', `${chainId}.json`), 'utf8'));
  return Object.fromEntries(
    Object.entries(raw.contracts as Record<string, string>).map(([k, v]) => [k, v as Hex]),
  );
}

describe.skipIf(!ANVIL_URL)('participation batch fork execution', () => {
  const deployment = ANVIL_URL ? deploymentOf(TEST_CHAIN_ID) : ({} as Record<string, Hex>);
  const contracts = deployment;
  const transport = http(ANVIL_URL || 'http://127.0.0.1:1');
  const publicClient = createPublicClient({ chain: CHAIN, transport });

  const C = {
    launcher: contracts.MemeverseLauncher,
    router: contracts.OutrunRouter,
    polend: contracts.POLend,
    psmUusd: contracts['OutrunPSM.UUSD'],
    usdc: contracts.MockUSDC,
    uusd: contracts['UAsset.UUSD'],
    credit: contracts['GenesisCredit.UUSD'],
    spSusds: contracts['OutrunStakingPosition.sUSDS'],
    faucet: contracts.Faucet,
  };
  const verseId = BigInt(VERSE_ID || '0');

  const read = <T>(address: Hex, abi: Abi, functionName: string, args?: readonly unknown[]) =>
    publicClient.readContract({ address, abi, functionName, args }) as Promise<T>;

  const encode = (abi: unknown, functionName: string, args: readonly unknown[]): Hex =>
    encodeFunctionData({ abi: abi as JsonAbi, functionName, args: args as never });

  /**
   * One burner per test with a RANDOM key: the faucet cools down per address on the forked
   * real-chain state, and the well-known anvil dev addresses have already claimed there
   * (ClaimTooSoon). A fresh address has a clean cooldown; gas comes from anvil_setBalance —
   * the fork RPC must be archive-capable, because injecting a balance reads the address's
   * state upstream (free public tiers answer 403 "archive requests require a personal token").
   */
  async function burner(): Promise<{
    address: Hex;
    send: (call: BatchExecution) => Promise<TransactionReceipt>;
  }> {
    const account = privateKeyToAccount(generatePrivateKey());
    const node = publicClient.transport as unknown as {
      request: (a: { method: string; params?: unknown }) => Promise<unknown>;
    };
    // Fresh address needs gas: anvil injects it directly (fork-only cheat, test-infra tier).
    await node.request({
      method: 'anvil_setBalance',
      params: [account.address, '0x8ac7230489e80000'],
    });
    const wallet = createWalletClient({ account, chain: CHAIN, transport });
    const send = async (call: BatchExecution) => {
      const hash = await wallet.sendTransaction({
        to: call.target,
        data: call.callData,
        value: call.value,
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      expect(receipt.status).toBe('success');
      return receipt;
    };
    return { address: account.address, send };
  }

  const balanceOf = (token: Hex, owner: Hex) =>
    read<bigint>(token, erc20ReadAbi, 'balanceOf', [owner]);
  const allowanceOf = (token: Hex, owner: Hex, spender: Hex) =>
    read<bigint>(token, erc20ReadAbi, 'allowance', [owner, spender]);

  /**
   * Reserve tokens come from the faucet's own mint (claim) — the production funding path. The
   * burner is a fresh random address, so the per-address cooldown is clean, and one claim
   * dispenses far more than any flow here needs. A fixed "whale" holder is not portable across
   * the testnet set: the old BSC-era address holds zero of this chain's mock USDC.
   */
  async function fundUsdc(b: Awaited<ReturnType<typeof burner>>, amount: bigint): Promise<void> {
    await b.send({
      target: C.faucet,
      value: 0n,
      callData: encode(faucetAbi, 'claim', [C.usdc]),
    });
    const balance = await balanceOf(C.usdc, b.address);
    expect(balance >= amount, 'faucet claim must fund TestUSDC').toBe(true);
  }

  async function fundUusdViaPsm(
    b: Awaited<ReturnType<typeof burner>>,
    amount: bigint,
  ): Promise<void> {
    // Real face-value PSM path: approve the PSM, mint uAsset at par minus tin.
    await b.send({
      target: C.usdc,
      value: 0n,
      callData: encode(mockUsdcAbi, 'approve', [C.psmUusd, amount]),
    });
    await b.send({
      target: C.psmUusd,
      value: 0n,
      callData: encode(psmAbi, 'mint', [b.address, amount]),
    });
  }

  const CREDIT_MINTER = privateKeyToAccount(generatePrivateKey());

  async function fundCreditViaLocalMinter(
    b: Awaited<ReturnType<typeof burner>>,
    amount = parseUnits('3', 18),
  ): Promise<bigint> {
    const mintWallet = createWalletClient({ account: CREDIT_MINTER, chain: CHAIN, transport });
    const hash = await mintWallet.sendTransaction({
      to: C.credit,
      data: encode(genesisCreditAbi, 'mint', [b.address, amount]),
      value: 0n,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    expect(receipt.status).toBe('success');
    const balance = await balanceOf(C.credit, b.address);
    expect(balance).toBe(amount);
    return balance;
  }

  const genesisFundOf = (owner: Hex) =>
    read<[bigint, boolean, boolean]>(C.launcher, launcherAbi, 'userGenesisData', [
      verseId,
      owner,
    ]).then(([fund]) => fund);
  const preorderFundOf = (owner: Hex) =>
    read<[bigint, bigint, boolean]>(C.launcher, launcherAbi, 'userPreorderData', [
      verseId,
      owner,
    ]).then(([fund]) => fund);
  const totalInterest = () =>
    read<bigint>(C.polend, polendAbi, 'getTotalLeveragedInterest', [verseId]);

  async function executeBatch(
    b: Awaited<ReturnType<typeof burner>>,
    calls: readonly BatchExecution[],
  ): Promise<TransactionReceipt> {
    let receipt: TransactionReceipt | null = null;
    for (const call of calls) receipt = await b.send(call);
    if (receipt == null) throw new Error('executeBatch requires at least one call');
    return receipt;
  }

  const approve = (token: Hex, spender: Hex, amount: bigint) =>
    approvalCall(token, spender, amount);

  type CreditGenesisLog = {
    address: Hex;
    transactionHash: Hex;
    logIndex: number;
    args: { verseId: bigint; payer: Hex; user: Hex; creditAmount: bigint };
  };
  type PreorderLog = {
    address: Hex;
    transactionHash: Hex;
    logIndex: number;
    args: { verseId: bigint; caller: Hex; user: Hex; amountInUAsset: bigint };
  };

  function expectAtomicComboReceipt(input: {
    receipt: TransactionReceipt;
    user: Hex;
    creditAmount: bigint;
    expectedPreorder: bigint;
  }): PreorderLog {
    const creditLogs = parseEventLogs({
      abi: polendAbi,
      eventName: 'LeveragedGenesisWithCredit',
      logs: input.receipt.logs,
    }) as unknown as CreditGenesisLog[];
    const preorderLogs = parseEventLogs({
      abi: launcherAbi,
      eventName: 'Preorder',
      logs: input.receipt.logs,
    }) as unknown as PreorderLog[];

    expect(creditLogs).toHaveLength(1);
    expect(preorderLogs).toHaveLength(1);
    const creditLog = creditLogs[0]!;
    const preorderLog = preorderLogs[0]!;
    expect(creditLog.address.toLowerCase()).toBe(C.polend.toLowerCase());
    expect(preorderLog.address.toLowerCase()).toBe(C.launcher.toLowerCase());
    expect(creditLog.transactionHash.toLowerCase()).toBe(
      input.receipt.transactionHash.toLowerCase(),
    );
    expect(preorderLog.transactionHash.toLowerCase()).toBe(
      input.receipt.transactionHash.toLowerCase(),
    );
    expect(creditLog.logIndex).toBeLessThan(preorderLog.logIndex);
    expect(creditLog.args).toEqual({
      verseId,
      payer: input.user,
      user: input.user,
      creditAmount: input.creditAmount,
    });
    expect(preorderLog.args).toEqual({
      verseId,
      caller: C.router,
      user: input.user,
      amountInUAsset: input.expectedPreorder,
    });
    return preorderLog;
  }

  beforeAll(async () => {
    expect(
      contracts.OutrunRouter,
      `deployments/${TEST_CHAIN_ID}.json must carry the wired contracts`,
    ).toBeDefined();
    expect(VERSE_ID, 'VERSE_ID env required for verse flows (see file header)').not.toBe('');
    expect(ANVIL_URL, 'ANVIL_URL must be a fresh local fork').toMatch(
      /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/,
    );
    expect(await publicClient.getChainId(), 'local fork chain id').toBe(TEST_CHAIN_ID);
    for (const [name, address] of Object.entries({
      launcher: C.launcher,
      router: C.router,
      polend: C.polend,
      psm: C.psmUusd,
      uusd: C.uusd,
      usdc: C.usdc,
      credit: C.credit,
    })) {
      expect(address, `${name} address must be in deployments/${TEST_CHAIN_ID}.json`).toBeDefined();
      expect(
        ((await publicClient.getCode({ address })) ?? '0x').length,
        `${name} must have code on the local fork`,
      ).toBeGreaterThan(2);
    }

    const market = await read<{ uAsset: Hex; interestRate: bigint }>(
      C.polend,
      polendAbi,
      'getLendMarket',
      [verseId],
    );
    expect(market.uAsset, 'POLend market uAsset must be registered').toBe(C.uusd);
    expect(market.interestRate, 'POLend Genesis market rate must be non-zero').toBeGreaterThan(0n);
    expect(
      await read<boolean>(C.credit, genesisCreditAbi, 'isCreditSink', [C.polend]),
      'POLend must remain the Credit sink',
    ).toBe(true);
    expect(
      await read<boolean>(C.credit, genesisCreditAbi, 'isCreditSink', [C.router]),
      'Router must never be a Credit sink',
    ).toBe(false);

    const owner = await read<Hex>(C.credit, genesisCreditAbi, 'owner');
    const node = publicClient.transport as unknown as {
      request: (a: { method: string; params?: unknown }) => Promise<unknown>;
    };
    await node.request({
      method: 'anvil_setBalance',
      params: [owner, '0x8ac7230489e80000'],
    });
    await node.request({
      method: 'anvil_setBalance',
      params: [CREDIT_MINTER.address, '0x8ac7230489e80000'],
    });
    await node.request({ method: 'anvil_impersonateAccount', params: [owner] });
    const ownerWallet = createWalletClient({ chain: CHAIN, transport });
    const capHash = await ownerWallet.sendTransaction({
      account: owner,
      to: C.credit,
      data: encode(genesisCreditAbi, 'setMintCap', [
        CREDIT_MINTER.address,
        parseUnits('1000000', 18),
      ]),
      value: 0n,
    });
    const capReceipt = await publicClient.waitForTransactionReceipt({ hash: capHash });
    expect(capReceipt.status).toBe('success');
    expect(
      await read<bigint>(C.credit, genesisCreditAbi, 'mintCap', [CREDIT_MINTER.address]),
      'local test minter cap must be armed',
    ).toBe(parseUnits('1000000', 18));
    expect(
      await read<Hex>(C.polend, polendAbi, 'creditOf', [C.uusd]),
      'POLend creditOf(UUSD) must resolve to the deployed crUUSD',
    ).toBe(C.credit);
    expect(
      await read<Hex>(C.polend, polendAbi, 'creditRouter'),
      'POLend must trust the deployed Router for Credit combos',
    ).toBe(C.router);
    expect(
      await read<Hex>(C.router, outrunRouterAbi, 'polend'),
      'Router POLend target must match the deployed POLend',
    ).toBe(C.polend);
    expect(
      await read<Hex>(C.router, outrunRouterAbi, 'memeverseLauncher'),
      'Router launcher target must match the deployed launcher',
    ).toBe(C.launcher);
  });

  it('combined genesisAndPreorder: uAsset genesis leg + Psm preorder leg lands and consumes approvals', async () => {
    const b = await burner();
    const genesisUAsset = parseUnits('3', 18);
    const preorderUsdc = parseUnits('50', 18);
    await fundUsdc(b, preorderUsdc + parseUnits('6', 18));
    await fundUusdViaPsm(b, genesisUAsset + parseUnits('1', 18));

    const genesisBefore = await genesisFundOf(b.address);
    const preorderBefore = await preorderFundOf(b.address);
    const usdcBefore = await balanceOf(C.usdc, b.address);
    const uusdBefore = await balanceOf(C.uusd, b.address);

    await executeBatch(b, [
      approve(C.uusd, C.router, genesisUAsset),
      approve(C.usdc, C.router, preorderUsdc),
      genesisAndPreorderCall(C.router, {
        verseId,
        genesis: fundUAssetInput(genesisUAsset),
        preorder: fundPsmInput(C.usdc, preorderUsdc),
        user: b.address,
      }),
    ]);

    // Genesis ledger books exactly the pulled uAsset; the Psm preorder leg books the
    // fee-adjusted mint (par minus tin), never more than the reserve input.
    expect((await genesisFundOf(b.address)) - genesisBefore).toBe(genesisUAsset);
    const preorderDelta = (await preorderFundOf(b.address)) - preorderBefore;
    expect(preorderDelta).toBeGreaterThan(0n);
    expect(preorderDelta).toBeLessThanOrEqual(preorderUsdc);
    // Exact approvals consumed back to zero (allowance decrements on pull).
    expect(await allowanceOf(C.uusd, b.address, C.router)).toBe(0n);
    expect(await allowanceOf(C.usdc, b.address, C.router)).toBe(0n);
    // Balances moved by exactly the funded amounts.
    expect(uusdBefore - (await balanceOf(C.uusd, b.address))).toBe(genesisUAsset);
    expect(usdcBefore - (await balanceOf(C.usdc, b.address))).toBe(preorderUsdc);
  }, 240_000);

  it('single-leg genesis (launcher) and preorder (launcher) land', async () => {
    const b = await burner();
    const amount = parseUnits('2', 18);
    await fundUsdc(b, amount + parseUnits('2', 18) + parseUnits('1', 18));
    await fundUusdViaPsm(b, amount + parseUnits('2', 18));
    const genesisBefore = await genesisFundOf(b.address);
    await executeBatch(b, [
      approve(C.uusd, C.launcher, amount),
      genesisCall(C.launcher, { verseId, amountInUAsset: amount, user: b.address }),
    ]);
    expect((await genesisFundOf(b.address)) - genesisBefore).toBe(amount);

    const preorderAmount = parseUnits('1', 18);
    const preorderBefore = await preorderFundOf(b.address);
    await executeBatch(b, [
      approve(C.uusd, C.launcher, preorderAmount),
      preorderCall(C.launcher, { verseId, amountInUAsset: preorderAmount, user: b.address }),
    ]);
    expect((await preorderFundOf(b.address)) - preorderBefore).toBe(preorderAmount);
  }, 240_000);

  it('dedicated Credit combo (uAsset preorder) pulls Credit through POLend and lands both events atomically', async () => {
    const b = await burner();
    const creditAmount = await fundCreditViaLocalMinter(b, parseUnits('1', 18));
    const preorderAmount = parseUnits('1', 18);
    await fundUsdc(b, preorderAmount + parseUnits('6', 18));
    await fundUusdViaPsm(b, preorderAmount + parseUnits('5', 18));

    const interestBefore = await totalInterest();
    const preorderBefore = await preorderFundOf(b.address);
    const userCreditBefore = await balanceOf(C.credit, b.address);
    const userUassetBefore = await balanceOf(C.uusd, b.address);
    const polendCreditBefore = await balanceOf(C.credit, C.polend);
    const launcherUassetBefore = await balanceOf(C.uusd, C.launcher);
    const routerCreditBefore = await balanceOf(C.credit, C.router);
    const routerUassetBefore = await balanceOf(C.uusd, C.router);

    const receipt = await executeBatch(b, [
      approve(C.credit, C.polend, creditAmount),
      approve(C.uusd, C.router, preorderAmount),
      creditGenesisAndPreorderByUAssetCall(C.router, {
        verseId,
        creditAmount,
        preorderAmount,
      }),
    ]);

    expectAtomicComboReceipt({
      receipt,
      user: b.address,
      creditAmount,
      expectedPreorder: preorderAmount,
    });
    expect((await totalInterest()) - interestBefore).toBe(creditAmount);
    expect((await preorderFundOf(b.address)) - preorderBefore).toBe(preorderAmount);
    expect(userCreditBefore - (await balanceOf(C.credit, b.address))).toBe(creditAmount);
    expect(userUassetBefore - (await balanceOf(C.uusd, b.address))).toBe(preorderAmount);
    expect((await balanceOf(C.credit, C.polend)) - polendCreditBefore).toBe(creditAmount);
    expect((await balanceOf(C.uusd, C.launcher)) - launcherUassetBefore).toBe(preorderAmount);
    expect(await balanceOf(C.credit, C.router)).toBe(routerCreditBefore);
    expect(await balanceOf(C.uusd, C.router)).toBe(routerUassetBefore);
    expect(await allowanceOf(C.credit, b.address, C.polend)).toBe(0n);
    expect(await allowanceOf(C.uusd, b.address, C.router)).toBe(0n);
  }, 240_000);

  it('leveragedGenesisWithCredit single leg (POLend) lands', async () => {
    const b = await burner();
    const creditAmount = await fundCreditViaLocalMinter(b, parseUnits('1', 18));
    const interestBefore = await totalInterest();
    await executeBatch(b, [
      approve(C.credit, C.polend, creditAmount),
      leveragedGenesisWithCreditCall(C.polend, { verseId, creditAmount, user: b.address }),
    ]);
    expect((await totalInterest()) - interestBefore).toBe(creditAmount);
    expect(await allowanceOf(C.credit, b.address, C.polend)).toBe(0n);
  }, 240_000);

  it('leveragedGenesisByPSM single leg (router, reserve interest) lands', async () => {
    const b = await burner();
    const reserveAmount = parseUnits('10', 18);
    await fundUsdc(b, reserveAmount + parseUnits('1', 18));
    const interestBefore = await totalInterest();
    await executeBatch(b, [
      approve(C.usdc, C.router, reserveAmount),
      leveragedGenesisByPsmCall(C.router, {
        uAsset: C.uusd,
        reserveToken: C.usdc,
        amountIn: reserveAmount,
        verseId,
        genesisUser: b.address,
      }),
    ]);
    // The router mints uAsset through the PSM (fee-adjusted), so interest books the mint.
    expect((await totalInterest()) - interestBefore).toBeGreaterThan(0n);
  }, 240_000);

  it('genesisByToken stake leg (router, SP gate) opens a CDP position', async () => {
    const b = await burner();
    const stakeAmount = parseUnits('5', 18);
    await fundUsdc(b, stakeAmount + parseUnits('1', 18));
    const positionsBefore = await read<bigint>(C.spSusds, stakingPositionAbi, 'idCounter');
    const genesisBefore = await genesisFundOf(b.address);

    await executeBatch(b, [
      approve(C.usdc, C.router, stakeAmount),
      genesisByTokenCall(C.router, {
        sp: C.spSusds,
        tokenIn: C.usdc,
        tokenAmount: stakeAmount,
        minSyOut: 0n,
        verseId,
        genesisUser: b.address,
        minUAssetMinted: 0n,
      }),
    ]);

    expect((await read<bigint>(C.spSusds, stakingPositionAbi, 'idCounter')) - positionsBefore).toBe(
      1n,
    );
    // Value-parity mint: the SP stakes the SY and hands the minted uAsset to the launcher.
    expect((await genesisFundOf(b.address)) - genesisBefore).toBe(stakeAmount);
  }, 240_000);

  // --- full funding matrix (IOutrunRouter family matrix, all 12 combined combos + the
  // single-leg PSM preorder). One test per leg pair; merged same-token legs assert the
  // single-approve shape, mixed-token legs the two-approve shape.

  it('combined normal: uAsset genesis + uAsset preorder (merged single approve)', async () => {
    const b = await burner();
    const genesisAmount = parseUnits('2', 18);
    const preorderAmount = parseUnits('1', 18);
    await fundUsdc(b, genesisAmount + preorderAmount + parseUnits('1', 18));
    await fundUusdViaPsm(b, genesisAmount + preorderAmount + parseUnits('1', 18));
    const genesisBefore = await genesisFundOf(b.address);
    const preorderBefore = await preorderFundOf(b.address);

    await executeBatch(b, [
      // Both legs pay the raise uAsset: ONE merged approve covers the total.
      approve(C.uusd, C.router, genesisAmount + preorderAmount),
      genesisAndPreorderCall(C.router, {
        verseId,
        genesis: fundUAssetInput(genesisAmount),
        preorder: fundUAssetInput(preorderAmount),
        user: b.address,
      }),
    ]);

    expect((await genesisFundOf(b.address)) - genesisBefore).toBe(genesisAmount);
    expect((await preorderFundOf(b.address)) - preorderBefore).toBe(preorderAmount);
    expect(await allowanceOf(C.uusd, b.address, C.router)).toBe(0n);
  }, 240_000);

  it('combined normal: Psm genesis + uAsset preorder lands', async () => {
    const b = await burner();
    const genesisUsdc = parseUnits('20', 18);
    const preorderAmount = parseUnits('1', 18);
    await fundUsdc(b, genesisUsdc + preorderAmount + parseUnits('1', 18));
    await fundUusdViaPsm(b, preorderAmount + parseUnits('1', 18));
    const genesisBefore = await genesisFundOf(b.address);
    const preorderBefore = await preorderFundOf(b.address);

    await executeBatch(b, [
      approve(C.usdc, C.router, genesisUsdc),
      approve(C.uusd, C.router, preorderAmount),
      genesisAndPreorderCall(C.router, {
        verseId,
        genesis: fundPsmInput(C.usdc, genesisUsdc),
        preorder: fundUAssetInput(preorderAmount),
        user: b.address,
      }),
    ]);

    // Psm genesis books the fee-adjusted mint; preorder books exactly the uAsset leg.
    expect((await genesisFundOf(b.address)) - genesisBefore).toBeGreaterThan(0n);
    expect((await preorderFundOf(b.address)) - preorderBefore).toBe(preorderAmount);
    expect(await allowanceOf(C.usdc, b.address, C.router)).toBe(0n);
    expect(await allowanceOf(C.uusd, b.address, C.router)).toBe(0n);
  }, 240_000);

  it('combined normal: Psm genesis + Psm preorder on the same reserve (merged single approve)', async () => {
    const b = await burner();
    const genesisUsdc = parseUnits('20', 18);
    const preorderUsdc = parseUnits('10', 18);
    await fundUsdc(b, genesisUsdc + preorderUsdc + parseUnits('1', 18));
    const genesisBefore = await genesisFundOf(b.address);
    const preorderBefore = await preorderFundOf(b.address);

    await executeBatch(b, [
      // Same reserve on both legs: the PSM pulls the merged total in one approve.
      approve(C.usdc, C.router, genesisUsdc + preorderUsdc),
      genesisAndPreorderCall(C.router, {
        verseId,
        genesis: fundPsmInput(C.usdc, genesisUsdc),
        preorder: fundPsmInput(C.usdc, preorderUsdc),
        user: b.address,
      }),
    ]);

    expect((await genesisFundOf(b.address)) - genesisBefore).toBeGreaterThan(0n);
    expect((await preorderFundOf(b.address)) - preorderBefore).toBeGreaterThan(0n);
    expect(await allowanceOf(C.usdc, b.address, C.router)).toBe(0n);
  }, 240_000);

  it('combined normal: Stake genesis + Psm preorder lands', async () => {
    const b = await burner();
    const stakeAmount = parseUnits('3', 18);
    const preorderUsdc = parseUnits('10', 18);
    await fundUsdc(b, stakeAmount + preorderUsdc + parseUnits('1', 18));
    const positionsBefore = await read<bigint>(C.spSusds, stakingPositionAbi, 'idCounter');
    const preorderBefore = await preorderFundOf(b.address);

    await executeBatch(b, [
      approve(C.usdc, C.router, stakeAmount + preorderUsdc),
      genesisAndPreorderCall(C.router, {
        verseId,
        genesis: fundStakeInput(C.spSusds, C.usdc, stakeAmount),
        preorder: fundPsmInput(C.usdc, preorderUsdc),
        user: b.address,
      }),
    ]);

    expect((await read<bigint>(C.spSusds, stakingPositionAbi, 'idCounter')) - positionsBefore).toBe(
      1n,
    );
    expect((await preorderFundOf(b.address)) - preorderBefore).toBeGreaterThan(0n);
  }, 240_000);

  it('dedicated Credit combo (PSM preorder) lands with one Credit approval and one business receipt', async () => {
    const b = await burner();
    const creditAmount = await fundCreditViaLocalMinter(b, parseUnits('1', 18));
    const preorderUsdc = parseUnits('10', 18);
    await fundUsdc(b, preorderUsdc + parseUnits('1', 18));

    const interestBefore = await totalInterest();
    const preorderBefore = await preorderFundOf(b.address);
    const userCreditBefore = await balanceOf(C.credit, b.address);
    const userUsdcBefore = await balanceOf(C.usdc, b.address);
    const userUassetBefore = await balanceOf(C.uusd, b.address);
    const polendCreditBefore = await balanceOf(C.credit, C.polend);
    const launcherUassetBefore = await balanceOf(C.uusd, C.launcher);
    const routerCreditBefore = await balanceOf(C.credit, C.router);
    const routerUsdcBefore = await balanceOf(C.usdc, C.router);
    const routerUassetBefore = await balanceOf(C.uusd, C.router);

    const receipt = await executeBatch(b, [
      approve(C.credit, C.polend, creditAmount),
      approve(C.usdc, C.router, preorderUsdc),
      creditGenesisAndPreorderByPsmCall(C.router, {
        verseId,
        creditAmount,
        reserveToken: C.usdc,
        amountIn: preorderUsdc,
      }),
    ]);

    const preorderDelta = (await preorderFundOf(b.address)) - preorderBefore;
    expect(preorderDelta).toBeGreaterThan(0n);
    expect(preorderDelta).toBeLessThanOrEqual(preorderUsdc);
    const preorderLog = expectAtomicComboReceipt({
      receipt,
      user: b.address,
      creditAmount,
      expectedPreorder: preorderDelta,
    });
    expect(preorderLog.args.amountInUAsset).toBe(preorderDelta);
    expect((await totalInterest()) - interestBefore).toBe(creditAmount);
    expect(userCreditBefore - (await balanceOf(C.credit, b.address))).toBe(creditAmount);
    expect(userUsdcBefore - (await balanceOf(C.usdc, b.address))).toBe(preorderUsdc);
    expect(await balanceOf(C.uusd, b.address)).toBe(userUassetBefore);
    expect((await balanceOf(C.credit, C.polend)) - polendCreditBefore).toBe(creditAmount);
    expect((await balanceOf(C.uusd, C.launcher)) - launcherUassetBefore).toBe(preorderDelta);
    expect(await balanceOf(C.credit, C.router)).toBe(routerCreditBefore);
    expect(await balanceOf(C.usdc, C.router)).toBe(routerUsdcBefore);
    expect(await balanceOf(C.uusd, C.router)).toBe(routerUassetBefore);
    expect(await allowanceOf(C.credit, b.address, C.polend)).toBe(0n);
    expect(await allowanceOf(C.usdc, b.address, C.router)).toBe(0n);
  }, 240_000);

  it('combined leveraged: uAsset interest + uAsset preorder (merged single approve)', async () => {
    const b = await burner();
    const interestAmount = parseUnits('2', 18);
    const preorderAmount = parseUnits('1', 18);
    await fundUsdc(b, interestAmount + preorderAmount + parseUnits('2', 18));
    await fundUusdViaPsm(b, interestAmount + preorderAmount + parseUnits('1', 18));
    const interestBefore = await totalInterest();
    const preorderBefore = await preorderFundOf(b.address);

    await executeBatch(b, [
      approve(C.uusd, C.router, interestAmount + preorderAmount),
      leveragedGenesisAndPreorderCall(C.router, {
        verseId,
        genesis: fundUAssetInput(interestAmount),
        preorder: fundUAssetInput(preorderAmount),
        user: b.address,
      }),
    ]);

    expect((await totalInterest()) - interestBefore).toBe(interestAmount);
    expect((await preorderFundOf(b.address)) - preorderBefore).toBe(preorderAmount);
    expect(await allowanceOf(C.uusd, b.address, C.router)).toBe(0n);
  }, 240_000);

  it('combined leveraged: uAsset interest + Psm preorder lands', async () => {
    const b = await burner();
    const interestAmount = parseUnits('2', 18);
    const preorderUsdc = parseUnits('10', 18);
    await fundUsdc(b, preorderUsdc + interestAmount + parseUnits('2', 18));
    await fundUusdViaPsm(b, interestAmount + parseUnits('1', 18));
    const interestBefore = await totalInterest();
    const preorderBefore = await preorderFundOf(b.address);

    await executeBatch(b, [
      approve(C.uusd, C.router, interestAmount),
      approve(C.usdc, C.router, preorderUsdc),
      leveragedGenesisAndPreorderCall(C.router, {
        verseId,
        genesis: fundUAssetInput(interestAmount),
        preorder: fundPsmInput(C.usdc, preorderUsdc),
        user: b.address,
      }),
    ]);

    expect((await totalInterest()) - interestBefore).toBe(interestAmount);
    expect((await preorderFundOf(b.address)) - preorderBefore).toBeGreaterThan(0n);
    expect(await allowanceOf(C.uusd, b.address, C.router)).toBe(0n);
    expect(await allowanceOf(C.usdc, b.address, C.router)).toBe(0n);
  }, 240_000);

  it('combined leveraged: Psm interest + uAsset preorder lands', async () => {
    const b = await burner();
    const interestUsdc = parseUnits('20', 18);
    const preorderAmount = parseUnits('1', 18);
    await fundUsdc(b, interestUsdc + preorderAmount + parseUnits('2', 18));
    await fundUusdViaPsm(b, preorderAmount + parseUnits('1', 18));
    const interestBefore = await totalInterest();
    const preorderBefore = await preorderFundOf(b.address);

    await executeBatch(b, [
      approve(C.usdc, C.router, interestUsdc),
      approve(C.uusd, C.router, preorderAmount),
      leveragedGenesisAndPreorderCall(C.router, {
        verseId,
        genesis: fundPsmInput(C.usdc, interestUsdc),
        preorder: fundUAssetInput(preorderAmount),
        user: b.address,
      }),
    ]);

    expect((await totalInterest()) - interestBefore).toBeGreaterThan(0n);
    expect((await preorderFundOf(b.address)) - preorderBefore).toBe(preorderAmount);
    expect(await allowanceOf(C.usdc, b.address, C.router)).toBe(0n);
    expect(await allowanceOf(C.uusd, b.address, C.router)).toBe(0n);
  }, 240_000);

  it('combined leveraged: Psm interest + Psm preorder on the same reserve (merged single approve)', async () => {
    const b = await burner();
    const interestUsdc = parseUnits('20', 18);
    const preorderUsdc = parseUnits('10', 18);
    await fundUsdc(b, interestUsdc + preorderUsdc + parseUnits('1', 18));
    const interestBefore = await totalInterest();
    const preorderBefore = await preorderFundOf(b.address);

    await executeBatch(b, [
      approve(C.usdc, C.router, interestUsdc + preorderUsdc),
      leveragedGenesisAndPreorderCall(C.router, {
        verseId,
        genesis: fundPsmInput(C.usdc, interestUsdc),
        preorder: fundPsmInput(C.usdc, preorderUsdc),
        user: b.address,
      }),
    ]);

    expect((await totalInterest()) - interestBefore).toBeGreaterThan(0n);
    expect((await preorderFundOf(b.address)) - preorderBefore).toBeGreaterThan(0n);
    expect(await allowanceOf(C.usdc, b.address, C.router)).toBe(0n);
  }, 240_000);

  it('preorderByPSM single leg (router, reserve-paid preorder tab) lands', async () => {
    const b = await burner();
    const reserveAmount = parseUnits('10', 18);
    await fundUsdc(b, reserveAmount + parseUnits('1', 18));
    const preorderBefore = await preorderFundOf(b.address);
    await executeBatch(b, [
      approve(C.usdc, C.router, reserveAmount),
      preorderByPsmCall(C.router, {
        uAsset: C.uusd,
        reserveToken: C.usdc,
        amountIn: reserveAmount,
        verseId,
        preorderUser: b.address,
      }),
    ]);
    expect((await preorderFundOf(b.address)) - preorderBefore).toBeGreaterThan(0n);
  }, 240_000);
});
