import 'server-only';

import { hasEnvironmentCapability } from '@/lib/web3/environment';

import {
  airdropErrorJson,
  airdropJsonResponse,
  enforceAirdropRateLimit,
  readAirdropJsonBody,
  resolveAirdropCallerKey,
  resolveAirdropRequestId,
} from './route';

export interface AirdropRouteContext {
  requestId: string;
  clientIp: string;
}

function airdropUnavailable(): Response {
  return Response.json({ error: 'NOT_FOUND' }, { status: 404 });
}

export async function handleAirdropGet(
  request: Request,
  handler: (ctx: AirdropRouteContext) => Promise<unknown>,
): Promise<Response> {
  if (!hasEnvironmentCapability('airdrop')) return airdropUnavailable();
  const requestId = resolveAirdropRequestId(request);
  try {
    await enforceAirdropRateLimit(request, { isWrite: false, requestId });
    const clientIp = resolveAirdropCallerKey(request);
    return airdropJsonResponse(await handler({ requestId, clientIp }), 200, {}, requestId);
  } catch (error) {
    return airdropErrorJson(error, requestId);
  }
}

export async function handleAirdropParamGet<P>(
  request: Request,
  params: Promise<P>,
  select: (params: P) => string,
  handler: (value: string, ctx: AirdropRouteContext) => Promise<unknown>,
): Promise<Response> {
  if (!hasEnvironmentCapability('airdrop')) return airdropUnavailable();
  const requestId = resolveAirdropRequestId(request);
  try {
    const value = select(await params);
    await enforceAirdropRateLimit(request, { isWrite: false, requestId });
    const clientIp = resolveAirdropCallerKey(request);
    return airdropJsonResponse(await handler(value, { requestId, clientIp }), 200, {}, requestId);
  } catch (error) {
    return airdropErrorJson(error, requestId);
  }
}

export async function handleAirdropPost(
  request: Request,
  handler: (body: unknown, ctx: AirdropRouteContext) => Promise<unknown>,
): Promise<Response> {
  if (!hasEnvironmentCapability('airdrop')) return airdropUnavailable();
  const requestId = resolveAirdropRequestId(request);
  try {
    await enforceAirdropRateLimit(request, { isWrite: true, requestId });
    const body = await readAirdropJsonBody(request, requestId);
    const clientIp = resolveAirdropCallerKey(request);
    return airdropJsonResponse(await handler(body, { requestId, clientIp }), 200, {}, requestId);
  } catch (error) {
    return airdropErrorJson(error, requestId);
  }
}
