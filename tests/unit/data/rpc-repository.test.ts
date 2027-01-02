// RPC onchain-repository tests: every method's raw-contract → ViewModel
// mapping is verified against a stub RpcPort (interface-level mock, §11.1 — the RPC edge is
// mocked, the domain mapping rules on top of it are what these tests lock). Configs come from the
// real resolveOutrunChain with stubbed ENV, so the deployment-JSON key conventions (Faucet/
// OutrunPSM.UUSD/UAsset.* /Mock* token names) are exercised against real data.
import { describe, expect, it } from 'vitest';
import { isAddress } from 'viem';
import { buildRpcRepository } from '../../../lib/data/repository';
import { hubChainId } from '../../../lib/web3/environment';
import { resolveOutrunChain } from '../../../lib/web3/chains.server';
import type {
  ContractCallSpec,
  ContractLogSpec,
  MulticallSettledResult,
  ReceiptView,
  RpcPort,
} from '../../../lib/web3/rpc-port';

const RPC_ENV = {
  ALCHEMY_KEY_ARB_SEPOLIA: 'k',
  INFURA_KEY_ARB_SEPOLIA: 'k',
  ALCHEMY_KEY_BASE_SEPOLIA: 'k',
  INFURA_KEY_BASE_SEPOLIA: 'k',
  ALCHEMY_KEY_ETHEREUM_SEPOLIA: 'k',
  INFURA_KEY_ETHEREUM_SEPOLIA: 'k',
};

/** Order-preserving stub port: enqueue per-functionName responses; Error values throw (call) or
 *  become probe failures */
class StubPort implements RpcPort {
  received: ContractCallSpec[] = [];
  logSpecs: ContractLogSpec[] = [];
  private queue = new Map<string, unknown[]>();
  state = {
    balance: 0n,
    code: '0x',
    nonce: 0,
    blockNumber: 0,
    receipt: null as ReceiptView | null,
    /** eventName → queued log lists (each entry answers one getLogs call in order) */
    logs: new Map<string, unknown[][]>(),
    /** blockNumber → timestamp */
    blockTimestamps: new Map<number, bigint>(),
  };
  enqueue(fn: string, ...values: unknown[]) {
    const q = this.queue.get(fn) ?? [];
    q.push(...values);
    this.queue.set(fn, q);
  }
  enqueueLogs(eventName: string, ...calls: unknown[][]) {
    const q = this.state.logs.get(eventName) ?? [];
    q.push(...calls);
    this.state.logs.set(eventName, q);
  }
  private next(fn: string): unknown {
    const q = this.queue.get(fn);
    if (!q || q.length === 0) throw new Error(`stub port: no queued response for ${fn}`);
    return q.shift();
  }
  async call(s: ContractCallSpec) {
    this.received.push(s);
    const v = this.next(s.functionName);
    if (v instanceof Error) throw v;
    return v;
  }
  multicall(specs: readonly ContractCallSpec[]) {
    return Promise.all(specs.map((s) => this.call(s)));
  }
  async multicallSettled(specs: readonly ContractCallSpec[]): Promise<MulticallSettledResult[]> {
    const settled = await Promise.allSettled(specs.map((s) => this.call(s)));
    return settled.map((entry) =>
      entry.status === 'fulfilled'
        ? { status: 'fulfilled' as const, value: entry.value }
        : { status: 'rejected' as const, reason: entry.reason },
    );
  }
  async probe(s: ContractCallSpec) {
    this.received.push(s);
    const v = this.next(s.functionName);
    return v instanceof Error
      ? { ok: false as const, reason: v.message }
      : { ok: true as const, data: v };
  }
  async getBalance() {
    return this.state.balance;
  }
  async getCode() {
    return this.state.code;
  }
  async getTransactionCount() {
    return this.state.nonce;
  }
  async getBlockNumber() {
    return this.state.blockNumber;
  }
  async getTransactionReceipt() {
    return this.state.receipt;
  }
  async getLogs(spec: ContractLogSpec) {
    this.logSpecs.push(spec);
    const q = this.state.logs.get(spec.eventName);
    if (!q || q.length === 0) throw new Error(`stub port: no queued logs for ${spec.eventName}`);
    return q.shift() as Array<{ blockNumber: number; args: Record<string, unknown> }>;
  }
  async getBlockTimestamp(blockNumber: number) {
    const ts = this.state.blockTimestamps.get(blockNumber);
    if (ts === undefined) throw new Error(`stub port: no timestamp for block ${blockNumber}`);
    return ts;
  }
}

