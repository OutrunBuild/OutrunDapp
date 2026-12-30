// b44-2: seed-integration-verse built OMNICHAIN_IDS by excluding CHAIN_ID, so the fork chain was
// omitted and 421614 became omnichainIds[0] (the governance chain in Memeverse INV-03).
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const STUB_CAST = `#!/usr/bin/env bash
set -euo pipefail
sub="$1"
if [ "$sub" = "call" ]; then
  case "$*" in
    *"getLauncherContracts()"*)
      for i in 1 2 3 4 5 6 7 8 9 10; do echo "0x000000000000000000000000000000000000000$i"; done
      ;;
    *"owner()"*)
      echo "0x00000000000000000000000000000000000000aa"
      ;;
    *"getStageByVerseId"*)
      echo "0"
      ;;
    *"previewPreorderCapacity"*)
      echo "0"
      ;;
    *"getUAssetByVerseId"*)
      echo "0x253ED9fCb296BA3dF2977EC279Bd3C1B22F8b4E9"
      ;;
    *)
      echo "0x0000000000000000000000000000000000000000"
      ;;
  esac
  exit 0
fi
if [ "$sub" = "send" ]; then
  case "$*" in
    *"registerMemeverse"*)
      printf '%s\\n' "$@" > "$CAPTURE_FILE"
      ;;
  esac
  exit 0
fi
exit 0
`;

describe('seed-integration-verse governance chain', () => {
  it('puts the fork chain first in OMNICHAIN_IDS (governance chain = omnichainIds[0])', () => {
    const dir = mkdtempSync(join(tmpdir(), 'p18-b44-2-'));
    try {
      const cast = join(dir, 'cast-stub.sh');
      writeFileSync(cast, STUB_CAST);
      chmodSync(cast, 0o755);
      const capture = join(dir, 'register-args.txt');
      const result = spawnSync(
        'bash',
        [join(repo, 'script', 'seed-integration-verse.sh'), 'http://localhost:8545', '11155111'],
        {
          cwd: repo,
          encoding: 'utf8',
          timeout: 60_000,
          env: { ...process.env, CAST_BIN: cast, CAPTURE_FILE: capture },
        },
      );
      expect(result.status, result.stderr).toBe(0);
      const args = readFileSync(capture, 'utf8').trim().split('\n');
      const sigIdx = args.findIndex((a) => a.startsWith('registerMemeverse'));
      expect(sigIdx).toBeGreaterThan(-1);
      const omnichainIds = args[sigIdx + 6];
      expect(omnichainIds).toBeDefined();
      const ids = omnichainIds
        .replace(/^\[|\]$/g, '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      // Memeverse INV-03 / docs/page-briefs/memeverse-create.md:19: governance chain is omnichainIds[0].
      expect(ids.includes('11155111')).toBe(true);
      expect(ids[0]).toBe('11155111');
      expect(new Set(ids).size).toBe(ids.length);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
