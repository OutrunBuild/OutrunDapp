import { getWallets } from '@wallet-standard/app';

export type PhantomAccount = {
  address: string;
  publicKey?: Uint8Array;
  chains?: readonly string[];
  features?: readonly string[];
  label?: string;
};

type ConnectFeature = {
  connect: (input?: unknown) => Promise<unknown> | unknown;
  version?: string;
};

type SignMessageFeature = {
  signMessage: (input: {
    message: Uint8Array;
    account: PhantomAccount;
  }) => Promise<unknown> | unknown;
  version?: string;
};

export type PhantomWallet = {
  name: string;
  version?: string;
  icon?: string;
  chains: readonly string[];
  accounts: readonly PhantomAccount[];
  features: Record<string, unknown>;
};

function hasFeatureMethod(features: unknown, feature: string, method: string): boolean {
  if (features === null || typeof features !== 'object') return false;
  const value = (features as Record<string, unknown>)[feature];
  if (value === null || typeof value !== 'object') return false;
  return typeof (value as Record<string, unknown>)[method] === 'function';
}

export function isPhantomWallet(value: unknown): value is PhantomWallet {
  if (value === null || typeof value !== 'object') return false;
  const wallet = value as {
    name?: unknown;
    chains?: unknown;
    accounts?: unknown;
    features?: unknown;
  };
  if (wallet.name !== 'Phantom') return false;
  if (!Array.isArray(wallet.chains) || !Array.isArray(wallet.accounts)) return false;
  if (!wallet.chains.some((chain) => typeof chain === 'string' && chain.startsWith('solana:'))) {
    return false;
  }
  if (!hasFeatureMethod(wallet.features, 'standard:connect', 'connect')) return false;
  if (!hasFeatureMethod(wallet.features, 'solana:signMessage', 'signMessage')) return false;
  return true;
}

export function findPhantomWallet(wallets: readonly unknown[]): PhantomWallet | null {
  for (const wallet of wallets) {
    if (isPhantomWallet(wallet)) return wallet;
  }
  return null;
}

export interface DiscoverPhantomOptions {
  timeoutMs?: number;
  wait?: (ms: number) => Promise<void>;
}

/**
 * Wallet Standard discovery through the official app registry: reuse an already-registered
 * Phantom wallet, otherwise subscribe to `register` until Phantom appears or the timeout fires.
 */
export async function discoverPhantomWallet(
  options: DiscoverPhantomOptions = {},
): Promise<PhantomWallet | null> {
  if (typeof window === 'undefined') return null;
  const timeoutMs = options.timeoutMs ?? 120;
  const wait =
    options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const api = getWallets();
  const existing = findPhantomWallet(api.get());
  if (existing !== null) return existing;
  return await new Promise<PhantomWallet | null>((resolve) => {
    let settled = false;
    let off: (() => void) | null = null;
    const finish = (wallet: PhantomWallet | null): void => {
      if (settled) return;
      settled = true;
      try {
        off?.();
      } catch {
        // Ignore unsubscription failures from third-party registry shims.
      }
      resolve(wallet);
    };
    off = api.on('register', (...registered) => {
      const phantom = findPhantomWallet(registered);
      if (phantom !== null) finish(phantom);
    });
    const lateExisting = findPhantomWallet(api.get());
    if (lateExisting !== null) {
      finish(lateExisting);
      return;
    }
    void wait(timeoutMs).then(() => finish(null));
  });
}

export async function connectPhantomWallet(wallet: PhantomWallet): Promise<PhantomAccount> {
  const connectFeature = wallet.features['standard:connect'] as ConnectFeature | undefined;
  if (connectFeature === undefined || typeof connectFeature.connect !== 'function') {
    throw new Error('phantom-connect-unavailable');
  }
  const result = (await connectFeature.connect()) as
    { accounts?: readonly PhantomAccount[] } | undefined;
  const accounts = result?.accounts ?? [];
  if (accounts.length === 0) throw new Error('phantom-not-connected');
  return accounts[0]!;
}

export async function signPhantomMessage(
  wallet: PhantomWallet,
  account: PhantomAccount,
  message: string,
): Promise<`0x${string}`> {
  const feature = wallet.features['solana:signMessage'] as SignMessageFeature | undefined;
  if (feature === undefined || typeof feature.signMessage !== 'function') {
    throw new Error('phantom-sign-message-unavailable');
  }
  const result = await feature.signMessage({
    message: new TextEncoder().encode(message),
    account,
  });
  const outputs = Array.isArray(result) ? result : [result];
  const first = outputs[0] as { signature?: unknown } | undefined;
  const signature = first?.signature;
  if (!(signature instanceof Uint8Array) || signature.length !== 64) {
    throw new Error('phantom-invalid-signature');
  }
  const hex = Array.from(signature, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `0x${hex}`;
}