const USER = '0x1111111111111111111111111111111111111111';
const LIMIT = 1_000_000n * 10n ** 18n;
const LOG = (blockNumber: number, currentStage: number) => ({
  blockNumber,
  args: { verseId: 9001n, currentStage },
});

const setup = () => {
  const ports = new Map<number, StubPort>();
  const repo = buildRpcRepository(
    (chainId) => ports.get(chainId) ?? null,
    (chainId) => resolveOutrunChain(chainId, RPC_ENV),
  );
  const port = (chainId: number) => {
    const p = new StubPort();
    ports.set(chainId, p);
    return p;
  };
  return { repo, port };
};

describe('token balances (bounded multicall)', () => {
  it('maps balanceOf/symbol/decimals triples per token', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    const t1 = '0xaaaa000000000000000000000000000000000001';
    const t2 = '0xbbbb000000000000000000000000000000000002';
    p.enqueue('balanceOf', 100n, 0n);
    p.enqueue('symbol', 'UUSD', 'USDC');
    p.enqueue('decimals', 18, 18);
    const r = await repo.getTokenBalances(11155111, USER, [t1, t2]);
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.data).toEqual([
      { address: t1, symbol: 'UUSD', decimals: 18, balance: 100n },
      { address: t2, symbol: 'USDC', decimals: 18, balance: 0n },
    ]);
    expect(p.received.find((s) => s.functionName === 'balanceOf')?.args).toEqual([USER]);
  });
});

describe('finality / receipts', () => {
  it('subtracts safeBlockLag from the head block (11155111: lag 12)', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    p.state.blockNumber = 1000;
    const r = await repo.getSafeBlockNumber(11155111);
    expect(r).toEqual({ status: 'ok', data: 988 });
  });

  it('maps receipt status and null', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    p.state.receipt = {
      status: 'success',
      blockNumber: 42,
      gasUsed: 21000n,
      from: USER,
      to: '0x2',
    };
    const okR = await repo.getTransactionReceipt(11155111, '0xabc');
    expect(okR).toEqual({
      status: 'ok',
      data: { status: 'success', blockNumber: 42, gasUsed: 21000n, from: USER, to: '0x2' },
    });
    p.state.receipt = null;
    const nullR = await repo.getTransactionReceipt(11155111, '0xabc');
    expect(nullR).toEqual({ status: 'ok', data: null });
  });
});

describe('surface.faucet faucet status', () => {
  it('serves only tokens with dailyLimit>0, probes claim, reads the UUSD PSM pair', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    // three mock tokens registered in deployments/11155111; the second is not served by the faucet
    p.enqueue('tokenInfos', LIMIT, 0n, LIMIT);
    p.enqueue('symbol', 'USDC', 'aUSDC');
    p.enqueue('name', 'Mock USDC', 'Mock Aave USDC');
    p.enqueue('claim', 'ok', new Error('ClaimTooSoon'));
    // PSM tin/tout are 18-dec point values (1e18 = 100%): 1e15 = 0.1%
    p.enqueue('tin', 1_000_000_000_000_000n);
    p.enqueue('tout', 1_000_000_000_000_000n);
    p.enqueue('stockCap', 100n);
    p.enqueue('netUAssetMinted', 30n);
    p.enqueue('uAsset', '0xuusd');
    p.enqueue('reserveToken', '0xusdc');
    p.enqueue('balanceOf', 7n, 8n);
    const r = await repo.getFaucetStatus(11155111, USER);
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.data.tokens).toHaveLength(2);
    expect(r.data.tokens[0]).toMatchObject({ symbol: 'USDC', dailyLimit: LIMIT, claimable: true });
    expect(r.data.tokens[1]).toMatchObject({ symbol: 'aUSDC', claimable: false });
    const cfg = resolveOutrunChain(11155111, RPC_ENV);
    if (cfg.status !== 'ok' || cfg.config.contracts.status !== 'deployed') {
      throw new Error('deployment missing');
    }
    const expectedPsm = cfg.config.contracts.addresses['OutrunPSM.UUSD'];
    expect(r.data.swap).toEqual({
      psm: expectedPsm,
      uAsset: '0xuusd',
      reserve: '0xusdc',
      tinWad: 1_000_000_000_000_000n,
      toutWad: 1_000_000_000_000_000n,
      headroom: 70n,
      myUAsset: 7n,
      myReserve: 8n,
    });
  });

  it('clamps negative PSM headroom to 0 and skips account reads without an account', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    p.enqueue('tokenInfos', LIMIT, 0n, 0n);
    p.enqueue('symbol', 'USDC');
    p.enqueue('name', 'Mock USDC');
    p.enqueue('tin', 0n);
    p.enqueue('tout', 0n);
    p.enqueue('stockCap', 10n);
    p.enqueue('netUAssetMinted', 25n);
    p.enqueue('uAsset', '0xuusd');
    p.enqueue('reserveToken', '0xusdc');
    const r = await repo.getFaucetStatus(11155111);
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.data.swap.headroom).toBe(0n);
    expect(r.data.swap.myUAsset).toBeNull();
    expect(r.data.tokens[0]!.claimable).toBeNull();
    expect(p.received.filter((s) => s.functionName === 'balanceOf')).toHaveLength(0);
  });
});

