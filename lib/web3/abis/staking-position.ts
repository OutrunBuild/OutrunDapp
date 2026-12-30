import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc8/OutrunStakingPositionUpgradeable.json';

export const stakingPositionAbi = abiJson as unknown as Abi;
