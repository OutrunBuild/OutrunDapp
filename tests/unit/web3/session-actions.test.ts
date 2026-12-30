// Session action builder tests: every Router/Hook write leg encodes
// against the frozen contract ABIs (byte snapshots); approval defaults to the exact amount
// with unlimited as an explicit opt-in; session assembly keeps approvals? → action, the
// begin/end guards present only for swapSession (hook-pool swap) paths.
import { describe, expect, it } from 'vitest';
import {
  decodeAbiParameters,
  decodeFunctionData,
  getFunctionSelector,
  maxUint256,
  padHex,
  type Hex,
} from 'viem';

import {
  faucetAbi,
  interoperationAbi,
  kernelAbi,
  launcherAbi,
  outrunRouterAbi,
  yieldVaultAbi,
} from '../../../lib/web3/abis';
import { EXEC_MODE_DEFAULT } from '../../../lib/web3/kernel';
import {
  approvalCall,
  beginSessionCall,
  buildSessionWrite,
  creditGenesisAndPreorderByPsmCall,
  creditGenesisAndPreorderByUAssetCall,
  endSessionCall,
  faucetBatchClaimCall,
  faucetClaimCall,
  flashPolToYtCall,
  fundPsmInput,
  fundStakeInput,
  fundUAssetInput,
  FUND_SOURCE,
  genesisAndPreorderCall,
  genesisCall,
  leveragedGenesisAndPreorderCall,
  leveragedGenesisByPsmCall,
  limitForDirection,
  MAX_SQRT_PRICE_X96,
  memecoinStakingCall,
  mergeCall,
  MIN_SQRT_PRICE_X96,
  mintPolCall,
  oftSendCall,
  preorderByPsmCall,
  psmMintCall,
  redeemMemecoinLiquidityCall,
  redeemMemecoinLiquidityUnwrapCall,
  redeemPtCall,
  registerAtCenterCall,
  splitCall,
  stakingRedeemCall,
  swapExactInputCall,
  usrDepositCall,
  type PoolKey,
  vaultDepositCall,
  vaultDelegateCall,
  vaultRequestRedeemCall,
  vaultWithdrawCall,
} from '../../../lib/web3/session-actions';

const TOKEN = '0x3333333333333333333333333333333333333333' as Hex;
const ROUTER = '0x4444444444444444444444444444444444444444' as Hex;
const HOOK = '0x5555555555555555555555555555555555555555' as Hex;
const EOA = '0x1111111111111111111111111111111111111111' as Hex;
const KEY: PoolKey = {
  currency0: TOKEN,
  currency1: EOA,
  fee: 3000,
  tickSpacing: 60,
  hooks: HOOK,
};

describe('approvalCall', () => {
  it('encodes the exact amount by default and max only on explicit opt-in', () => {
    const exact = approvalCall(TOKEN, ROUTER, 100n);
    expect(exact.target).toBe(TOKEN);
    expect(exact).toMatchSnapshot();
    const unlimited = approvalCall(TOKEN, ROUTER, maxUint256);
    expect(unlimited.callData).not.toBe(exact.callData);
  });
});

