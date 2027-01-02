// Shared fake-chain routes for ProtectionExitDialog's one-call exit flow (MemeverseExitHelper).
import { CLICK, verseRegistryRoute, type FakeRoute } from './click-path';
import { erc20ReadAbi, hookAbi, launcherAbi, splitterAbi, swapRouterAbi } from '@/lib/web3/abis';

export const E18 = 10n ** 18n;

/** Baseline routes: no unclaimed genesis share, wallet balances on every token, fixed quotes. */
export function protectionExitRoutes(
  overrides: Partial<Record<string, FakeRoute>> = {},
): FakeRoute[] {
  const routes: FakeRoute[] = [
    verseRegistryRoute(),
    { abi: splitterAbi, name: 'getPT', result: CLICK.PT },
    { abi: splitterAbi, name: 'getYT', result: CLICK.YT },
    { abi: launcherAbi, name: 'userGenesisData', result: [0n, false, true] },
    { abi: launcherAbi, name: 'totalNormalFunds', result: 100n * E18 },
    { abi: launcherAbi, name: 'auxiliaryLiquidities', result: [0n, 0n, 0n] },
    { abi: launcherAbi, name: 'bootstrapResidualClaims', result: [0n, 0n, 0n, 0n] },
    { abi: launcherAbi, name: 'totalNormalClaimableYT', result: 0n },
    { abi: launcherAbi, name: 'normalYTClaimed', result: true },
    { abi: launcherAbi, name: 'normalFeeStates', result: [0n, 0n] },
    { abi: launcherAbi, name: 'userNormalFeeClaims', result: [0n, 0n] },
    {
      abi: splitterAbi,
      name: 'splitInfos',
      result: [
        CLICK.PT,
        CLICK.YT,
        CLICK.POL,
        CLICK.MEME,
        CLICK.UASSET,
        0n,
        0n,
        100n * E18,
        0n,
        0n,
        true,
      ],
    },
    { abi: hookAbi, name: 'liquidityTokenOf', result: CLICK.LP },
    { abi: erc20ReadAbi, name: 'balanceOf', result: E18 },
    { abi: erc20ReadAbi, name: 'totalSupply', result: 1000n * E18 },
    { abi: erc20ReadAbi, name: 'decimals', result: 18 },
    { abi: swapRouterAbi, name: 'quoteExactAmountsForLiquidity', result: [2n * E18, 4n * E18] },
    { abi: splitterAbi, name: 'previewPTToUAsset', result: 5n * E18 },
    { abi: splitterAbi, name: 'previewRedeemYTUAsset', result: E18 },
  ];
  for (const [name, route] of Object.entries(overrides)) {
    if (!route) continue;
    const index = routes.findIndex((r) => r.name === name);
    if (index >= 0) routes[index] = route;
    else routes.push(route);
  }
  return routes;
}
