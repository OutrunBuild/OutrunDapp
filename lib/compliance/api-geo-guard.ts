import { API_GEO_FALLBACK_CSP, evaluateGeoAccess } from './geo-policy';

const GEO_CONFIG_ERROR_LOG =
  '[compliance] COMPLIANCE_GEO_BLOCK_ENABLED=true requires COMPLIANCE_GEO_HEADER_SOURCE=cloudflare|vercel';

/**
 * Route-handler entry guard: API routes stay out of proxy.ts's matcher (Next.js buffers proxy
 * request bodies up to 10MB, which would undermine bounded streaming routes such as the logo
 * upload relay), so every exported API handler calls this first.
 */
export function checkApiGeoBlock(request: Request): Response | null {
  const pathname = new URL(request.url).pathname;
  const geo = evaluateGeoAccess({ headers: request.headers, pathname, isApi: true });
  if (geo.decision === 'allow') return null;
  const headers = {
    'Cache-Control': 'no-store',
    'Content-Security-Policy': API_GEO_FALLBACK_CSP,
  };
  if (geo.decision === 'block') {
    return Response.json({ error: 'restricted_jurisdiction' }, { status: 451, headers });
  }
  console.error(GEO_CONFIG_ERROR_LOG);
  return Response.json({ error: 'compliance_config_error' }, { status: 503, headers });
}
