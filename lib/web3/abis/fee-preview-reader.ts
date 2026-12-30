import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc8/MemeverseFeePreviewReader.json';

export const feePreviewReaderAbi = abiJson as unknown as Abi;
