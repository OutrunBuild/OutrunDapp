// Fails early, with an actionable message, when `pnpm dev` is about to start without the local
// HTTPS certificate. Next reports the missing file as an unhandled rejection with a bare ENOENT,
// which says nothing about how to fix it.
import { existsSync } from 'node:fs';

const files = ['.certs/localhost.pem', '.certs/localhost-key.pem'];
const missing = files.filter((file) => !existsSync(file));

if (missing.length > 0) {
  console.error(`\nLocal HTTPS certificate missing: ${missing.join(', ')}\n`);
  console.error('Generate it once with:\n');
  console.error('  bash scripts/make-dev-certs.sh\n');
  console.error('Or run the plain-HTTP server instead (Chromium only — Safari will not keep the');
  console.error('`secure` cookies on http://localhost):\n');
  console.error('  pnpm dev:http\n');
  process.exit(1);
}
