#!/usr/bin/env python3
"""Antigravity PreInvocation adapter for OutrunDapp scripts/skill-route.mjs.

Invokes `scripts/skill-route.mjs --hook` over stdin with {"prompt": ...} so
user text containing CLI flags (--verify, --list, --hook) cannot hijack routing
mode, and reuses the single source of truth format + digest from skill-route.mjs.
"""

import json
import os
import pathlib
import subprocess
import sys

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
ROUTE_SCRIPT = REPO_ROOT / "scripts" / "skill-route.mjs"


def run_route(prompt: str) -> str:
    env = dict(os.environ)
    # Ensure skill-route.mjs emits plain text instead of ZCode JSON.
    env.pop("ZCODE_PROJECT_DIR", None)
    proc = subprocess.run(
        ["node", str(ROUTE_SCRIPT), "--hook"],
        cwd=str(REPO_ROOT),
        env=env,
        input=json.dumps({"prompt": prompt}),
        capture_output=True,
        text=True,
        timeout=8,
        check=False,
    )
    if proc.returncode != 0:
        return ""
    return proc.stdout.strip()


def evaluate(payload: dict) -> dict:
    # Protojson may omit zero-valued integers, so default missing invocationNum to 0.
    if payload.get("invocationNum", 0) != 0:
        return {}
    prompt = str(payload.get("lastUserInput") or "").strip()
    if not prompt:
        return {}
    block = run_route(prompt)
    if not block:
        return {}
    return {
        "injectSteps": [
            {
                "systemMessage": {
                    "systemMessage": block,
                }
            }
        ]
    }


def self_test() -> int:
    failed = 0

    def check(label: str, cond: bool, detail: str = "") -> None:
        nonlocal failed
        if not cond:
            print(f"FAIL {label}: {detail}", file=sys.stderr)
            failed += 1

    followup = evaluate({"invocationNum": 1, "lastUserInput": "给经济体卡加一个状态行并截图"})
    check("followup silent", followup == {}, str(followup))

    miss = evaluate({"invocationNum": 0, "lastUserInput": "修一下 APR 计算"})
    check("no-match silent", miss == {}, str(miss))

    for flag in ("--verify", "--list", "--hook"):
        flag_res = evaluate({"invocationNum": 0, "lastUserInput": flag})
        check(f"flag {flag} does not hijack", flag_res == {}, str(flag_res))

    hit = evaluate({"invocationNum": 0, "lastUserInput": "给经济体卡加一个状态行并截图"})
    check("hit top-level keys", set(hit.keys()) == {"injectSteps"}, str(hit))
    steps = hit.get("injectSteps") or []
    msg = steps[0].get("systemMessage", {}).get("systemMessage", "") if steps else ""
    check(
        "hit message shape",
        "agent-browser" in msg
        and "outrun-design-system" in msg
        and msg.startswith("<skill-routing>")
        and "\nid: " in msg,
        msg,
    )

    if failed:
        return 1
    print("skill-route-hook (OutrunDapp): OK (6 cases)")
    return 0


def main() -> int:
    if len(sys.argv) > 1 and sys.argv[1] == "--self-test":
        return self_test()
    try:
        raw = sys.stdin.read()
        payload = json.loads(raw) if raw.strip() else {}
        result = evaluate(payload)
    except Exception:
        result = {}
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
