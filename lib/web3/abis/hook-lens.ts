import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc8/MemeverseUniswapHookLens.json';

export const hookLensAbi = abiJson as unknown as Abi;
