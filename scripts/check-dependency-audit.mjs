#!/usr/bin/env node
// check-dependency-audit.mjs — production-dependency advisory gate over `pnpm audit`.
//
// `pnpm audit` answers "what is vulnerable right now"; this gate adds what the audit output cannot carry.
// A new advisory on the production chain fails until it is fixed or accepted, and an acceptance that no
// longer matches a reported production-chain advisory, or has passed its revisit date, fails too — so the
// registry (docs/security/accepted-advisories.json) cannot silently rot the way the decode-uri-component and
// ws override targets did. Dev-only advisories are reported, never blocking.
//
// Usage: node scripts/check-dependency-audit.mjs [--audit-json <file>] [--registry <file>] [--today <date>] [--registry-only]
//   --audit-json     evaluate a saved `pnpm audit --json` payload instead of querying the registry (offline)
//   --registry       acceptance registry; defaults to docs/security/accepted-advisories.json
//   --today          YYYY-MM-DD clock override; the live clock is judged by the same UTC calendar day
//   --registry-only  validate the registry alone (shape and expiry), without an audit payload
// Exits 0 when every production advisory is accepted and every acceptance is live, 1 on an audit failure or
// an expired acceptance, 2 when the registry or the audit payload is unusable (the gate refuses to pass on
// input it cannot read).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_REGISTRY = join(repoRoot, 'docs', 'security', 'accepted-advisories.json');
// The local default registry is a mirror without an audit endpoint, so the endpoint is named explicitly.
const AUDIT_REGISTRY = 'https://registry.npmjs.org';
const GHSA_ID = /^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/i;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Input the gate cannot evaluate: reported as an error, never as a pass. */
class InputError extends Error {
  constructor(problems) {
    super(problems.join('\n'));
    this.problems = problems;
  }
}

/** Parses YYYY-MM-DD as a UTC calendar date; NaN for anything JS would roll over (e.g. Feb 30). */
function parseDay(value) {
  if (typeof value !== 'string' || !ISO_DAY.test(value)) return Number.NaN;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isNaN(ms) || utcDay(ms) !== value ? Number.NaN : ms;
}

/** The UTC calendar day (YYYY-MM-DD) a timestamp falls on. */
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

const isText = (value) => typeof value === 'string' && value.trim().length > 0;

/** Validates the acceptance registry and keys it by advisory id; throws InputError listing every problem. */
export function loadRegistry(raw, today) {
  const problems = [];
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InputError(['registry must be a JSON object']);
  }
  if (raw.version !== 1) problems.push(`version must be 1 (found ${JSON.stringify(raw.version)})`);
  const horizon = raw.maxAcceptanceDays;
  if (!Number.isInteger(horizon) || horizon <= 0) {
    problems.push('maxAcceptanceDays must be a positive integer');
  }
  if (!Array.isArray(raw.entries)) {
    throw new InputError([...problems, 'entries must be an array']);
  }

  const entries = new Map();
  raw.entries.forEach((entry, index) => {
    const label = `entries[${index}]${typeof entry?.ghsa === 'string' ? ` (${entry.ghsa})` : ''}`;
    if (entry === null || typeof entry !== 'object') {
      problems.push(`${label}: must be an object`);
      return;
    }
    for (const field of ['module', 'reason', 'evidence']) {
      if (!isText(entry[field])) problems.push(`${label}: ${field} is required`);
    }
    if (!GHSA_ID.test(entry.ghsa ?? '')) problems.push(`${label}: ghsa must be a GHSA identifier`);

    const acceptedOn = parseDay(entry.acceptedOn);
    const revisitBy = parseDay(entry.revisitBy);
    if (Number.isNaN(acceptedOn))
      problems.push(`${label}: acceptedOn must be a real YYYY-MM-DD date`);
    if (Number.isNaN(revisitBy))
      problems.push(`${label}: revisitBy must be a real YYYY-MM-DD date`);
    if (!Number.isNaN(acceptedOn) && acceptedOn > today) {
      problems.push(`${label}: acceptedOn must not be in the future`);
    }
    if (!Number.isNaN(acceptedOn) && !Number.isNaN(revisitBy)) {
      if (revisitBy <= acceptedOn) problems.push(`${label}: revisitBy must be after acceptedOn`);
      if ((revisitBy - acceptedOn) / DAY_MS > horizon) {
        problems.push(
          `${label}: revisitBy is more than maxAcceptanceDays (${horizon}) after acceptedOn`,
        );
      }
    }

    if (typeof entry.ghsa === 'string' && GHSA_ID.test(entry.ghsa)) {
      const id = entry.ghsa.toUpperCase();
      if (entries.has(id)) problems.push(`${label}: duplicate acceptance of ${id}`);
      entries.set(id, { ...entry, ghsa: id, acceptedOn, revisitBy });
    }
  });
  if (problems.length > 0) throw new InputError(problems);
  return entries;
}

