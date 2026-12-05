// Semi-automatic real-wallet check.
//
// MetaMask ships a security sandbox (LavaMoat) that blocks automation from injecting into its own
// pages, so the wallet UI cannot be driven programmatically. This script instead:
//   1. starts Chromium with the real MetaMask extension loaded,
//   2. opens the site and leaves the window to the operator, who imports a wallet and clicks
//      Login on the page,
//   3. polls the page until an account is actually connected, then records the browser facts the
//      COOP decision needs and closes.
//
// Nothing depends on pressing Enter: the connected state is the trigger. The script gives up after
// a timeout and says so, rather than recording a half-done state as if it were the result.
//
// Usage: node scripts/manual-wallet-check.mjs <url> [--coop <value>] [--timeout-min <n>]
//   --coop same-origin-allow-popups   sends the header through a local reverse proxy
//   METAMASK_EXT                      unpacked extension directory (default /tmp/fp3-metamask/ext)
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(join(process.cwd(), 'package.json'));
const { chromium } = require('@playwright/test');

const target = process.argv[2] ?? 'https://localhost:4198/';
const coopIndex = process.argv.indexOf('--coop');
const coop = coopIndex === -1 ? null : process.argv[coopIndex + 1];
const timeoutIndex = process.argv.indexOf('--timeout-min');
const timeoutMin = timeoutIndex === -1 ? 10 : Number(process.argv[timeoutIndex + 1]);
const EXT = process.env.METAMASK_EXT ?? '/tmp/fp3-metamask/ext';

if (!existsSync(EXT)) {
  console.error(`MetaMask extension not found at ${EXT}. Set METAMASK_EXT to the unpacked build.`);
  process.exit(1);
}

// The app ships no COOP header, so a local proxy adds one when the flag is used.
let proxy;
let pageUrl = target;
if (coop) {
  const upstream = new URL(target);
  proxy = createServer((req, res) => {
    const proxied = httpRequest(
      {
        hostname: upstream.hostname,
        port: upstream.port,
        path: req.url ?? '/',
        method: req.method,
        headers: { ...req.headers, host: upstream.host },
        rejectUnauthorized: false,
      },
      (up) => {
        res.writeHead(up.statusCode ?? 502, { ...up.headers, 'cross-origin-opener-policy': coop });
        up.pipe(res);
      },
    );
    proxied.on('error', () => res.writeHead(502).end());
    req.pipe(proxied);
  });
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  pageUrl = `http://127.0.0.1:${proxy.address().port}/`;
}

// A profile from an earlier run keeps the imported wallet: pass --profile <dir> to reuse it.
const profileIndex = process.argv.indexOf('--profile');
const profile =
  profileIndex === -1 ? mkdtempSync(join(tmpdir(), 'mm-manual-')) : process.argv[profileIndex + 1];
const context = await chromium.launchPersistentContext(profile, {
  headless: false,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-sandbox'],
  executablePath: `${process.env.HOME}/.agent-browser/browsers/chrome-153.0.8010.52/chrome`,
  ignoreHTTPSErrors: true,
});

let [worker] = context.serviceWorkers();
if (!worker)
  worker = await context.waitForEvent('serviceworker', { timeout: 30000 }).catch(() => null);
console.log(`MetaMask: ${worker ? new URL(worker.url()).host : 'NOT LOADED'}`);
console.log(`COOP: ${coop ?? '(none — the app sets none)'}`);
console.log(`\nWindow opened at ${pageUrl}\n`);
console.log('Steps:');
console.log('  1. MetaMask icon -> import the test wallet (test test ... junk) and set a password');
console.log('  2. On the page, click Login (top right), choose MetaMask, approve the connection');
console.log(
  '  3. Leave it connected — this script records by itself once an account is connected.\n',
);

const page = context.pages()[0] ?? (await context.newPage());
await page
  .goto(pageUrl, { waitUntil: 'domcontentloaded', ignoreHTTPSErrors: true })
  .catch((error) => console.log(`navigation: ${String(error).slice(0, 100)}`));

const deadline = Date.now() + timeoutMin * 60_000;
let connected = false;
while (Date.now() < deadline) {
  const state = await page
    .evaluate(() => {
      const text = document.body.innerText;
      const provider = typeof window.ethereum !== 'undefined';
      // Connection is only real when the page has something to show for it: the header renders a
      // truncated address AND the account cookie is written. "Login is gone" is not enough — the
      // header has not rendered at all during the first frames after load.
      const addressShown = /0x[0-9a-fA-F]{2,6}(\.\.\.|…)[0-9a-fA-F]{2,6}/.test(text);
      const accountCookie = document.cookie.includes('outrun_account=');
      return { provider, addressShown, accountCookie, hasLogin: /\bLogin\b/.test(text) };
    })
    .catch(() => null);
  if (state?.provider && state.addressShown && state.accountCookie) {
    connected = true;
    // The account cookie and the header are written a beat apart; read the facts only after the
    // page has settled, otherwise the record shows the pre-connection frame.
    await page.waitForTimeout(2500);
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 3000));
}

if (!connected) {
  // Do NOT close the browser on a timeout: the operator is mid-flow. Report and keep the window
  // open so the wallet import is not thrown away.
  console.log(`\n--- not connected after ${timeoutMin} min. The window is LEFT OPEN.`);
  console.log(
    '    Finish the connection in the window, then run this again with the same --profile,',
  );
  console.log('    or press Ctrl-C here and close the window yourself.');
  await new Promise(() => {});
}

const facts = await page
  .evaluate(() => ({
    url: location.pathname,
    frames: window.length,
    hasProvider: typeof window.ethereum !== 'undefined',
    isMetaMask: Boolean(window.ethereum?.isMetaMask),
    openerIsNull: window.opener === null,
    isSecureContext: window.isSecureContext,
    cookies: document.cookie.split('; ').filter((c) => c.startsWith('OUTRUN_')),
    headerText: document.body.innerText.split('\n').slice(0, 3).join(' | ').slice(0, 160),
  }))
  .catch((error) => ({ error: String(error).slice(0, 100) }));

console.log(
  connected
    ? '\n--- CONNECTED: recorded facts'
    : `\n--- NOT CONNECTED within ${timeoutMin} min: recorded anyway`,
);
console.log(JSON.stringify(facts, null, 2));
await page.screenshot({ path: '/tmp/fp3-manual-wallet.png' }).catch(() => {});
console.log('screenshot: /tmp/fp3-manual-wallet.png');

// The window stays open until the operator closes it; a disconnected run keeps the profile usable.
console.log('\nThe browser stays open. Close the window when you are done.');
await context.waitForEvent('close', { timeout: 0 }).catch(() => {});
proxy?.close();