describe('session legs', () => {
  it('snapshots begin/end/swap/genesis/mint/psm/faucet/usr legs', () => {
    expect(beginSessionCall(HOOK)).toMatchSnapshot();
    expect(endSessionCall(HOOK)).toMatchSnapshot();
    expect(
      swapExactInputCall(ROUTER, {
        key: KEY,
        zeroForOne: true,
        amountIn: 1000n,
        amountOutMinimum: 990n,
        recipient: EOA,
        deadline: 9999999999n,
      }),
    ).toMatchSnapshot();
    expect(genesisCall(ROUTER, { verseId: 21n, amountInUAsset: 50n, user: EOA })).toMatchSnapshot();
    expect(
      genesisAndPreorderCall(ROUTER, {
        verseId: 21n,
        genesis: fundUAssetInput(50n),
        preorder: fundUAssetInput(10n),
        user: EOA,
      }),
    ).toMatchSnapshot();
    expect(
      mintPolCall(ROUTER, {
        verseId: 21n,
        amountInUAssetDesired: 50n,
        amountInMemecoinDesired: 60n,
        amountInUAssetMin: 49n,
        amountInMemecoinMin: 59n,
        amountOutDesired: 5n,
        deadline: 9999999999n,
      }),
    ).toMatchSnapshot();
    expect(psmMintCall(ROUTER, EOA, 100n)).toMatchSnapshot();
    expect(faucetClaimCall(ROUTER, TOKEN)).toMatchSnapshot();
    expect(usrDepositCall(ROUTER, 100n, EOA)).toMatchSnapshot();
    expect(splitCall(ROUTER, 21n, 10n)).toMatchSnapshot();
    expect(mergeCall(ROUTER, 21n, 10n)).toMatchSnapshot();
    expect(redeemPtCall(ROUTER, { verseId: 21n, ptAmount: 5n, to: EOA })).toMatchSnapshot();
    expect(
      flashPolToYtCall(ROUTER, {
        verseId: 21n,
        exactYTOut: 5n,
        maxPOLIn: 10n,
        sqrtPriceLimitX96: 1n,
        recipient: EOA,
        deadline: 9999999999n,
      }),
    ).toMatchSnapshot();
    expect(
      oftSendCall(
        ROUTER,
        {
          dstEid: 30184,
          to: padHex(EOA, { size: 32 }),
          amountLD: 100n,
          minAmountLD: 100n,
          extraOptions: '0x',
          composeMsg: '0x',
          oftCmd: '0x',
        },
        1000n,
        EOA,
        1000n,
      ),
    ).toMatchSnapshot();
    expect(
      stakingRedeemCall(ROUTER, {
        positionId: 7n,
        syRedeemed: 100n,
        receiver: EOA,
        tokenOut: TOKEN,
        minTokenOut: 99n,
      }),
    ).toMatchSnapshot();
    expect(
      redeemMemecoinLiquidityUnwrapCall(ROUTER, {
        verseId: 21n,
        amountInPOL: 10n,
        amount0Min: 5n,
        amount1Min: 5n,
        deadline: 9999999999n,
      }),
    ).toMatchSnapshot();
    expect(vaultDepositCall(ROUTER, 100n, EOA)).toMatchSnapshot();
    expect(
      vaultRequestRedeemCall(ROUTER, { shares: 100n, controller: EOA, owner: EOA }),
    ).toMatchSnapshot();
    expect(
      vaultWithdrawCall(ROUTER, { assets: 100n, receiver: EOA, owner: EOA }),
    ).toMatchSnapshot();
    expect(
      registerAtCenterCall(ROUTER, {
        name: 'Name',
        symbol: 'SYM',
        uri: '',
        desc: 'desc',
        communities: [],
        durationDays: 2n,
        omnichainIds: [421614],
        uAsset: TOKEN,
        flashGenesis: false,
      }),
    ).toMatchSnapshot();
    expect(vaultDelegateCall(ROUTER, EOA)).toMatchSnapshot();
  });

  it('pins sqrt price limits per direction', () => {
    expect(MIN_SQRT_PRICE_X96).toBe(4295128739n);
    expect(MAX_SQRT_PRICE_X96).toBe(1461446703485210103287273052203988822378723970342n);
    expect(limitForDirection(true)).toBe(MIN_SQRT_PRICE_X96 + 1n);
    expect(limitForDirection(false)).toBe(MAX_SQRT_PRICE_X96 - 1n);
  });
});

describe('encodeSessionCalldata', () => {
  it('assembles approval → begin → action → end inside Kernel execute (swapSession)', () => {
    const data = buildSessionWrite({
      hook: HOOK,
      approval: approvalCall(TOKEN, ROUTER, 1000n),
      swapSession: true,
      action: swapExactInputCall(ROUTER, {
        key: KEY,
        zeroForOne: true,
        amountIn: 1000n,
        amountOutMinimum: 990n,
        recipient: EOA,
        deadline: 9999999999n,
      }),
    }).calldata;
    const decoded = decodeFunctionData({ abi: kernelAbi, data });
    expect(decoded.functionName).toBe('execute');
    expect(data).toMatchSnapshot();
  });

  it('omits approval when nothing needs it', () => {
    const withApproval = buildSessionWrite({
      hook: HOOK,
      approval: approvalCall(TOKEN, ROUTER, 1n),
      action: genesisCall(ROUTER, { verseId: 1n, amountInUAsset: 1n, user: EOA }),
    }).calldata;
    const without = buildSessionWrite({
      hook: HOOK,
      action: genesisCall(ROUTER, { verseId: 1n, amountInUAsset: 1n, user: EOA }),
    }).calldata;
    expect(withApproval).not.toBe(without);
  });
});

