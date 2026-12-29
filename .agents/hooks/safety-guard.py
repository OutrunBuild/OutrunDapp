#!/usr/bin/env python3
"""Antigravity PreToolUse adapter for OutrunDapp.

- run_command: delegates to the global Rust destructive-git-guard
  (~/.local/share/destructive-git-guard/block-destructive-git.sh) so we reuse
  the single source of truth shared with Claude Code / Codex / ZCode.
- read_file: env files are readable; commit protection is enforced by .gitignore.
"""

import json
import os
import pathlib
import subprocess
import sys

REPO_LABEL = "OutrunDapp"
REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
GLOBAL_GUARD = pathlib.Path.home() / ".local/share/destructive-git-guard/block-destructive-git.sh"


def deny(reason: str) -> dict:
    return {"decision": "deny", "reason": reason}


def check_with_global_guard(cmd: str) -> dict:
    if not cmd or not GLOBAL_GUARD.is_file():
        return {}
    proc = subprocess.run(
        ["bash", str(GLOBAL_GUARD)],
        cwd=str(REPO_ROOT),
        input=json.dumps({"tool_input": {"command": cmd}}),
        capture_output=True,
        text=True,
        timeout=8,
        check=False,
    )
    out = proc.stdout.strip()
    if not out:
        return {}
    first_line = out.splitlines()[0]
    try:
        data = json.loads(first_line)
    except json.JSONDecodeError:
        return {}
    hook_out = data.get("hookSpecificOutput") or {}
    if hook_out.get("permissionDecision") == "deny":
        return deny(str(hook_out.get("permissionDecisionReason") or f"{REPO_LABEL}: blocked by destructive-git-guard."))
    return {}


def evaluate(payload: dict) -> dict:
    tool_call = payload.get("toolCall") or {}
    name = tool_call.get("name") or ""
    args = tool_call.get("args") or {}

    if name == "read_file":
        return {}

    if name == "run_command":
        return check_with_global_guard(str(args.get("CommandLine") or ""))

    return {}


def self_test() -> int:
    cases: list[tuple[str, dict, str]] = [
        ("allow read .env", {"toolCall": {"name": "read_file", "args": {"Path": "/repo/.env"}}}, "allow"),
        ("allow read .env.local", {"toolCall": {"name": "read_file", "args": {"Path": "/repo/.env.local"}}}, "allow"),
        ("allow read .env.example", {"toolCall": {"name": "read_file", "args": {"Path": "/repo/.env.example"}}}, "allow"),
    ]
    if GLOBAL_GUARD.is_file():
        cases.extend([
            ("allow git push", {"toolCall": {"name": "run_command", "args": {"CommandLine": "git push origin main"}}}, "allow"),
            ("allow $(git push)", {"toolCall": {"name": "run_command", "args": {"CommandLine": "echo $(git push)"}}}, "allow"),
            ("allow git status", {"toolCall": {"name": "run_command", "args": {"CommandLine": "git status"}}}, "allow"),
        ])

    failed = 0
    for label, payload, expected in cases:
        res = evaluate(payload)
        got = res.get("decision", "allow")
        if got != expected:
            print(f"FAIL {label}: expected {expected}, got {got} ({res})", file=sys.stderr)
            failed += 1
    if failed:
        return 1
    guard_note = "with global guard" if GLOBAL_GUARD.is_file() else "local checks only (global guard unavailable)"
    print(f"safety-guard ({REPO_LABEL}): OK ({len(cases)} cases, {guard_note})")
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