describe('surface.referral referral snapshot', () => {
  it('reads tier, discount setting, epoch activity, thresholds, and per-uAsset pending rebates from ReferralRegistry', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    p.enqueue('referrerTier', 2);
    p.enqueue('referralSettings', 400);
    p.enqueue('epochStart', BigInt(Math.floor(Date.now() / 1000) - 60 * 60 * 24 * 35));
    p.enqueue('pendingRebate', 1n, 2n, 3n);
    p.enqueue('activityThreshold', 35n * 10n ** 18n, 2n * 10n ** 16n, 5n * 10n ** 16n);
    p.enqueue('activeCount', 18, 12);
    const r = await repo.getReferralSnapshot(11155111, USER);
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.data.tier).toBe(2);
    expect(r.data.discountSettingBps).toBe(400);
    expect(r.data.ratePercent).toBe(6);
    expect(r.data.discountPercent).toBe(4);
    expect(r.data.currentEpochActive).toBe(18);
    expect(r.data.previousEpochActive).toBe(12);
    const cfg = resolveOutrunChain(11155111, RPC_ENV);
    if (cfg.status !== 'ok' || cfg.config.contracts.status !== 'deployed') {
      throw new Error('deployment missing');
    }
    const assets = cfg.config.contracts.addresses;
    expect(r.data.pending).toEqual([
      {
        currency: assets['UAsset.UETH'],
        symbol: 'UETH',
        amount: 1n,
        activityThreshold: 35n * 10n ** 18n,
      },
      {
        currency: assets['UAsset.UUSD'],
        symbol: 'UUSD',
        amount: 2n,
        activityThreshold: 2n * 10n ** 16n,
      },
      {
        currency: assets['UAsset.UBNB'],
        symbol: 'UBNB',
        amount: 3n,
        activityThreshold: 5n * 10n ** 16n,
      },
    ]);
    expect(p.received.filter((s) => s.functionName === 'pendingRebate').map((s) => s.args)).toEqual(
      [
        [USER, assets['UAsset.UETH']],
        [USER, assets['UAsset.UUSD']],
        [USER, assets['UAsset.UBNB']],
      ],
    );
  });
});

describe('surface.launch registration preview', () => {
  it('routes the symbol gate to the registration hub chain', async () => {
    const { repo, port } = setup();
    const p = port(hubChainId()); // the hub testnet carrying MemeverseRegistrationCenter
    p.enqueue('previewRegistration', true);
    p.enqueue('minDurationDays', 3n);
    p.enqueue('maxDurationDays', 30n);
    const r = await repo.getRegistrationPreview('MOON');
    expect(r).toEqual({
      status: 'ok',
      data: {
        hubChainId: hubChainId(),
        symbolAvailable: true,
        minDurationDays: 3,
        maxDurationDays: 30,
        lockupDays: 365,
      },
    });
    const specArg = p.received.find((s) => s.functionName === 'previewRegistration')!.args;
    expect(specArg).toEqual(['MOON']);
  });
});