describe('buildSessionWrite', () => {
  it('omits session guards by default (non-swap paths never read activePrincipal)', () => {
    const input = {
      hook: HOOK,
      approval: approvalCall(TOKEN, ROUTER, 1000n),
      action: genesisCall(ROUTER, { verseId: 1n, amountInUAsset: 1n, user: EOA }),
    };
    const { calls, calldata } = buildSessionWrite(input);
    expect(calls.map((leg) => leg.target)).toEqual([TOKEN, ROUTER]);
    const decoded = decodeFunctionData({ abi: kernelAbi, data: calldata });
    expect(decoded.functionName).toBe('execute');
    expect(decoded.args?.[0]).toBe(EXEC_MODE_DEFAULT);
    const [executions] = decodeAbiParameters(
      [
        {
          type: 'tuple[]',
          components: [
            { name: 'target', type: 'address' },
            { name: 'value', type: 'uint256' },
            { name: 'callData', type: 'bytes' },
          ],
        },
      ],
      decoded.args?.[1] as Hex,
    );
    expect(executions).toEqual([
      { target: TOKEN, value: 0n, callData: approvalCall(TOKEN, ROUTER, 1000n).callData },
      {
        target: ROUTER,
        value: 0n,
        callData: genesisCall(ROUTER, { verseId: 1n, amountInUAsset: 1n, user: EOA }).callData,
      },
    ]);
  });

  it('wraps the action in begin/end guards when swapSession is set', () => {
    const { calls } = buildSessionWrite({
      hook: HOOK,
      approval: approvalCall(TOKEN, ROUTER, 1000n),
      action: swapExactInputCall(ROUTER, {
        key: { currency0: TOKEN, currency1: EOA, fee: 0, tickSpacing: 0, hooks: HOOK },
        zeroForOne: true,
        amountIn: 1n,
        amountOutMinimum: 0n,
        recipient: EOA,
        deadline: 1n,
      }),
      swapSession: true,
    });
    expect(calls.map((leg) => leg.target)).toEqual([TOKEN, HOOK, ROUTER, HOOK]);
  });

  it('runs a postActions leg after the action in the same batch (stake delegates after the deposit)', () => {
    const deposit = vaultDepositCall(ROUTER, 100n, EOA);
    const delegate = vaultDelegateCall(ROUTER, EOA);

    const { calls } = buildSessionWrite({ hook: HOOK, action: deposit, postActions: [delegate] });

    expect(calls.map((leg) => leg.target)).toEqual([ROUTER, ROUTER]);
    expect(decodeFunctionData({ abi: yieldVaultAbi, data: calls[0]!.callData })).toMatchObject({
      functionName: 'deposit',
      args: [100n, EOA],
    });
    expect(decodeFunctionData({ abi: yieldVaultAbi, data: calls[1]!.callData })).toMatchObject({
      functionName: 'delegate',
      args: [EOA],
    });
  });
});

describe('faucet direct legs', () => {
  it('batchClaim targets the Faucet with the token array (no session guards)', () => {
    const leg = faucetBatchClaimCall(ROUTER, [TOKEN, EOA]);
    expect(leg.target).toBe(ROUTER);
    expect(leg.value).toBe(0n);
    const decoded = decodeFunctionData({ abi: faucetAbi, data: leg.callData });
    expect(decoded.functionName).toBe('batchClaim');
    expect(decoded.args).toEqual([[TOKEN, EOA]]);
    expect(leg.callData).toMatchSnapshot();
  });
});

