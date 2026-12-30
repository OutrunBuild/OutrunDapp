import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc8/MemecoinYieldVault.json';

export const yieldVaultAbi = abiJson as unknown as Abi;