describe('surface.verse verse entitlements and runtime', () => {
  it('getAccountGenesisFunds sums the normal leg and the on-chain leveraged conversion', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    p.enqueue('userGenesisData', [100n, false, false]);
    p.enqueue('getUserLeveragedDebt', 40n);
    const r = await repo.getAccountGenesisFunds(11155111, 21n, USER);
    expect(r).toEqual({ status: 'ok', data: 140n });
    const genesis = p.received.find((s) => s.functionName === 'userGenesisData')!;
    expect(genesis.args).toEqual([21n, USER]);
  });

  it('maps the launcher stage enum and capacity state', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    p.enqueue('getStageByVerseId', 2);
    p.enqueue('paused', false);
    p.enqueue('remainingGenesisCapacity', 900n);
    p.enqueue('previewPreorderCapacity', 90n);
    p.enqueue('getUAssetByVerseId', '0xuusd');
    const r = await repo.getVerseRuntime(11155111, 21n);
    expect(r).toEqual({
      status: 'ok',
      data: {
        stage: 'locked',
        paused: false,
        remainingGenesisCapacity: 900n,
        remainingPreorderCapacity: 90n,
        uAsset: '0xuusd',
      },
    });
  });

  it.each([4, 9, Number.NaN])(
    'getVerseRuntime degrades an out-of-range stage ordinal (%s) instead of fabricating locked',
    async (ordinal) => {
      const { repo, port } = setup();
      const p = port(11155111);
      p.enqueue('getStageByVerseId', ordinal);
      p.enqueue('paused', false);
      p.enqueue('remainingGenesisCapacity', 900n);
      p.enqueue('previewPreorderCapacity', 90n);
      p.enqueue('getUAssetByVerseId', '0xuusd');
      await expect(repo.getVerseRuntime(11155111, 21n)).resolves.toMatchObject({
        status: 'unavailable',
        reason: 'rpc-error',
      });
    },
  );

  it('quotes a swap through the hook lens', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    p.enqueue('quoteSwap', [50n, 1000n, 940n, 5n, 5n, true]);
    const pool = {
      currency0: '0x0',
      currency1: '0x1',
      fee: 3000,
      tickSpacing: 60,
      hooks: '0xhook',
    };
    const r = await repo.getSwapQuote(11155111, pool, true, 1000n, USER);
    expect(r).toEqual({
      status: 'ok',
      data: {
        feeBps: 50n,
        estimatedUserInputAmount: 1000n,
        estimatedUserOutputAmount: 940n,
        estimatedProtocolFeeAmount: 5n,
        estimatedLpFeeAmount: 5n,
        protocolFeeOnInput: true,
      },
    });
    const specArg = p.received.find((s) => s.functionName === 'quoteSwap')!.args;
    expect(specArg![0]).toBe('0xhook');
  });
});

describe('surface.verse verse financials (preorder ratio / min success / leverage market)', () => {
  it('maps launcher parameters + fund metadata + POLend lend market (viem struct shapes)', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    // Named structs decode as objects (viem decodeTuple), unnamed outputs as arrays —
    // the mock returns post-decode values exactly as the port contract receives them
    // (enqueue: each argument is one call's response)
    p.enqueue('getLauncherParameters', {
      executorRewardRate: 1n,
      preorderCapRatio: 8000n,
      preorderVestingDuration: 60n,
      oftReceiveGasLimit: 300000n,
      yieldDispatcherGasLimit: 200000n,
    });
    p.enqueue('fundMetaDatas', [1000000n * 10n ** 18n, 1000n]);
    p.enqueue('getLeveragedDebtInfo', {
      totalLeveragedInterest: 0n,
      totalRealLeveragedInterest: 0n,
      totalCreditInterest: 0n,
      totalLeveragedDebt: 0n,
      interestRate: 2n * 10n ** 17n,
      debtCap: 2000000n * 10n ** 18n,
      remainingAdditionalInterest: 0n,
      creditDebtCap: 0n,
      remainingAdditionalCreditInterest: 0n,
    });
    const r = await repo.getVerseFinancials(11155111, 21n, '0xuusd');
    expect(r).toEqual({
      status: 'ok',
      data: {
        preorderCapRatioBps: 8000n,
        minTotalFund: 1000000n * 10n ** 18n,
        interestRate: 2n * 10n ** 17n,
        debtCap: 2000000n * 10n ** 18n,
      },
    });
  });
});

describe('PSM reads (rates & capacity)', () => {
  it('maps PSM tin/tout/stockCap/netMinted', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    // PSM tin/tout are 18-dec point values (1e18 = 100%): 1e15 = 0.1%
    p.enqueue('tin', 1_000_000_000_000_000n);
    p.enqueue('tout', 1_000_000_000_000_000n);
    p.enqueue('stockCap', 100n);
    p.enqueue('netUAssetMinted', 1n);
    p.enqueue('uAsset', '0xuusd');
    p.enqueue('reserveToken', '0xusdc');
    const r = await repo.getPsmState(11155111, '0xpsm');
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.data).toMatchObject({
      psm: '0xpsm',
      uAsset: '0xuusd',
      reserve: '0xusdc',
      tinWad: 1_000_000_000_000_000n,
      toutWad: 1_000_000_000_000_000n,
      stockCap: 100n,
      netMinted: 1n,
    });
  });
});

