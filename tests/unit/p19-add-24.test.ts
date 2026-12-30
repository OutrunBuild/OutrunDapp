// scripts/sweep-deployment-reads.py documents its row shape as
//   block(hex string — generate-deployment-artifacts parses with parseInt(block, 16))
// Etherscan returns decimal blockNumber strings; every emitted row (including "(impl)" rows,
// which came from a second creation_info batch that skipped the per-entry conversion) must
// carry the documented hex encoding so generate-deployment-artifacts.mjs computes the true
// earliest deploymentBlock instead of silently misparsing decimal impl blocks as hex.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const PY = String.raw`
import hashlib, importlib.util, json, os, re, sys, tempfile

sys.dont_write_bytecode = True
root = os.environ["REPO_ROOT"]
spec = importlib.util.spec_from_file_location(
    "sweep_mod", os.path.join(root, "scripts", "sweep-deployment-reads.py"))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

CHAIN_IDS = ("11155111", "84532", "421614")

def fake_addr(cid, idx):
    return "0x" + format(int(cid) * 1000 + idx, "040x")

# Supply every REQUIRED display row through parse_doc so the coverage gate passes.
doc_main = {}
for cid in CHAIN_IDS:
    names = list(m.REQUIRED.get("*", [])) + list(m.REQUIRED.get(cid, []))
    doc_main[cid] = {name: fake_addr(cid, i) for i, name in enumerate(names)}

m.load_env = lambda: ({}, "KEY", {cid: "http://rpc.invalid" for cid in CHAIN_IDS})
m.parse_doc = lambda: (doc_main, [])
m.codehash = lambda rpc, addr: "0x" + "ab" * 32

def fake_impl_of(rpc, addr):
    return "0x" + hashlib.sha256(("impl:" + addr).encode()).hexdigest()[:40]
m.impl_of = fake_impl_of

calls = {"n": 0}
def fake_eth_scan(key, action, params, retries=4):
    assert action == "getcontractcreation", action
    query = dict(part.split("=", 1) for part in params.split("&"))
    addrs = query["contractaddresses"].split(",")
    calls["n"] += 1
    # Etherscan returns decimal blockNumber strings. Entries are batched first; the
    # implementation batch comes later and represents earlier creation blocks.
    base = 1000 if calls["n"] == 1 else 500
    return [
        {"contractAddress": a, "txHash": "0x" + "cd" * 32,
         "blockNumber": str(base + j)}
        for j, a in enumerate(addrs)
    ]
m.eth_scan = fake_eth_scan

scratch = tempfile.mkdtemp(prefix="sweep-add24-")
out = os.path.join(scratch, "full.json")
orig_argv = sys.argv
sys.argv = ["sweep-deployment-reads.py", "--out", out]
try:
    m.main()
finally:
    sys.argv = orig_argv

data = json.load(open(out))
impl_rows = [r for rows in data.values() for r in rows if "(impl)" in r.get("name", "")]
if not impl_rows:
    print("FAIL: harness produced no (impl) rows")
    sys.exit(1)

bad = []
for cid, rows in data.items():
    for r in rows:
        b = r.get("block")
        if b is None:
            bad.append("%s %s: missing block" % (cid, r.get("name")))
        elif not isinstance(b, str) or not re.match(r"^0x[0-9a-fA-F]+$", b):
            bad.append("%s %s: block=%r is not a hex string" % (cid, r.get("name"), b))

if bad:
    print("FAIL: emitted rows violate the documented block(hex string) row shape:")
    print("\n".join(bad[:8]))
    sys.exit(1)

# The impl batch returned block numbers starting at 500; those must survive as 0x1f4,
# not be re-parsed as decimal/hex garbage.
assert any(int(r["block"], 16) == 500 for r in impl_rows), impl_rows[:3]
print("PASS: all %d rows (including %d impl rows) carry hex block strings"
      % (sum(len(v) for v in data.values()), len(impl_rows)))
`;

describe('p19 add-24: sweep impl rows must emit hex block strings', () => {
  it('every emitted row (entries and impls) uses the documented hex block encoding', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'sweep-add24-ts-'));
    try {
      const script = join(scratch, 'run.py');
      writeFileSync(script, PY);
      const run = spawnSync('python3', [script], {
        cwd: repoRoot,
        env: { ...process.env, REPO_ROOT: repoRoot },
        encoding: 'utf8',
        timeout: 60_000,
      });
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
