// The retry server action broadcasts with the deployer's key — its fail-closed branches and
// exposure guards are the security surface, pinned here against a synthetic source receipt.
// The viem wallet client is mocked (no network); the byte plumbing is pinned in
// tests/unit/web3/lz-packet.test.ts.
import { encodeAbiParameters } from 'viem';
import { baseSepolia, bscTestnet } from 'viem/chains';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { retryStuckRegistrationDelivery } from '../../../lib/data/registration-retry';
import { PACKET_SENT_TOPIC } from '../../../lib/web3/lz-packet';

const mocks = vi.hoisted(() => ({
  getPublicClient: vi.fn(),
  getChainConfig: vi.fn(),
  quoteHubRegistrationFanOutFee: vi.fn(),
  createWalletClient: vi.fn(),
}));

vi.mock('@/lib/web3/public-client', () => ({ getPublicClient: mocks.getPublicClient }));
vi.mock('@/lib/web3/chains', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/web3/chains')>();
  return { ...actual, getChainConfig: mocks.getChainConfig };
});
vi.mock('@/lib/data/hub-registration-reads', () => ({
  quoteHubRegistrationFanOutFee: mocks.quoteHubRegistrationFanOutFee,
}));
vi.mock('viem', async (importOriginal) => {
  const actual = await importOriginal<typeof import('viem')>();
  return { ...actual, createWalletClient: mocks.createWalletClient };
});

const CENTER = '0xA8101c6D52479f9B73A7b806fCeCAD0D07975046';
const REGISTRAR = '0xE93aaaDE7fA070e87126C2db319C0A20762C9601';
const STRANGER = '0x1111111111111111111111111111111111111111';
const ULN = '0x00000000000000000000000000000000000fab1e';
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const HUB_FEE = '8000000000000000';
const SOURCE_HASH = '0x' + 'ab'.repeat(32);
const HASH_MISSING = '0x' + '01'.repeat(32);
const HASH_REVERTED = '0x' + '02'.repeat(32);
const HASH_NO_PACKET = '0x' + '03'.repeat(32);
const HASH_REJECT = '0x' + '04'.repeat(32);
const HASH_WALK = '0x' + '05'.repeat(32);
const HASH_REQUOTE = '0x' + '06'.repeat(32);
const HASH_UNKNOWN_EID = '0x' + '07'.repeat(32);
const HASH_NO_LIBRARY = '0x' + '08'.repeat(32);

const PARAM_TUPLE = [
  {
    type: 'tuple',
    components: [
      { type: 'string' },
      { type: 'string' },
      { type: 'string' },
      { type: 'string' },
      { type: 'string[]' },
      { type: 'uint256' },
      { type: 'uint32[]' },
      { type: 'address' },
      { type: 'bool' },
    ],
  },
] as const;

function pad32(hex: string): string {
  return hex.replace(/^0x/, '').padStart(64, '0');
}

function packetSentLog(opts: {
  nonce: number;
  srcEid: number;
  dstEid: number;
  sender: string;
  receiver: string;
}): { topics: string[]; data: string } {
  const header =
    '0x' +
    '00' +
    opts.nonce.toString(16).padStart(16, '0') +
    opts.srcEid.toString(16).padStart(8, '0') +
    pad32(opts.sender) +
    opts.dstEid.toString(16).padStart(8, '0') +
    pad32(opts.receiver);
  const guid = '0x' + pad32(String(opts.nonce)); // 32 bytes, like the real EndpointV2 guid
  const message = encodeAbiParameters(PARAM_TUPLE, [
    ['Moon Verse', 'MOON', 'urn:outrun:verse:MOON', 'probe', [], 2n, [84532], CENTER, true],
  ]);
  const payload = '0x' + header.slice(2) + guid.slice(2) + message.slice(2);
  const data =
    '0x' + pad32('0x20') + pad32(((payload.length - 2) / 2).toString(16)) + payload.slice(2);
  return { topics: [PACKET_SENT_TOPIC], data };
}

function chainConfig(chainId: number, viemChain: typeof bscTestnet | typeof baseSepolia) {
  return {
    status: 'ok' as const,
    config: {
      chainId,
      viemChain,
      layerZeroEid: chainId === 97 ? 40102 : chainId === 84532 ? 40245 : 40231,
      rpc: { primary: 'http://localhost:1', fallback: 'http://localhost:2' },
      contracts: {
        status: 'deployed' as const,
        addresses: {
          ...(chainId === 97 ? { MemeverseRegistrationCenter: CENTER } : {}),
          ...(chainId !== 97 ? { MemeverseRegistrarOmnichain: REGISTRAR } : {}),
        },
      },
    },
  };
}