describe('structured unavailable states (never throws, never falls back)', () => {
  it('not-configured when the chain has no provisioned port', async () => {
    const { repo } = setup();
    const r = await repo.getSafeBlockNumber(11155111);
    expect(r).toMatchObject({ status: 'unavailable', reason: 'not-configured' });
  });

  it('undeployed when the chain config carries no contracts (mainnet)', async () => {
    const { repo, port } = setup();
    port(1); // port provisioned, but chain 1 resolves structurally undeployed
    const r = await repo.getFaucetStatus(1, USER);
    expect(r).toMatchObject({ status: 'unavailable', reason: 'not-configured' });
  });

  it('rpc-error when the transport fails', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    p.enqueue('tokenInfos', new Error('transport down'));
    const r = await repo.getFaucetStatus(11155111, USER);
    expect(r).toMatchObject({
      status: 'unavailable',
      reason: 'rpc-error',
      detail: 'transport down',
    });
  });
});

// ---------------------------------------------------------------------------
// Governance cycle rows: the body multicall drops the previous-cycle legs when cycleId is 0,
// so treasury/rewards sit at different indices per branch. A fixed index would silently serve
// the previous cycle's timing row as this cycle's treasury.
// ---------------------------------------------------------------------------

describe('getGovernanceSnapshot (hasPrevious row indexing)', () => {
  const INCENTIVIZER = '0x3333333333333333333333333333333333333333';

  it('maps a genesis cycle (cycleId 0) with the previous-less layout', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    p.enqueue('currentCycleId', 0n);
    p.enqueue('CYCLE_DURATION', 86_400n);
    p.enqueue('metaData', [0n, 2500n, '0xgov', ['0xt0'], ['0xr0']]);
    // body = [cycleInfo(0), getTreasuryBalances(0), getRemainingClaimableRewards]
    p.enqueue('cycleInfo', [11n, 22n, 33n]);
    p.enqueue('getTreasuryBalances', [['0xt0'], [7n]]);
    p.enqueue('getRemainingClaimableRewards', [['0xr0'], [9n]]);

    const r = await repo.getGovernanceSnapshot(11155111, INCENTIVIZER);
    expect(r).toMatchObject({
      status: 'ok',
      data: {
        currentCycleId: 0n,
        cycleDurationSecs: 86_400n,
        current: { startTime: 11n, endTime: 22n, totalVotes: 33n },
        previous: null,
        treasury: { tokens: ['0xt0'], balances: [7n] },
        previousTreasury: null,
        rewards: { tokens: ['0xr0'], amounts: [9n] },
        metaData: { rewardRatio: 2500n, rewardTokenList: ['0xr0'] },
      },
    });
  });

  it('shifts treasury/rewards indices when a previous cycle exists', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    p.enqueue('currentCycleId', 2n);
    p.enqueue('CYCLE_DURATION', 86_400n);
    p.enqueue('metaData', [2n, 3000n, '0xgov', ['0xcur'], ['0xrw']]);
    // body = [cycleInfo(2), cycleInfo(1), treasury(2), treasury(1), rewards]
    p.enqueue('cycleInfo', [100n, 200n, 300n]);
    p.enqueue('cycleInfo', [10n, 20n, 30n]);
    p.enqueue('getTreasuryBalances', [['0xcur'], [5n]]);
    p.enqueue('getTreasuryBalances', [['0xprev'], [6n]]);
    p.enqueue('getRemainingClaimableRewards', [['0xrw'], [7n]]);

    const r = await repo.getGovernanceSnapshot(11155111, INCENTIVIZER);
    expect(r).toMatchObject({
      status: 'ok',
      data: {
        current: { startTime: 100n, endTime: 200n, totalVotes: 300n },
        previous: { startTime: 10n, endTime: 20n, totalVotes: 30n },
        treasury: { tokens: ['0xcur'], balances: [5n] },
        previousTreasury: { tokens: ['0xprev'], balances: [6n] },
        rewards: { tokens: ['0xrw'], amounts: [7n] },
        metaData: { rewardRatio: 3000n, rewardTokenList: ['0xrw'] },
      },
    });
  });
});

// ---------------------------------------------------------------------------
// Stake sources: the registry is chain-read, so an SP bound to another uAsset family must be
// filtered out; a failed anchor preview degrades that token to null instead of blocking the row.
// ---------------------------------------------------------------------------

