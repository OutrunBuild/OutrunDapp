import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc9/MockUSDC.json';

export const erc20ReadAbi = abiJson as unknown as Abi;