describe('overload resolution', () => {
  it('encodes the 6-param unwrap overload (not the 2-param one)', () => {
    const leg = redeemMemecoinLiquidityUnwrapCall(ROUTER, {
      verseId: 21n,
      amountInPOL: 10n,
      amount0Min: 5n,
      amount1Min: 6n,
      deadline: 9999999999n,
    });
    const decoded = decodeFunctionData({ abi: launcherAbi, data: leg.callData });
    expect(decoded.functionName).toBe('redeemMemecoinLiquidity');
    expect(decoded.args).toEqual([21n, 10n, true, 5n, 6n, 9999999999n]);
  });

  it('encodes the 3-param LP-transfer overload with unwrap=false (the 2-param form is gone)', () => {
    // MemeverseLauncherUpgradeable.sol:584 — the zero-slippage path takes `unwrap` and requires
    // it false. A 2-arg call matches neither overload and never encodes.
    const leg = redeemMemecoinLiquidityCall(ROUTER, { verseId: 21n, amountInPOL: 10n });
    const decoded = decodeFunctionData({ abi: launcherAbi, data: leg.callData });
    expect(decoded.functionName).toBe('redeemMemecoinLiquidity');
    expect(decoded.args).toEqual([21n, 10n, false]);
  });
});

describe('combined router entrypoints', () => {
  // Both entrypoints share the FundInput shape: (uint8,address,uint256,address,uint256,uint256).
  const fundInputSig = '(uint8,address,uint256,address,uint256,uint256)';
  const zeroAddress = '0x0000000000000000000000000000000000000000' as Hex;
  const uAssetLeg = (amount: bigint) => ({
    source: 0,
    token: zeroAddress,
    amount,
    sp: zeroAddress,
    minSyOut: 0n,
    minUAssetMinted: 0n,
  });

  it('retires Credit from the shared FundSource enum without moving PSM or Stake', () => {
    expect(FUND_SOURCE).toEqual({ UAsset: 0, Psm: 1, Stake: 2 });
  });

  it('genesisAndPreorder targets the router with two uAsset FundInput legs', () => {
    const leg = genesisAndPreorderCall(ROUTER, {
      verseId: 21n,
      genesis: fundUAssetInput(50n),
      preorder: fundUAssetInput(10n),
      user: EOA,
    });
    expect(leg.target).toBe(ROUTER);
    expect(leg.value).toBe(0n);
    expect(leg.callData.slice(0, 10)).toBe(
      getFunctionSelector(`genesisAndPreorder(uint256,${fundInputSig},${fundInputSig},address)`),
    );
    const decoded = decodeFunctionData({ abi: outrunRouterAbi, data: leg.callData });
    expect(decoded.functionName).toBe('genesisAndPreorder');
    expect(decoded.args).toEqual([21n, uAssetLeg(50n), uAssetLeg(10n), EOA]);
  });

  it('leveragedGenesisAndPreorder composes uAsset/uAsset legs', () => {
    const uAsset = leveragedGenesisAndPreorderCall(ROUTER, {
      verseId: 21n,
      genesis: fundUAssetInput(5n),
      preorder: fundUAssetInput(10n),
      user: EOA,
    });
    const decodedUAsset = decodeFunctionData({ abi: outrunRouterAbi, data: uAsset.callData });
    expect(decodedUAsset.args).toEqual([21n, uAssetLeg(5n), uAssetLeg(10n), EOA]);
  });
});