const wallet = {
  writeContract: vi.fn(async (..._args: unknown[]) => '0x' + 'ab'.repeat(32)),
  sendTransaction: vi.fn(async (..._args: unknown[]) => '0x' + 'cd'.repeat(32)),
};

let sourceClient: Record<string, ReturnType<typeof vi.fn>>;
let dstBaseClient: Record<string, ReturnType<typeof vi.fn>>;
let dstHubClient: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  process.env.RELAY_PRIVATE_KEY = '0x' + '11'.repeat(32);
  // 97 is both a possible source (receipt reads) and destination (library reads) — one client
  // carries every method; same for the spokes.
  sourceClient = {
    getTransactionReceipt: vi.fn(),
    readContract: vi.fn(async () => [ULN, 0n]),
    waitForTransactionReceipt: vi.fn(),
  };
  dstBaseClient = {
    getTransactionReceipt: vi.fn(),
    readContract: vi.fn(async () => [ULN, 0n]),
    waitForTransactionReceipt: vi.fn(),
  };
  dstHubClient = sourceClient;
  mocks.getPublicClient.mockImplementation((chainId: number) =>
    chainId === 97 ? dstHubClient : chainId === 84532 || chainId === 421614 ? dstBaseClient : null,
  );
  mocks.getChainConfig.mockImplementation((chainId: number) => {
    if (chainId === 97) return chainConfig(97, bscTestnet);
    if (chainId === 84532) return chainConfig(84532, baseSepolia);
    if (chainId === 421614) return chainConfig(421614, baseSepolia);
    return { status: 'not-configured' };
  });
  mocks.createWalletClient.mockReturnValue(wallet);
  mocks.quoteHubRegistrationFanOutFee.mockResolvedValue(HUB_FEE);
});

afterEach(() => {
  delete process.env.RELAY_PRIVATE_KEY;
  vi.clearAllMocks();
});

