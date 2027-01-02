import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc9/GovernanceCycleIncentivizerUpgradeable.json';

export const incentivizerAbi = abiJson as unknown as Abi;