describe('dedicated credit combo builders', () => {
  const zeroAddress = '0x0000000000000000000000000000000000000000' as Hex;

  it('uAsset preorder encodes the dedicated signature with its independent selector', () => {
    const action = creditGenesisAndPreorderByUAssetCall(ROUTER, {
      verseId: 21n,
      creditAmount: 7n,
      preorderAmount: 10n,
    });
    expect(action.target).toBe(ROUTER);
    expect(action.value).toBe(0n);
    expect(action.callData.slice(0, 10)).toBe(
      getFunctionSelector('leveragedGenesisWithCreditAndPreorderByUAsset(uint256,uint256,uint256)'),
    );
    expect(
      decodeAbiParameters(
        [{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }],
        `0x${action.callData.slice(10)}`,
      ),
    ).toEqual([21n, 7n, 10n]);
  });

  it('PSM preorder encodes reserve and amount and forwards value only for native reserves', () => {
    const erc20 = creditGenesisAndPreorderByPsmCall(ROUTER, {
      verseId: 21n,
      creditAmount: 7n,
      reserveToken: TOKEN,
      amountIn: 10n,
    });
    expect(erc20.target).toBe(ROUTER);
    expect(erc20.value).toBe(0n);
    expect(erc20.callData.slice(0, 10)).toBe(
      getFunctionSelector(
        'leveragedGenesisWithCreditAndPreorderByPSM(uint256,uint256,address,uint256)',
      ),
    );
    expect(
      decodeAbiParameters(
        [{ type: 'uint256' }, { type: 'uint256' }, { type: 'address' }, { type: 'uint256' }],
        `0x${erc20.callData.slice(10)}`,
      ),
    ).toEqual([21n, 7n, TOKEN, 10n]);

    const native = creditGenesisAndPreorderByPsmCall(ROUTER, {
      verseId: 21n,
      creditAmount: 7n,
      reserveToken: zeroAddress,
      amountIn: 10n,
    });
    expect(native.value).toBe(10n);
    expect(
      decodeAbiParameters(
        [{ type: 'uint256' }, { type: 'uint256' }, { type: 'address' }, { type: 'uint256' }],
        `0x${native.callData.slice(10)}`,
      ),
    ).toEqual([21n, 7n, zeroAddress, 10n]);
  });
});

describe('combined entrypoint golden calldata vectors', () => {
  // Golden vectors generated with `cast calldata` against IOutrunRouter at OutStake HEAD,
  // whose enum order is UAsset=0, Psm=1, Stake=2. The router ABI erases the enum to a bare
  // uint8, so decode-based assertions cannot see the numeric↔semantic FUND_SOURCE mapping —
  // only byte-exact calldata can: the golden vectors pin the mapping against contract-side
  // enum reorder and builder typos alike (calldata bytes change iff mapping drifts).
  const golden = {
    genesisAndPreorderUAsset:
      '0x4c1def1d000000000000000000000000000000000000000000000000000000000000001500000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000003200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000a0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001111111111111111111111111111111111111111',
    leveragedGenesisAndPreorderUAsset:
      '0x26cec0dd000000000000000000000000000000000000000000000000000000000000001500000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000500000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000a0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001111111111111111111111111111111111111111',
  } as const;

  it('genesisAndPreorder byte-exact: uAsset legs encode source=0', () => {
    const leg = genesisAndPreorderCall(ROUTER, {
      verseId: 21n,
      genesis: fundUAssetInput(50n),
      preorder: fundUAssetInput(10n),
      user: EOA,
    });
    expect(leg.callData).toBe(golden.genesisAndPreorderUAsset);
  });

  it('leveragedGenesisAndPreorder byte-exact: uAsset genesis leg encodes source=0', () => {
    const leg = leveragedGenesisAndPreorderCall(ROUTER, {
      verseId: 21n,
      genesis: fundUAssetInput(5n),
      preorder: fundUAssetInput(10n),
      user: EOA,
    });
    expect(leg.callData).toBe(golden.leveragedGenesisAndPreorderUAsset);
  });
});

