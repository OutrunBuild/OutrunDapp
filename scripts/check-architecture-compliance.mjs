#!/usr/bin/env node
// check-architecture-compliance.mjs -- implemented checks: the version/runtime allowlist, the
// workspace contract and engines (v0/create-next-app exports reuse this checker).
// Directory layout and the RSC/Client boundary are advisory extension points (not scanned here);
// deferred advisories are printed so missing app code is not misreported as a pass.
// 4) click-path budget (docs/engineering/performance.md): every write dialog must resolve its verse session
// through the shared prefetch cache; importing the raw resolver in a component is where the
// per-click verse-tuple read came from, so it is rejected here instead of found by hand later.
// 6) Privy SDK boundary (lib/web3/README.md · 无 App ID 退化): components in the provider-less
// tree import @privy-io only where that tree's behaviour is named in PRIVY_ALLOWED — the seam
// for the hooks that warn, the provider shell, the mount-gated hooks and the silent state reads.
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { exit } from 'node:process';
import { scanServerBundle } from './check-server-bundle.mjs';
import { stripCommentsBlankingBlocks } from './strip-comments.mjs';

const problems = [];
const deferred = [];

// 1) version allowlist (exact versions; caret/ranges forbidden)
// typescript allows two forms: a direct pin to npm:@typescript/typescript6@6.0.2,
// or the dual-compiler bridge link:./vendor/typescript-bridge (Next useTypeScriptCli
// requires bin/tsc inside the typescript package; bridge package @typescript/typescript6@6.0.2 (its @typescript/old pinned to typescript 6.0.3) / CLI=TS7.1.2).
const ALLOWLIST = {
  devDependencies: {
    typescript7: '7.1.2', // alias: npm:typescript@7.1.2
    vitest: '5.1.2',
    vite: '8.4.4',
    prettier: '3.10.3',
    '@types/node': '26.6.12',
    '@playwright/test': '1.66.1',
    '@axe-core/playwright': '4.14.1',
    '@tailwindcss/postcss': '4.3.5',
    '@testing-library/dom': '10.4.2',
    '@testing-library/react': '16.3.3',
    '@types/react': '19.3.4',
    '@types/react-dom': '19.3.0',
    eslint: '10.17.0',
    jsdom: '31.3.0',
    postcss: '8.5.35',
    tailwindcss: '4.3.5',
    'typescript-eslint': '8.76.0',
    // web3 indexing CLIs
    '@graphprotocol/graph-cli': '0.98.1',
    // subgraph mapping unit tests (matchstick runner + its AS assert library, versions paired)
    'matchstick-as': '0.6.0',
    // pg type definitions (paired exactly with pg)
    '@types/pg': '8.23.1',
  },
  dependencies: {
    zod: '4.6.7',
    next: '16.5.3',
    react: '19.3.1',
    'react-dom': '19.3.1',
    'lucide-react': '1.94.0',
    '@tanstack/react-query': '5.108.8',
    // shadcn/ui ecosystem runtime pieces (dependencies of the component system)
    '@base-ui/react': '1.10.0',
    'class-variance-authority': '0.7.1',
    cn: '0.5.2',
    'tw-animate-css': '1.5.0',
    'lightweight-charts': '5.4.0',
    // logo crop station (Launch form): headless interactive crop, no styling opinions of its own
    'react-easy-crop': '6.2.5',
    // token-logo upload relay (app/api/upload/logo): AWS SigV4 signer for the R2 PutObject call,
    // no aws-sdk client tree; aws4fetch alone (~65KB) signs and dispatches one fetch
    aws4fetch: '1.0.20',
    // web3 runtime (viem 2.58.14 satisfies @privy-io/wagmi 4.0.20 peer ^2.57.8)
    wagmi: '3.7.12',
    viem: '2.58.14',
    '@privy-io/react-auth': '3.53.1',
    '@privy-io/wagmi': '4.0.20',
    // Privy 3.53.1 resolves Solana modules from its ESM graph even without Privy Solana use;
    // Phantom is integrated directly through @wallet-standard/app
    '@solana-program/system': '0.10.0',
    '@solana-program/token': '0.9.0',
    '@solana/kit': '5.5.1',
    // monitoring SDK (docs/architecture.md §14): single egress via sanitize-event
    '@sentry/nextjs': '11.28.0',
    // Wallet Standard app registry (docs/architecture.md §9.3 /airdrop Phantom discovery)
    '@wallet-standard/app': '1.1.1',
    // ranked-verse read path (spec §7): read-only Postgres pool, no ORM
    pg: '8.23.1',
    // server-only marker: hard-fails a client-bundle import of the DB/metrics read path
    'server-only': '0.0.1',
  },
};
if (existsSync('package.json')) {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const tsActual = (pkg.devDependencies ?? {}).typescript;
  const tsBridge = tsActual === 'link:./vendor/typescript-bridge';
  if (!tsBridge) ALLOWLIST.devDependencies.typescript = '6.0.2'; // direct-pin form goes through the allowlist
  for (const [section, table] of Object.entries(ALLOWLIST)) {
    const deps = pkg[section] ?? {};
    for (const [name, expected] of Object.entries(table)) {
      const actual = deps[name];
      // npm: aliases (typescript7 / direct-pin typescript) encode the exact version after the
      // alias specifier; strip it so the pin check compares versions instead of substrings.
      const pinned = actual?.startsWith('npm:')
        ? actual.slice(actual.lastIndexOf('@') + 1)
        : actual;
      if (!actual)
        problems.push(`the version allowlist: ${section}.${name} missing (expected ${expected})`);
      else if (pinned !== expected)
        problems.push(
          `the version allowlist: ${section}.${name}=${actual} not pinned to ${expected}`,
        );
    }
    for (const name of Object.keys(deps)) {
      if (!table[name] && !(section === 'devDependencies' && name === 'typescript' && tsBridge))
        problems.push(
          `dependency outside the version allowlist: ${section}.${name} (not in the allowlist; requires an architecture change first)`,
        );
    }
  }
  // dual-compiler bridge contract (only when typescript is the link: bridge form)
  if (tsBridge) {
    try {
      const bridge = JSON.parse(readFileSync('vendor/typescript-bridge/package.json', 'utf8'));
      const bd = bridge.dependencies ?? {};
      if (bridge.version !== '6.0.3')
        problems.push(`bridge package version=${bridge.version} != 6.0.3`);
      if (bd['@typescript/typescript6'] !== 'npm:@typescript/typescript6@6.0.2')
        problems.push('bridge package API dependency is not @typescript/typescript6@6.0.2');
      if (bd.typescript7 !== 'npm:typescript@7.1.2')
        problems.push('bridge package CLI dependency is not typescript@7.1.2');
      if (bridge.bin?.tsc !== 'bin/tsc') problems.push('bridge package missing bin.tsc');
      const api = readFileSync('vendor/typescript-bridge/lib/typescript.js', 'utf8');
      if (!api.includes('@typescript/typescript6'))
        problems.push('bridge package API does not re-export TS6');
    } catch {
      problems.push(
        'bridge package vendor/typescript-bridge incomplete (package.json/lib/typescript.js)',
      );
    }
  }
  const e = pkg.engines ?? {};
  if (e.node !== '26.x') problems.push(`engines.node=${e.node} != 26.x`);
  if (e.pnpm !== '12.30.1') problems.push(`engines.pnpm=${e.pnpm} != 12.30.1`);
  if (pkg.packageManager !== 'pnpm@12.30.1')
    problems.push(`packageManager=${pkg.packageManager} != pnpm@12.30.1`);
} else problems.push('package.json missing');