describe('getStakeSources (family binding + preview degradation)', () => {
  const UUSD = '0x00000000000000000000000000000000000000aa';
  const UETH = '0x00000000000000000000000000000000000000bb';
  const SY_AUSDC = '0x00000000000000000000000000000000000000c2';
  const SY_SUSDS = '0x00000000000000000000000000000000000000c3';
  const SY_UETH = '0x00000000000000000000000000000000000000c4';
  const SY_UUSD = '0x00000000000000000000000000000000000000c5';
  const TOKEN_B = '0x00000000000000000000000000000000000000d2';
  const TOKEN_C = '0x4c11111111111111111111111111111111111111';
  const TOKEN_D = '0x00000000000000000000000000000000000000d3';

  it('uses canonical 20-byte EVM address fixtures', () => {
    expect([TOKEN_B, TOKEN_C, TOKEN_D].every((token) => isAddress(token))).toBe(true);
  });

  it('keeps only the requested family and nulls a failed preview leg', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    // deployment order in deployments/testnet/11155111.json: UETH, UUSD, aUSDC, sUSDS
    p.enqueue('uAsset', UETH, UUSD, UUSD, UUSD);
    p.enqueue('SY', SY_UETH, SY_UUSD, SY_AUSDC, SY_SUSDS);
    // kept sources in deployment order: UUSD, aUSDC, sUSDS (the UETH-family row is filtered out)
    p.enqueue('getTokensIn', [TOKEN_D]);
    p.enqueue('getTokensIn', [TOKEN_B]);
    p.enqueue('getTokensIn', [TOKEN_C]);
    p.enqueue('symbol', 'UUSD', 'AUSDC', 'SUSDS');
    p.enqueue('decimals', 18, 18, 18);
    p.enqueue(
      'previewStakeFromToken',
      new Error('preview reverted'),
      new Error('preview reverted'),
      3n * 10n ** 18n,
    );

    const r = await repo.getStakeSources(11155111, UUSD);
    expect(r.status).toBe('ok');
    const rows = r.status === 'ok' ? r.data : [];
    expect(rows.map((row) => row.name)).toEqual([
      'OutrunStakingPosition.UUSD',
      'OutrunStakingPosition.aUSDC',
      'OutrunStakingPosition.sUSDS',
    ]);
    expect(rows[0].tokens).toEqual([
      { address: TOKEN_D, symbol: 'UUSD', decimals: 18, anchorValue: null, previewBase: null },
    ]);
    expect(rows[1].tokens).toEqual([
      { address: TOKEN_B, symbol: 'AUSDC', decimals: 18, anchorValue: null, previewBase: null },
    ]);
    expect(rows[2].tokens).toEqual([
      {
        address: TOKEN_C,
        symbol: 'SUSDS',
        decimals: 18,
        anchorValue: 3,
        previewBase: 3n * 10n ** 18n,
      },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Verse head reads: the stage getter and the ChangeStage-log settlement timestamp are the
// RPC-authoritative overlays the detail page rides while a lagging subgraph re-indexes.
// ---------------------------------------------------------------------------

describe('getVerseStage (launcher head truth)', () => {
  it('maps the stage ordinal through the enum table', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    p.enqueue('getStageByVerseId', 2);
    await expect(repo.getVerseStage(11155111, 9001n)).resolves.toMatchObject({
      status: 'ok',
      data: 'locked',
    });
  });

  it('an out-of-range ordinal degrades instead of guessing a stage', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    p.enqueue('getStageByVerseId', 9);
    await expect(repo.getVerseStage(11155111, 9001n)).resolves.toMatchObject({
      status: 'unavailable',
      reason: 'rpc-error',
    });
  });

  it('a reverted read surfaces as rpc-error (caller keeps the subgraph stage)', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    p.enqueue('getStageByVerseId', new Error('InvalidVerseId'));
    await expect(repo.getVerseStage(11155111, 9001n)).resolves.toMatchObject({
      status: 'unavailable',
      reason: 'rpc-error',
    });
  });
});

describe('getVerseLockedAt (ChangeStage event log)', () => {
  it('returns the header timestamp of the last Locked emission', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    // genesis→locked then locked→unlocked: the Unlocked re-emission must not shadow settlement
    p.enqueueLogs('ChangeStage', [LOG(100, 0), LOG(140, 2), LOG(200, 3)]);
    p.state.blockTimestamps.set(140, 1_770_000_000n);
    await expect(repo.getVerseLockedAt(11155111, 9001n)).resolves.toMatchObject({
      status: 'ok',
      data: 1_770_000_000,
    });
    expect(p.logSpecs[0]).toMatchObject({ eventName: 'ChangeStage', args: { verseId: 9001n } });
  });

  it('null data when the verse never locked (head truth, not a failure)', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    p.enqueueLogs('ChangeStage', []);
    await expect(repo.getVerseLockedAt(11155111, 9001n)).resolves.toMatchObject({
      status: 'ok',
      data: null,
    });
  });

  it('a provider log-range cap degrades to rpc-error (caller falls back to the graph)', async () => {
    const { repo, port } = setup();
    port(11155111); // no queued logs → the stub throws on getLogs
    await expect(repo.getVerseLockedAt(11155111, 9001n)).resolves.toMatchObject({
      status: 'unavailable',
      reason: 'rpc-error',
    });
  });
});