describe('psm/stake wiring vectors', () => {
  // Same cast-calldata provenance as the vectors above: Psm=1 pins the reserve-token field at
  // token, Stake=2 pins sp alongside tokenIn — the two mappings decode-based assertions cannot
  // see (uint8 enum erasure).
  const golden = {
    genesisAndPreorderPsm:
      '0x4c1def1d000000000000000000000000000000000000000000000000000000000000001500000000000000000000000000000000000000000000000000000000000000010000000000000000000000001111111111111111111111111111111111111111000000000000000000000000000000000000000000000000000000000000003200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000a0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001111111111111111111111111111111111111111',
    genesisAndPreorderStake:
      '0x4c1def1d000000000000000000000000000000000000000000000000000000000000001500000000000000000000000000000000000000000000000000000000000000020000000000000000000000002222222222222222222222222222222222222222000000000000000000000000000000000000000000000000000000000000003200000000000000000000000033333333333333333333333333333333333333330000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000a0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001111111111111111111111111111111111111111',
    leveragedGenesisByPSM:
      '0xb17f4d1600000000000000000000000011111111111111111111111111111111111111110000000000000000000000002222222222222222222222222222222222222222000000000000000000000000000000000000000000000000000000000000003200000000000000000000000000000000000000000000000000000000000000150000000000000000000000001111111111111111111111111111111111111111',
    preorderByPSM:
      '0x942a599800000000000000000000000011111111111111111111111111111111111111110000000000000000000000002222222222222222222222222222222222222222000000000000000000000000000000000000000000000000000000000000003200000000000000000000000000000000000000000000000000000000000000150000000000000000000000001111111111111111111111111111111111111111',
  } as const;
  const RESERVE = '0x1111111111111111111111111111111111111111' as Hex;
  const TOKEN_IN = '0x2222222222222222222222222222222222222222' as Hex;
  const SP = '0x3333333333333333333333333333333333333333' as Hex;

  it('genesisAndPreorder byte-exact: psm genesis leg encodes source=1 + reserve token', () => {
    const leg = genesisAndPreorderCall(ROUTER, {
      verseId: 21n,
      genesis: fundPsmInput(RESERVE, 50n),
      preorder: fundUAssetInput(10n),
      user: EOA,
    });
    expect(leg.callData).toBe(golden.genesisAndPreorderPsm);
  });

  it('genesisAndPreorder byte-exact: stake genesis leg encodes source=2 + sp', () => {
    const leg = genesisAndPreorderCall(ROUTER, {
      verseId: 21n,
      genesis: fundStakeInput(SP, TOKEN_IN, 50n),
      preorder: fundUAssetInput(10n),
      user: EOA,
    });
    expect(leg.callData).toBe(golden.genesisAndPreorderStake);
  });

  it('leveragedGenesisByPSM targets the router with the reserve as first arg', () => {
    const leg = leveragedGenesisByPsmCall(ROUTER, {
      uAsset: EOA,
      reserveToken: TOKEN_IN, // golden vector's reserve-slot digits
      amountIn: 50n,
      verseId: 21n,
      genesisUser: EOA,
    });
    expect(leg.target).toBe(ROUTER);
    expect(leg.value).toBe(0n);
    expect(leg.callData).toBe(golden.leveragedGenesisByPSM);
    const decoded = decodeFunctionData({ abi: outrunRouterAbi, data: leg.callData });
    expect(decoded.functionName).toBe('leveragedGenesisByPSM');
    expect(decoded.args).toEqual([EOA, TOKEN_IN, 50n, 21n, EOA]);
  });

  it('preorderByPSM targets the router with the preorder user as last arg', () => {
    const leg = preorderByPsmCall(ROUTER, {
      uAsset: EOA,
      reserveToken: TOKEN_IN,
      amountIn: 50n,
      verseId: 21n,
      preorderUser: EOA,
    });
    expect(leg.target).toBe(ROUTER);
    expect(leg.value).toBe(0n);
    expect(leg.callData).toBe(golden.preorderByPSM);
    const decoded = decodeFunctionData({ abi: outrunRouterAbi, data: leg.callData });
    expect(decoded.functionName).toBe('preorderByPSM');
    expect(decoded.args).toEqual([EOA, TOKEN_IN, 50n, 21n, EOA]);
  });
});

describe('memecoinStakingCall', () => {
  it('targets the interoperation contract with the quoted fee as value', () => {
    const interoperation = '0x6666666666666666666666666666666666666666' as Hex;
    const memecoin = '0x7777777777777777777777777777777777777777' as Hex;
    const leg = memecoinStakingCall(interoperation, {
      memecoin,
      receiver: EOA,
      amount: 100n,
      nativeFee: 1_000n,
    });
    expect(leg.target).toBe(interoperation);
    expect(leg.value).toBe(1_000n);
    const decoded = decodeFunctionData({ abi: interoperationAbi, data: leg.callData });
    expect(decoded.functionName).toBe('memecoinStaking');
    expect(decoded.args).toEqual([memecoin, EOA, 100n]);
  });
});
