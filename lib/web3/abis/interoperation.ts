import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc9/MemeverseOmnichainInteroperation.json';

export const interoperationAbi = abiJson as unknown as Abi;
