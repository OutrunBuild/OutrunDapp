import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc8/GovernanceCycleIncentivizerUpgradeable.json';

export const incentivizerAbi = abiJson as unknown as Abi;
