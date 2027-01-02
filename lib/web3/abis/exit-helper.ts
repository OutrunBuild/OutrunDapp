import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc9/MemeverseExitHelper.json';

export const exitHelperAbi = abiJson as unknown as Abi;
