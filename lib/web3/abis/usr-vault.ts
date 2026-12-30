import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc8/OutrunUSRVaultUpgradeable.json';

export const usrVaultAbi = abiJson as unknown as Abi;
