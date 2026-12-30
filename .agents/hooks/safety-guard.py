#!/usr/bin/env python3
"""Antigravity PreToolUse adapter for OutrunDapp.

- run_command: delegates to the global Rust destructive-git-guard
  (~/.local/share/destructive-git-guard/block-destructive-git.sh) so we reuse
  the single source of truth shared with Claude Code / Codex / ZCode.
- read_file: env files are readable; commit protection is enforced by .gitignore.

Guard failures are translated loudly: the guard's fail-open allow payload
(permissionDecisionReason + additionalContext) becomes an explicit allow with a
`reason` (shown to the user/agent), and adapter-side failures (timeout, non-JSON
output, non-zero exit, malformed input) are reported on stderr and never masked
as a silent `{}` allow. Fail-open on guard infrastructure breakage is the guard's
documented policy; silently discarding diagnostics is not.
"""

import json
import pathlib
import subprocess
import sys
import tempfile

REPO_LABEL = "OutrunDapp"
REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
GLOBAL_GUARD = pathlib.Path.home() / ".local/share/destructive-git-guard/block-destructive-git.sh"
# hooks.json gives the host hook 10s; keep headroom so a decision is always emitted first.
GUARD_TIMEOUT_SECONDS = 8


def deny(reason: str) -> dict:
    return {"decision": "deny", "reason": reason}


def allow_with_reason(reason: str) -> dict:
    return {"decision": "allow", "reason": reason}


def report_guard_failure(detail: str) -> dict:
    reason = f"{REPO_LABEL}: {detail}"
    print(f"[safety-guard] {reason}", file=sys.stderr)
    return allow_with_reason(reason)