describe('retryStuckRegistrationDelivery', () => {
  it('returns null and never broadcasts without RELAY_PRIVATE_KEY', async () => {
    delete process.env.RELAY_PRIVATE_KEY;
    const result = await retryStuckRegistrationDelivery(97, SOURCE_HASH);
    expect(result).toBeNull();
    expect(mocks.createWalletClient).not.toHaveBeenCalled();
  });

  it('treats a malformed key as not configured instead of throwing', async () => {
    process.env.RELAY_PRIVATE_KEY = 'not-a-valid-key';
    const result = await retryStuckRegistrationDelivery(97, SOURCE_HASH);
    expect(result).toBeNull();
    expect(mocks.createWalletClient).not.toHaveBeenCalled();
  });

  it('reports a missing, reverted or packet-less source transaction', async () => {
    sourceClient.getTransactionReceipt.mockRejectedValue(new Error('not found'));
    const missing = await retryStuckRegistrationDelivery(97, HASH_MISSING);
    expect(missing?.errors[0]).toBe('source transaction not found');

    sourceClient.getTransactionReceipt.mockResolvedValue({ status: '0x0', logs: [] });
    const reverted = await retryStuckRegistrationDelivery(97, HASH_REVERTED);
    expect(reverted?.errors[0]).toBe('source transaction reverted');

    sourceClient.getTransactionReceipt.mockResolvedValue({ status: 'success', logs: [] });
    const noPacket = await retryStuckRegistrationDelivery(97, HASH_NO_PACKET);
    expect(noPacket?.errors[0]).toBe('no LayerZero packet in the source transaction');
  });

  it('rejects a packet whose sender/receiver is not an Outrun registration OApp', async () => {
    sourceClient.getTransactionReceipt.mockResolvedValue({
      status: 'success',
      logs: [
        packetSentLog({
          nonce: 1,
          srcEid: 40102,
          dstEid: 40245,
          sender: STRANGER,
          receiver: REGISTRAR,
        }),
      ],
    });
    const result = await retryStuckRegistrationDelivery(97, HASH_REJECT);
    expect(result?.relayed).toBe(0);
    expect(result?.errors[0]).toContain('not an Outrun registration OApp');
    expect(wallet.writeContract).not.toHaveBeenCalled();
    expect(wallet.sendTransaction).not.toHaveBeenCalled();
  });
  it('rate-limits a repeated call for the same source transaction', async () => {
    sourceClient.getTransactionReceipt.mockResolvedValue({
      status: 'success',
      logs: [
        packetSentLog({
          nonce: 1,
          srcEid: 40102,
          dstEid: 40245,
          sender: CENTER,
          receiver: REGISTRAR,
        }),
      ],
    });
    const first = await retryStuckRegistrationDelivery(97, SOURCE_HASH);
    expect(first?.ok).toBe(true);
    const second = await retryStuckRegistrationDelivery(97, SOURCE_HASH);
    expect(second?.ok).toBe(false);
    expect(second?.errors[0]).toContain('cooldown');
  });

  it('walks a hub-to-spoke packet through verify, commit and lzReceive with no value', async () => {
    dstHubClient.getTransactionReceipt.mockResolvedValue({
      status: 'success',
      logs: [
        packetSentLog({
          nonce: 3,
          srcEid: 40102,
          dstEid: 40245,
          sender: CENTER,
          receiver: REGISTRAR,
        }),
      ],
    });
    const result = await retryStuckRegistrationDelivery(97, HASH_WALK);
    expect(result).toEqual({ ok: true, relayed: 1, errors: [] });
    expect(wallet.writeContract).toHaveBeenCalledTimes(2);
    const verifyCall = wallet.writeContract.mock.calls[0]![0] as {
      functionName: string;
      address: string;
    };
    expect(verifyCall.functionName).toBe('verify');
    expect(verifyCall.address).toBe(ULN);
    const commitCall = wallet.writeContract.mock.calls[1]![0] as { functionName: string };
    expect(commitCall.functionName).toBe('commitVerification');
    expect(wallet.sendTransaction).toHaveBeenCalledTimes(1);
    const lzCall = wallet.sendTransaction.mock.calls[0]![0] as { value: bigint };
    expect(lzCall.value).toBe(0n);
  });

  it('re-quotes the hub fan-out and carries it with headroom on the back-to-hub leg', async () => {
    dstBaseClient.getTransactionReceipt.mockResolvedValue({
      status: 'success',
      logs: [
        packetSentLog({
          nonce: 5,
          srcEid: 40245,
          dstEid: 40102,
          sender: REGISTRAR,
          receiver: CENTER,
        }),
      ],
    });
    const result = await retryStuckRegistrationDelivery(84532, HASH_REQUOTE);
    expect(result?.errors).toEqual([]);
    expect(result?.ok).toBe(true);
    expect(mocks.quoteHubRegistrationFanOutFee).toHaveBeenCalledTimes(1);
    expect(wallet.sendTransaction).toHaveBeenCalledTimes(1);
    const call = wallet.sendTransaction.mock.calls[0]![0] as { value: bigint };
    expect(call.value).toBe(8800000000000000n); // 8e15 x 1.1
  });

  it('reports per-packet errors for an unknown destination eid and a missing receive library', async () => {
    sourceClient.getTransactionReceipt.mockResolvedValue({
      status: 'success',
      logs: [
        packetSentLog({
          nonce: 9,
          srcEid: 40102,
          dstEid: 999,
          sender: CENTER,
          receiver: REGISTRAR,
        }),
      ],
    });
    const unknownEid = await retryStuckRegistrationDelivery(97, HASH_UNKNOWN_EID);
    expect(unknownEid?.relayed).toBe(0);
    expect(unknownEid?.errors[0]).toContain('unsupported destination eid 999');

    dstBaseClient.readContract.mockResolvedValue([ZERO_ADDRESS, 0n]);
    sourceClient.getTransactionReceipt.mockResolvedValue({
      status: 'success',
      logs: [
        packetSentLog({
          nonce: 11,
          srcEid: 40102,
          dstEid: 40245,
          sender: CENTER,
          receiver: REGISTRAR,
        }),
      ],
    });
    const noLibrary = await retryStuckRegistrationDelivery(97, HASH_NO_LIBRARY);
    expect(noLibrary?.relayed).toBe(0);
    expect(noLibrary?.errors[0]).toContain('no receive library configured');
  });
});
