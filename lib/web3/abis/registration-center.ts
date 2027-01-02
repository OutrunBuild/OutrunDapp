import type { Abi } from 'viem';
import abiJson from '../../../contracts/abi/v1-rc9/MemeverseRegistrationCenterUpgradeable.json';

export const registrationCenterAbi = abiJson as unknown as Abi;
