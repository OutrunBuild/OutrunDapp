import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc9/POLendUpgradeable.json';

export const polendAbi = abiJson as unknown as Abi;
