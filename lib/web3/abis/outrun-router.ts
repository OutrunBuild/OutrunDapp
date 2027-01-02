import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc9/OutrunRouter.json';

export const outrunRouterAbi = abiJson as unknown as Abi;