/** Splits advisories into production (any non-dev finding) and dev-only, then diffs against the registry. */
export function evaluateAudit(payload, entries, today) {
  const listed = readAdvisories(payload);

  const failures = [];
  const accepted = [];
  const development = [];
  const matched = new Set();

  for (const advisory of listed) {
    // A finding counts as development only when pnpm says so; an unflagged finding is treated as production.
    const production = advisory.findings.filter((finding) => finding.dev !== true);
    const reportedId = String(advisory.github_advisory_id ?? '');
    // The registry is matched case-insensitively; the report keeps the id exactly as pnpm printed it.
    const id = reportedId.toUpperCase();
    const summary = {
      id: reportedId,
      module: advisory.module_name,
      versions: [...new Set(production.map((finding) => finding.version).filter(isText))],
      severity: advisory.severity,
      title: advisory.title,
      patched: advisory.patched_versions,
      path: production
        .map((finding) => (Array.isArray(finding.paths) ? finding.paths[0] : undefined))
        .find(isText),
    };
    if (production.length === 0) {
      development.push(summary);
      continue;
    }

    const entry = entries.get(id);
    if (entry === undefined) {
      failures.push({ kind: 'unaccepted', ...summary });
      continue;
    }
    if (entry.module !== advisory.module_name) {
      throw new InputError([
        `acceptance ${id} is recorded against ${entry.module}, but the advisory is on ${advisory.module_name}`,
      ]);
    }
    matched.add(id);
    if (entry.revisitBy < today) {
      failures.push({ kind: 'expired', ...summary, revisitBy: utcDay(entry.revisitBy) });
    } else {
      accepted.push(summary);
    }
  }
  for (const [id, entry] of entries) {
    if (!matched.has(id)) failures.push({ kind: 'stale', id, module: entry.module });
  }
  return { failures, accepted, development };
}

/** Validates the payload shape the gate relies on and returns the listed advisories; throws InputError. */
function readAdvisories(payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new InputError(['audit payload must be a JSON object']);
  }
  // pnpm keys advisories by id today; an array is accepted so a shape change cannot become a silent pass.
  const source = payload.advisories;
  if (source === null || typeof source !== 'object') {
    throw new InputError(['audit payload has no advisories']);
  }
  const listed = Array.isArray(source) ? source : Object.values(source);
  listed.forEach((advisory, index) => {
    const readable =
      advisory !== null &&
      typeof advisory === 'object' &&
      Array.isArray(advisory.findings) &&
      advisory.findings.length > 0 &&
      advisory.findings.every((finding) => finding !== null && typeof finding === 'object');
    // The chain (production or dev) is read off the findings: without them the advisory cannot be sorted,
    // and sorting it into the harmless bucket would be a pass on input the gate did not understand.
    if (!readable) {
      throw new InputError([
        `audit payload: advisories[${index}] must be an advisory with findings`,
      ]);
    }
  });
  return listed;
}

const SEVERITY_RANK = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };

function printReport(result, registryPath) {
  if (result.failures.length === 0) {
    console.log(
      `dependency audit OK (production advisories: ${result.accepted.length}, accepted: ${result.accepted.length}, dev-only: ${result.development.length}, non-blocking)`,
    );
  } else {
    console.error(`dependency audit FAIL (${result.failures.length})`);
    for (const failure of result.failures) {
      if (failure.kind === 'unaccepted') {
        console.error(
          ` - unaccepted: ${failure.module}@${failure.versions.join(', ')} ${failure.severity} ${failure.id} (patched ${failure.patched})`,
        );
        console.error(`     ${failure.title}`);
        console.error(`     path: ${failure.path}`);
      } else if (failure.kind === 'expired') {
        console.error(
          ` - expired: ${failure.module} ${failure.id} revisitBy ${failure.revisitBy} has passed, re-triage or fix`,
        );
      } else {
        console.error(
          ` - stale: ${failure.module} ${failure.id} no longer matches a production-chain advisory, remove the acceptance`,
        );
      }
    }
    console.error(`fix the dependency (override / upgrade), or update ${registryPath}`);
  }
  // Printed on both outcomes: dev-only advisories are the context a re-triage needs.
  printDevelopment(result.development);
}

