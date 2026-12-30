// scripts/sweep-deployment-reads.py eth_scan() must treat an Etherscan v2 NOTOK response
// (HTTP 200, status "0", result = error string) as a failure for every action, including
// getcontractcreation. Returning the error string makes creation_info iterate characters,
// skip every non-dict element and return {} -- silently dropping tx/block metadata while the
// sweep exits 0. The sweep is documented as fail-closed on missing required rows.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const PY = String.raw`
import importlib.util, json, os, sys

sys.dont_write_bytecode = True
root = os.environ["REPO_ROOT"]
spec = importlib.util.spec_from_file_location(
    "sweep_mod", os.path.join(root, "scripts", "sweep-deployment-reads.py"))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class Resp:
    def __init__(self, payload):
        self._payload = json.dumps(payload).encode()
    def __enter__(self):
        return self
    def __exit__(self, *exc):
        return False
    def read(self):
        return self._payload

responses = []
def fake_urlopen(url, timeout=60):
    return Resp(responses.pop(0) if responses else {
        "status": "0", "message": "NOTOK", "result": "Max rate limit reached"})

orig_urlopen = m.urllib.request.urlopen
orig_sleep = m.time.sleep
m.urllib.request.urlopen = fake_urlopen
m.time.sleep = lambda _s: None

failures = []
try:
    # 1. status=0 NOTOK error string: must retry/raise, never return the string.
    responses[:] = []
    try:
        result = m.eth_scan(
            "KEY", "getcontractcreation",
            "chainid=11155111&contractaddresses=0x" + "11" * 20)
        failures.append(
            "eth_scan returned %r for a status=0 NOTOK response instead of retrying/raising"
            % (result,))
    except Exception:
        pass

    # 2. creation_info must not silently return {} on the same NOTOK response.
    responses[:] = []
    try:
        info = m.creation_info("KEY", "11155111", ["0x" + "11" * 20])
        failures.append(
            "creation_info silently returned %r for a status=0 NOTOK response" % (info,))
    except Exception:
        pass

    # 3. normal status=1 list result still works.
    addr = "0x" + "11" * 20
    responses[:] = [{
        "status": "1", "message": "OK",
        "result": [{"contractAddress": addr, "txHash": "0x" + "ab" * 32,
                    "blockNumber": "123"}]}]
    info = m.creation_info("KEY", "11155111", [addr])
    if info.get(addr, {}).get("tx") != "0x" + "ab" * 32:
        failures.append("status=1 getcontractcreation result was not parsed: %r" % (info,))

    # 4. status=1 with a non-list result for getcontractcreation is rejected.
    responses[:] = [{"status": "1", "message": "OK", "result": "not-a-list"}]
    try:
        result = m.eth_scan(
            "KEY", "getcontractcreation",
            "chainid=11155111&contractaddresses=" + addr)
        failures.append(
            "eth_scan accepted non-list getcontractcreation result %r" % (result,))
    except Exception:
        pass
finally:
    m.urllib.request.urlopen = orig_urlopen
    m.time.sleep = orig_sleep

if failures:
    print("FAIL: " + " | ".join(failures))
    sys.exit(1)
print("PASS: status=0 NOTOK is rejected for getcontractcreation")
`;

describe('p19 b27-11: getcontractcreation must not swallow Etherscan NOTOK responses', () => {
  it('eth_scan / creation_info raise or retry on status=0 error strings', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'sweep-b2711-'));
    try {
      const script = join(scratch, 'run.py');
      writeFileSync(script, PY);
      const run = spawnSync('python3', [script], {
        cwd: repoRoot,
        env: { ...process.env, REPO_ROOT: repoRoot },
        encoding: 'utf8',
        timeout: 30_000,
      });
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
