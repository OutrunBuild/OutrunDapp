import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc9/MemeverseSwapRouter.json';

export const swapRouterAbi = abiJson as unknown as Abi;