describe('getVerseUnlockedAt (the protection window opens at the Unlocked transition)', () => {
  it('reads the header timestamp of the Unlocked emission, not the earlier Locked one', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    p.enqueueLogs('ChangeStage', [LOG(140, 2), LOG(900, 3)]);
    p.state.blockTimestamps.set(900, 1_825_226_760n);
    await expect(repo.getVerseUnlockedAt(11155111, 9001n)).resolves.toMatchObject({
      status: 'ok',
      data: 1_825_226_760,
    });
    expect(p.logSpecs[0]).toMatchObject({ eventName: 'ChangeStage', args: { verseId: 9001n } });
  });

  it('null data when the verse never unlocked (head truth, not a failure)', async () => {
    const { repo, port } = setup();
    port(11155111).enqueueLogs('ChangeStage', [LOG(140, 2)]);
    await expect(repo.getVerseUnlockedAt(11155111, 9001n)).resolves.toMatchObject({
      status: 'ok',
      data: null,
    });
  });
});

describe('getInterestRefundClaimed (the only on-chain record of a claimed interest refund)', () => {
  const ACCOUNT = '0x1111111111111111111111111111111111111111';

  it('a hit on either event = already claimed, both filtered to the verse AND the user', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    p.enqueueLogs('ClaimRefund', []);
    p.enqueueLogs('CreditRefunded', [{ blockNumber: 10, args: {} }]);
    await expect(repo.getInterestRefundClaimed(11155111, 9001n, ACCOUNT)).resolves.toEqual({
      status: 'ok',
      data: true,
    });
    expect(p.logSpecs.map((spec) => spec.eventName).sort()).toEqual([
      'ClaimRefund',
      'CreditRefunded',
    ]);
    for (const spec of p.logSpecs) {
      expect(spec.args).toEqual({ verseId: 9001n, user: ACCOUNT });
    }
  });

  it('both events empty = not claimed yet', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    p.enqueueLogs('ClaimRefund', []);
    p.enqueueLogs('CreditRefunded', []);
    await expect(repo.getInterestRefundClaimed(11155111, 9001n, ACCOUNT)).resolves.toEqual({
      status: 'ok',
      data: false,
    });
  });

  it('caches a confirmed true claim without re-scanning logs', async () => {
    const { repo, port } = setup();
    const p = port(11155111);
    p.enqueueLogs('ClaimRefund', [{ blockNumber: 10, args: {} }]);
    p.enqueueLogs('CreditRefunded', []);
    await expect(repo.getInterestRefundClaimed(11155111, 9001n, ACCOUNT)).resolves.toEqual({
      status: 'ok',
      data: true,
    });
    await expect(
      repo.getInterestRefundClaimed(11155111, 9001n, ACCOUNT.toLowerCase()),
    ).resolves.toEqual({ status: 'ok', data: true });
    expect(p.logSpecs).toHaveLength(2);
  });

  it('a provider log-range cap degrades to rpc-error (the caller leaves the leg out)', async () => {
    const { repo, port } = setup();
    port(11155111); // no queued logs → the stub throws on getLogs
    await expect(repo.getInterestRefundClaimed(11155111, 9001n, ACCOUNT)).resolves.toMatchObject({
      status: 'unavailable',
      reason: 'rpc-error',
    });
  });
});

