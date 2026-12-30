import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc8/OutrunPSMUpgradeable.json';

export const psmAbi = abiJson as unknown as Abi;
