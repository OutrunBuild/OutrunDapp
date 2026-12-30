import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc8/MemeverseLauncherUpgradeable.json';

export const launcherAbi = abiJson as unknown as Abi;
