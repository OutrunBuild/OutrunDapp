import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc9/OmnichainMemecoinStakerUpgradeable.json';

export const stakerAbi = abiJson as unknown as Abi;