def check_with_global_guard(cmd: str) -> dict:
    if not cmd or not GLOBAL_GUARD.is_file():
        return {}
    try:
        proc = subprocess.run(
            ["bash", str(GLOBAL_GUARD)],
            cwd=str(REPO_ROOT),
            input=json.dumps({"tool_input": {"command": cmd}}),
            capture_output=True,
            text=True,
            timeout=GUARD_TIMEOUT_SECONDS,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return report_guard_failure(
            f"destructive-git-guard did not answer within {GUARD_TIMEOUT_SECONDS}s; guard NOT applied"
        )
    except OSError as exc:
        return report_guard_failure(f"destructive-git-guard could not start: {exc}; guard NOT applied")

    if proc.stderr.strip():
        print(proc.stderr.rstrip(), file=sys.stderr)
    out = proc.stdout.strip()
    if not out:
        if proc.returncode != 0:
            detail = proc.stderr.strip() or f"exit {proc.returncode}"
            return report_guard_failure(
                f"destructive-git-guard exited {proc.returncode}: {detail}; guard NOT applied"
            )
        return {}
    first_line = out.splitlines()[0]
    try:
        data = json.loads(first_line)
    except json.JSONDecodeError:
        if proc.returncode != 0:
            detail = proc.stderr.strip() or first_line
            return report_guard_failure(
                f"destructive-git-guard exited {proc.returncode}: {detail}; guard NOT applied"
            )
        return report_guard_failure(
            f"destructive-git-guard emitted non-JSON output: {first_line[:200]!r}; guard NOT applied"
        )
    hook_out = data.get("hookSpecificOutput") if isinstance(data, dict) else None
    if not isinstance(hook_out, dict):
        if proc.returncode != 0:
            detail = proc.stderr.strip() or first_line
            return report_guard_failure(
                f"destructive-git-guard exited {proc.returncode}: {detail}; guard NOT applied"
            )
        return report_guard_failure(
            f"destructive-git-guard output has no hookSpecificOutput: {first_line[:200]!r}; guard NOT applied"
        )
    decision = hook_out.get("permissionDecision")
    if decision == "deny":
        return deny(str(hook_out.get("permissionDecisionReason") or f"{REPO_LABEL}: blocked by destructive-git-guard."))
    if decision == "allow":
        # A bare allow (guard emits nothing for Decision::Allow) stays silent. A fail-open allow
        # carries permissionDecisionReason/additionalContext; surface both via the host's reason.
        parts = [hook_out.get(key) for key in ("permissionDecisionReason", "additionalContext")]
        reason = " — ".join(str(part) for part in parts if part)
        if proc.returncode != 0 and not reason:
            detail = proc.stderr.strip() or f"exit {proc.returncode}"
            return report_guard_failure(
                f"destructive-git-guard exited {proc.returncode} with a bare allow: {detail}; guard NOT applied"
            )
        return allow_with_reason(reason) if reason else {}
    if proc.returncode != 0:
        detail = proc.stderr.strip() or first_line
        return report_guard_failure(
            f"destructive-git-guard exited {proc.returncode} with unrecognized permissionDecision {decision!r}: {detail}; guard NOT applied"
        )
    return report_guard_failure(
        f"destructive-git-guard returned unrecognized permissionDecision {decision!r}; guard NOT applied"
    )


def evaluate(payload: dict) -> dict:
    tool_call = payload.get("toolCall") or {}
    name = tool_call.get("name") or ""
    args = tool_call.get("args") or {}

    if name == "read_file":
        return {}

    if name == "run_command":
        return check_with_global_guard(str(args.get("CommandLine") or ""))

    return {}


def handle_raw(raw: str) -> dict:
    """Parse hook stdin and evaluate it. Only input-shape errors are caught; unexpected
    evaluator bugs propagate so the host exits non-zero, logs the hook failure and fails open."""
    try:
        payload = json.loads(raw) if raw.strip() else {}
    except json.JSONDecodeError as exc:
        reason = f"{REPO_LABEL}: cannot judge malformed hook input: {exc}"
        print(f"[safety-guard] {reason}", file=sys.stderr)
        return deny(reason)
    if not isinstance(payload, dict):
        reason = f"{REPO_LABEL}: cannot judge hook input: expected a JSON object"
        print(f"[safety-guard] {reason}", file=sys.stderr)
        return deny(reason)
    return evaluate(payload)


def self_test() -> int:
    global GLOBAL_GUARD, GUARD_TIMEOUT_SECONDS
    cases: list[tuple[str, dict, str]] = [
        ("allow read .env", {"toolCall": {"name": "read_file", "args": {"Path": "/repo/.env"}}}, "allow"),
        ("allow read .env.local", {"toolCall": {"name": "read_file", "args": {"Path": "/repo/.env.local"}}}, "allow"),
        ("allow read .env.example", {"toolCall": {"name": "read_file", "args": {"Path": "/repo/.env.example"}}}, "allow"),
        ("deny malformed stdin", None, "deny"),
    ]
    if GLOBAL_GUARD.is_file():
        cases.extend([
            ("allow git push", {"toolCall": {"name": "run_command", "args": {"CommandLine": "git push origin main"}}}, "allow"),
            ("allow $(git push)", {"toolCall": {"name": "run_command", "args": {"CommandLine": "echo $(git push)"}}}, "allow"),
            ("allow git status", {"toolCall": {"name": "run_command", "args": {"CommandLine": "git status"}}}, "allow"),
            ("deny git reset --hard", {"toolCall": {"name": "run_command", "args": {"CommandLine": "git reset --hard"}}}, "deny"),
        ])

    failed = 0
    for label, payload, expected in cases:
        res = handle_raw("{not json") if payload is None else evaluate(payload)
        got = res.get("decision", "allow")
        if got != expected:
            print(f"FAIL {label}: expected {expected}, got {got} ({res})", file=sys.stderr)
            failed += 1

    saved_guard, saved_timeout = GLOBAL_GUARD, GUARD_TIMEOUT_SECONDS
    try:
        with tempfile.TemporaryDirectory(prefix="safety-guard-self-test-") as tmp:
            fixtures = {
                "fail-open allow": (
                    "printf '%s\\n' '{\"hookSpecificOutput\":{\"hookEventName\":\"PreToolUse\","
                    "\"permissionDecision\":\"allow\",\"permissionDecisionReason\":\"guard failed closed\","
                    "\"additionalContext\":\"avoid destructive commands\"}}'\nexit 0\n",
                    "allow",
                    "guard failed closed",
                ),
                "non-JSON output": ("printf '%s\\n' 'fatal: exploded'\nexit 0\n", "allow", "non-JSON"),
                "non-zero exit": ("printf '%s\\n' 'boom' >&2\nexit 1\n", "allow", "exited 1"),
                "deny with exit 2": (
                    "printf '%s\\n' '{\"hookSpecificOutput\":{\"hookEventName\":\"PreToolUse\","
                    "\"permissionDecision\":\"deny\",\"permissionDecisionReason\":\"blocked by fixture\"}}'\n"
                    "exit 2\n",
                    "deny",
                    "blocked by fixture",
                ),
                "timeout": ("exec sleep 5\n", "allow", "did not answer"),
            }
            payload = {"toolCall": {"name": "run_command", "args": {"CommandLine": "git reset --hard"}}}
            for label, (body, expected, reason_fragment) in fixtures.items():
                fixture = pathlib.Path(tmp) / f"{label.replace(' ', '-')}.sh"
                fixture.write_text("#!/usr/bin/env bash\n" + body, encoding="utf-8")
                GLOBAL_GUARD = fixture
                GUARD_TIMEOUT_SECONDS = 0.2 if label == "timeout" else saved_timeout
                res = evaluate(payload)
                got = res.get("decision", "allow")
                if got != expected or reason_fragment not in str(res.get("reason", "")):
                    print(
                        f"FAIL {label}: expected {expected} with reason containing {reason_fragment!r}, got {res}",
                        file=sys.stderr,
                    )
                    failed += 1
    finally:
        GLOBAL_GUARD, GUARD_TIMEOUT_SECONDS = saved_guard, saved_timeout

    if failed:
        return 1
    guard_note = f"with global guard at {saved_guard}" if saved_guard.is_file() else "local checks + fixture guards only"
    print(f"safety-guard ({REPO_LABEL}): OK ({len(cases) + 5} checks, {guard_note})")
    return 0


def main() -> int:
    if len(sys.argv) > 1 and sys.argv[1] == "--self-test":
        return self_test()
    try:
        raw = sys.stdin.read()
    except (OSError, UnicodeDecodeError) as exc:
        reason = f"{REPO_LABEL}: cannot read hook input: {exc}"
        print(f"[safety-guard] {reason}", file=sys.stderr)
        result = deny(reason)
    else:
        result = handle_raw(raw)
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
