import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc9/Faucet.json';

export const faucetAbi = abiJson as unknown as Abi;
