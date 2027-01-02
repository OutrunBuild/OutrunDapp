import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc9/Kernel.json';

export const kernelAbi = abiJson as unknown as Abi;