/** Dev-only advisories are context, not a verdict: one line, each module at its worst severity. */
function printDevelopment(development) {
  const worst = new Map();
  for (const item of development) {
    if ((SEVERITY_RANK[worst.get(item.module)] ?? -1) < (SEVERITY_RANK[item.severity] ?? -1)) {
      worst.set(item.module, item.severity);
    }
  }
  if (worst.size === 0) return;
  const summary = [...worst]
    .sort(
      ([a, sa], [b, sb]) =>
        (SEVERITY_RANK[sb] ?? -1) - (SEVERITY_RANK[sa] ?? -1) || a.localeCompare(b),
    )
    .map(([module, severity]) => `${module} (${severity})`);
  console.log(` - dev-only: ${summary.join(', ')}`);
}

function parseArgs(argv) {
  const options = {
    auditJson: undefined,
    registry: DEFAULT_REGISTRY,
    today: undefined,
    registryOnly: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--registry-only') {
      options.registryOnly = true;
    } else if (['--audit-json', '--registry', '--today'].includes(flag)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--'))
        throw new InputError([`${flag} needs a value`]);
      options[{ '--audit-json': 'auditJson', '--registry': 'registry', '--today': 'today' }[flag]] =
        value;
      index += 1;
    } else {
      throw new InputError([`unknown argument ${flag}`]);
    }
  }
  return options;
}

/** Runs `pnpm audit --json`. pnpm exposes the manager through npm_execpath (pnpm 12 points it at the
 *  native `pnpm-native` executable, not a JS entry), so a `.js`/`.cjs`/`.mjs` npm_execpath runs through
 *  the current Node and anything else runs directly; a plain `node` invocation falls back to `pnpm` on PATH. */
function queryAudit() {
  const execpath = process.env.npm_execpath;
  const pnpm = execpath
    ? /\.(?:[cm]?js)$/.test(execpath)
      ? [process.execPath, execpath]
      : [execpath]
    : ['pnpm'];
  const result = spawnSync(
    pnpm[0],
    [...pnpm.slice(1), 'audit', '--json', `--registry=${AUDIT_REGISTRY}`],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (result.error) throw new InputError([`pnpm audit could not run: ${result.error.message}`]);
  // Exit code 1 just means "vulnerabilities found"; only a payload that is not JSON is an error here.
  const stdout = result.stdout ?? '';
  if (!stdout.trim().startsWith('{')) {
    throw new InputError([
      `pnpm audit produced no JSON (exit ${result.status}): ${(result.stderr ?? '').trim().slice(0, 400)}`,
    ]);
  }
  return stdout;
}

function main() {
  try {
    const options = parseArgs(process.argv.slice(2));
    const registryPath = resolve(options.registry);
    // Expiry is judged per UTC calendar day, so a live run and a `--today` replay of the same day agree:
    // an acceptance is live through its revisitBy and expires the day after.
    const today =
      options.today === undefined ? parseDay(utcDay(Date.now())) : parseDay(options.today);
    if (Number.isNaN(today)) throw new InputError(['--today must be a real YYYY-MM-DD date']);

    let raw;
    try {
      raw = JSON.parse(readFileSync(registryPath, 'utf8'));
    } catch (error) {
      throw new InputError([`cannot read the acceptance registry: ${error.message}`]);
    }
    const entries = loadRegistry(raw, today);
    if (options.registryOnly) {
      // No audit payload means staleness cannot be judged; expiry can, and an expired acceptance is not OK.
      const expired = [...entries]
        .filter(([, entry]) => entry.revisitBy < today)
        .map(([id, entry]) => ({
          kind: 'expired',
          id,
          module: entry.module,
          revisitBy: utcDay(entry.revisitBy),
        }));
      if (expired.length > 0) {
        printReport({ failures: expired, accepted: [], development: [] }, registryPath);
        process.exitCode = 1;
        return;
      }
      console.log(`${basename(registryPath)} OK (${entries.size} accepted advisories)`);
      return;
    }

    const auditJson =
      options.auditJson === undefined
        ? queryAudit()
        : readFileSync(resolve(options.auditJson), 'utf8');
    let payload;
    try {
      payload = JSON.parse(auditJson);
    } catch {
      throw new InputError(['audit payload is not valid JSON']);
    }
    const result = evaluateAudit(payload, entries, today);
    printReport(result, registryPath);
    if (result.failures.length > 0) process.exitCode = 1;
  } catch (error) {
    process.exitCode = 2;
    if (error instanceof InputError) {
      console.error('dependency audit ERROR: invalid input');
      for (const problem of error.problems) console.error(` - ${problem}`);
    } else {
      console.error(`dependency audit ERROR: ${error.message}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
