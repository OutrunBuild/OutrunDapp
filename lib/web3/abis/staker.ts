import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc8/OmnichainMemecoinStakerUpgradeable.json';

export const stakerAbi = abiJson as unknown as Abi;