describe('partial-revert isolation via multicallSettled', () => {
  it('getTokenStats and getBalancesOf keep fulfilled rows when one contract reverts', async () => {
    const port = new StubPort();
    const settledPort: RpcPort = {
      ...port,
      call: (s) => port.call(s),
      multicall: (specs) => port.multicall(specs),
      probe: (s) => port.probe(s),
      getBalance: () => port.getBalance(),
      getCode: () => port.getCode(),
      getTransactionCount: () => port.getTransactionCount(),
      getBlockNumber: () => port.getBlockNumber(),
      getTransactionReceipt: () => port.getTransactionReceipt(),
      getLogs: (s) => port.getLogs(s),
      getBlockTimestamp: (blockNumber) => port.getBlockTimestamp(blockNumber),
      async multicallSettled(specs) {
        return specs.map((s) => {
          if (s.address.toLowerCase() === '0x0000000000000000000000000000000000000bad') {
            return { status: 'rejected' as const, reason: new Error('reverted') };
          }
          if (s.functionName === 'decimals') return { status: 'fulfilled' as const, value: 18 };
          if (s.functionName === 'totalSupply')
            return { status: 'fulfilled' as const, value: 1000n };
          if (s.functionName === 'balanceOf') {
            const owner = String(s.args?.[0] ?? '').toLowerCase();
            if (owner === '0x0000000000000000000000000000000000000bad') {
              return { status: 'rejected' as const, reason: new Error('owner revert') };
            }
            return { status: 'fulfilled' as const, value: 500n };
          }
          return { status: 'rejected' as const, reason: new Error('unexpected') };
        });
      },
    };
    const repo = buildRpcRepository(
      () => settledPort,
      (chainId) => resolveOutrunChain(chainId, RPC_ENV),
    );

    const stats = await repo.getTokenStats(11155111, [
      '0x0000000000000000000000000000000000000001',
      '0x0000000000000000000000000000000000000bad',
    ]);
    expect(stats.status).toBe('ok');
    if (stats.status === 'ok') {
      expect(stats.data.size).toBe(1);
      expect(stats.data.get('0x0000000000000000000000000000000000000001')).toEqual({
        decimals: 18,
        totalSupply: 1000n,
      });
    }

    const balances = await repo.getBalancesOf(
      11155111,
      '0x0000000000000000000000000000000000000001',
      ['0x000000000000000000000000000000000000000a', '0x0000000000000000000000000000000000000bad'],
    );
    expect(balances.status).toBe('ok');
    if (balances.status === 'ok') {
      expect(balances.data.size).toBe(1);
      expect(balances.data.get('0x000000000000000000000000000000000000000a')).toBe(500n);
    }

    const allFailed = await repo.getTokenStats(11155111, [
      '0x0000000000000000000000000000000000000bad',
    ]);
    expect(allFailed.status).toBe('unavailable');
  });

  it('returns ok(null) instead of throwing when defaultLaunchFeeConfig returns a malformed or out-of-range tuple', async () => {
    const makeRepo = (ts: unknown, config: unknown) => {
      const port = new StubPort();
      port.enqueue('poolLaunchTimestamp', ts);
      port.enqueue('defaultLaunchFeeConfig', config);
      return buildRpcRepository(
        () => port,
        (chainId) => resolveOutrunChain(chainId, RPC_ENV),
      );
    };

    // Truncated tuple must degrade safely rather than throwing BigInt('undefined').
    const truncated = await makeRepo(1_700_000_000n, [5000n]).getPoolLaunchFeeWindow!(
      11155111,
      '0x00000000000000000000000000000000000000ff',
      '0x0000000000000000000000000000000000000000000000000000000000000001',
    );
    expect(truncated.status).toBe('ok');
    if (truncated.status === 'ok') expect(truncated.data).toBeNull();

    // Out-of-range bps (> 10000) degrades to null.
    const invalidBps = await makeRepo(1_700_000_000n, [12_000n, 100n, 900n])
      .getPoolLaunchFeeWindow!(
      11155111,
      '0x00000000000000000000000000000000000000ff',
      '0x0000000000000000000000000000000000000000000000000000000000000001',
    );
    expect(invalidBps.status).toBe('ok');
    if (invalidBps.status === 'ok') expect(invalidBps.data).toBeNull();

    // Valid on-chain schedule parses cleanly.
    const valid = await makeRepo(1_700_000_000n, [5000n, 100n, 900n]).getPoolLaunchFeeWindow!(
      11155111,
      '0x00000000000000000000000000000000000000ff',
      '0x0000000000000000000000000000000000000000000000000000000000000001',
    );
    expect(valid).toEqual({
      status: 'ok',
      data: {
        launchTimestamp: 1_700_000_000,
        decayDurationSeconds: 900,
        startFeeBps: 5000,
        minFeeBps: 100,
      },
    });
  });
});
