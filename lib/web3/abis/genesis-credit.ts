import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc8/GenesisCredit.json';

export const genesisCreditAbi = abiJson as unknown as Abi;