// 2) workspace contract
if (existsSync('pnpm-workspace.yaml')) {
  const ws = readFileSync('pnpm-workspace.yaml', 'utf8');
  if (!/packages:\s*\n\s*-\s*'\.'/.test(ws) && !ws.includes("packages: ['.']"))
    problems.push("pnpm-workspace.yaml missing the root package (packages: ['.'])");
  if (!ws.includes("'@typescript/old': npm:typescript@6.0.3"))
    problems.push('pnpm-workspace.yaml missing override @typescript/old -> npm:typescript@6.0.3');
} else problems.push('pnpm-workspace.yaml missing');
if (existsSync('.node-version')) {
  const v = readFileSync('.node-version', 'utf8').trim();
  if (v !== '26.15.1') problems.push(`.node-version=${v} != 26.15.1`);
} else problems.push('.node-version missing');

// 3) directories and RSC/Client boundary
if (!existsSync('app')) {
  deferred.push(
    'RSC/Client boundary and directory layout advisory: app/ not created yet (deferred; check against docs/prototype/architecture-compliance.md when the v0 export lands)',
  );
} else {
  deferred.push(
    'app/ exists: this checker does not statically scan the RSC/Client import boundary; check 5 only scans the built client bundle for leaked server env names',
  );
}

// 4) click-path budget: components resolve write sessions only through write-session.ts
if (existsSync('components')) {
  // the cache that wraps the definition layer (lib/web3/execution-reads.ts)
  const ALLOWED = new Set(['components/global/write-session.ts']);
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return walk(path);
      return /\.(?:tsx?|js)$/.test(entry.name) ? [path] : [];
    });
  for (const file of walk('components')) {
    if (ALLOWED.has(file)) continue;
    const source = readFileSync(file, 'utf8');
    if (source.includes('resolveVerseSession')) {
      problems.push(
        `${file}: resolves a verse session directly — use getVerseSession/prefetchVerseSession from components/global/write-session.ts (click-path budget)`,
      );
    }
  }

  // 6) Privy SDK boundary (lib/web3/README.md · 无 App ID 退化): without NEXT_PUBLIC_PRIVY_APP_ID the
  // provider shell never mounts PrivyProvider, so every @privy-io import is confined to the files
  // whose place in that tree is named here. The boundary is the import, not a list of hook names —
  // a name list let usePrivy, useExportWallet and @privy-io/wagmi through. Import-shaped on
  // purpose: a runtime test can only pin the consumers it knows, while an import allowlist keeps
  // the roster closed for new files.
  const PRIVY_ALLOWED = new Map([
    // Lazy wallet island: the only production entry point that mounts Privy/wagmi. It is
    // loaded by dynamic import after first paint (wallet-island-loader), so no SDK value
    // reaches the initial client chunk; its children may call SDK hooks directly.
    [
      'components/global/web3-wallet-island.tsx',
      'lazy wallet island leaf: PrivyProvider + Privy/Wagmi providers + restores + wallet UI (dynamic import only)',
    ],
    [
      'components/global/account-center-runtime.tsx',
      'real AccountCenter runtime and bridge, mounted inside the lazy wallet island only',
    ],
    [
      'lib/web3/wallet-provider-config.ts',
      'wallet island provider config factory (Privy/wagmi config), imported only by the island',
    ],
    ['components/global/login-session-restore.tsx', 'mounted inside the lazy wallet island only'],
    ['components/global/wallet-selector-dialog.tsx', 'mounted inside the lazy wallet island only'],
    ['components/global/account-menu.tsx', 'portaled inside the lazy wallet island when connected'],
    [
      'components/global/account-dialog.tsx',
      'opened from the connected account menu inside the island only',
    ],
    // State reads: the SDK context default answers under the island (and outside
    // PrivyProvider in tests, tests/unit/web3/privy-out-of-provider.test.ts).
    ['components/global/use-privy-availability.ts', 'island state read of Privy boot availability'],
  ]);
  // Any SDK specifier, sub-paths included: @privy-io/react-auth/hooks is a documented entry point.
  const PRIVY_SPECIFIER = `['"]@privy-io\\/[^'"]+['"]`;
  // Statement-anchored: an import inside a string literal is not an import. `[^}]` (not
  // `[\s\S]`) keeps the specifier list inside its own braces — a lazy cross-statement match
  // swallows every earlier import and never sees the name.
  const PRIVY_IMPORT = new RegExp(
    `(?:^|\\n)[ \\t]*import\\s+(?!type\\s)\\{([^}]*)\\}\\s*from\\s*${PRIVY_SPECIFIER}`,
    'g',
  );
  const PRIVY_DEFAULT_IMPORT = new RegExp(
    `(?:^|\\n)[ \\t]*import\\s+(?!type\\s)([\\w$]+(?:\\s*,\\s*\\{[^}]*\\})?)\\s*from\\s*${PRIVY_SPECIFIER}`,
  );
  const PRIVY_EXPORT = new RegExp(
    `(?:^|\\n)[ \\t]*export\\s+(?!type\\s)\\{([^}]*)\\}\\s*from\\s*${PRIVY_SPECIFIER}`,
    'g',
  );
  const PRIVY_WHOLESALE = new RegExp(
    `(?:^|\\n)[ \\t]*(import|export)\\s+(?!type\\s)\\*\\s*(?:as\\s+\\w+\\s*)?from\\s*${PRIVY_SPECIFIER}`,
  );
  // Any import() counts, `typeof import('…')` included: the same text in a value position loads the
  // module, so a type query names its type through an `import type` statement instead.
  const PRIVY_DYNAMIC_IMPORT = new RegExp(`\\bimport\\(\\s*${PRIVY_SPECIFIER}\\s*\\)`);
  // Erased at compile time, so a type-only statement may name the SDK from any file.
  const PRIVY_TYPE_ONLY = new RegExp(
    `(?:import|export)\\s+type\\s[^;]*?\\bfrom\\s*${PRIVY_SPECIFIER}`,
    'g',
  );
  const PRIVY_HINT =
    'route hooks through components/global/use-privy-wallet.ts, or name this file and its gate in PRIVY_ALLOWED (no-App-ID degradation)';
  const privyPackage = (statement) => statement.match(/@privy-io\/[\w./-]+/)[0];
  const privyNames = (list) =>
    list
      .split(',')
      .map((part) => part.trim().replace(/\s+as\s+\w+$/, ''))
      .filter(Boolean);
  // Every @privy-io import form in one stripped source, as { verb, pkg, names }.
  function privySdkImports(source) {
    const wholesale = PRIVY_WHOLESALE.exec(source);
    if (wholesale) {
      return [
        {
          verb: wholesale[1] === 'import' ? 'namespaces' : 're-exports wholesale',
          pkg: privyPackage(wholesale[0]),
          names: [],
        },
      ];
    }
    const defaultImport = PRIVY_DEFAULT_IMPORT.exec(source);
    if (defaultImport) {
      return [
        {
          verb: 'imports',
          pkg: privyPackage(defaultImport[0]),
          names: [defaultImport[1].replace(/\s+/g, ' ')],
        },
      ];
    }
    const found = [];
    for (const [verb, re] of [
      ['imports', PRIVY_IMPORT],
      ['re-exports', PRIVY_EXPORT],
    ]) {
      for (const match of source.matchAll(re)) {
        found.push({ verb, pkg: privyPackage(match[0]), names: privyNames(match[1]) });
      }
    }
    const dynamic = PRIVY_DYNAMIC_IMPORT.exec(source);
    if (dynamic) {
      found.push({ verb: 'dynamically imports', pkg: privyPackage(dynamic[0]), names: [] });
    }
    return found;
  }
  function privyProblems(file, imports) {
    return imports.flatMap(({ verb, pkg, names }) =>
      names.length
        ? names.map((name) => `${file}: ${verb} ${name} directly from ${pkg} — ${PRIVY_HINT}`)
        : [`${file}: ${verb} ${verb === 'dynamically imports' ? `'${pkg}'` : pkg} — ${PRIVY_HINT}`],
    );
  }
  // Fail closed: blank every form the classifiers know plus the type-only statements, and whatever
  // still names the SDK is an import shape this checker does not know (default together with
  // namespace, require(), a computed specifier). An unrecognised shape must not read as "no import".
  function unclassifiedPrivyReferences(source) {
    let residual = source;
    for (const { source: pattern } of [
      PRIVY_WHOLESALE,
      PRIVY_DEFAULT_IMPORT,
      PRIVY_IMPORT,
      PRIVY_EXPORT,
      PRIVY_DYNAMIC_IMPORT,
      PRIVY_TYPE_ONLY,
    ]) {
      residual = residual.replace(new RegExp(pattern, 'g'), (match) =>
        match.replace(/[^\n]/g, ' '),
      );
    }
    return [...residual.matchAll(/@privy-io\/[\w./-]*/g)].map((match) => match[0]);
  }
  let privyScanned = 0;
  const privyImporters = new Set();
  for (const root of ['components', 'app', 'lib']) {
    if (!existsSync(root)) continue;
    for (const file of walk(root)) {
      if (/\.(?:test|spec|d)\.(?:ts|tsx)$/.test(file)) continue;
      privyScanned += 1;
      const source = stripCommentsBlankingBlocks(readFileSync(file, 'utf8'));
      const imports = privySdkImports(source);
      const unclassified = unclassifiedPrivyReferences(source);
      if (imports.length === 0 && unclassified.length === 0) continue;
      privyImporters.add(file);
      if (PRIVY_ALLOWED.has(file)) continue;
      problems.push(
        ...privyProblems(file, imports),
        ...unclassified.map(
          (reference) =>
            `${file}: uses ${reference} in a form the gate does not classify — ${PRIVY_HINT}`,
        ),
      );
    }
  }
  if (privyScanned === 0) {
    problems.push('privy wallet-state seam scan found no source files (broken walk)');
  }
  // A named file that no longer imports the SDK is a stale roster entry, not a harmless leftover.
  for (const [file, reason] of PRIVY_ALLOWED) {
    if (!privyImporters.has(file)) {
      problems.push(
        `${file}: named in PRIVY_ALLOWED (${reason}) but imports no @privy-io module — remove the entry`,
      );
    }
  }
}

// 5) client-bundle leak gate: server-only env names / connection strings must never be shipped.
// A missing build tree is NOT a pass: CI runs `pnpm test` without building, so the gate has to
// say out loud that it did not run instead of printing OK over an empty scan. The csp-nonce
// job (`.github/workflows/ci.yml`) re-runs this script after its `pnpm build`, where the scan
// is real.
const STATIC_DIR = '.next/static';
if (!existsSync(STATIC_DIR)) {
  deferred.push(
    `client bundle leak scan skipped: ${STATIC_DIR} not built (run pnpm build before the delivery gate)`,
  );
} else {
  for (const issue of scanServerBundle(STATIC_DIR)) {
    problems.push(
      `client bundle leak: ${issue.file} contains ${issue.marker} (server module imported into the client graph)`,
    );
  }
}

console.log('architecture compliance ' + (problems.length ? 'FAIL' : 'OK'));
for (const p of problems) console.error(' -', p);
for (const d of deferred) console.log(' [deferred]', d);
if (problems.length) exit(1);
