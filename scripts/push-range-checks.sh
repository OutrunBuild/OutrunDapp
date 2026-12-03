#!/usr/bin/env bash
# pre-push range checks (called from .githooks/pre-push with the hook's stdin). Both read the files
# the push changes from the ref lines on stdin.
#
# Integration reminder (AGENTS.md §9.3): tests/integration is ANVIL_URL-gated and runs in neither CI
# nor the heavy pre-push gates, so the run is mandatory for pushes that touch the write-path surfaces
# and for a dependency upgrade, which owes the transaction regression (docs/architecture.md §3). This
# names the exact command when one of those surfaces changes and -- only when stderr is a terminal --
# requires an explicit confirmation. Without a terminal (CI, automation) it prints the reminder and lets
# the push continue: a hard block would stall unattended pushes that have no way to answer.
#
# Dependency audit gate (AGENTS.md §7.2): a push that changes what the gate judges -- the lockfile,
# the overrides, the acceptance registry or the gate itself -- runs scripts/check-dependency-audit.mjs
# first, and a failing gate aborts the push. It is a hard gate because it costs one audit request, and
# it runs only when relevant because that request needs the npm audit endpoint; CI runs it on every
# push.
#
# stdin (git pre-push): "<local ref> <local sha> <remote ref> <remote sha>" per line.
set -euo pipefail

repo_root="$(git rev-parse --show-toplevel)"
cd "$repo_root"

readonly SURFACES='^(lib/web3/|contracts/abi/|deployments/|subgraph/|tests/integration/|pnpm-lock\.yaml)'
readonly DEPENDENCY_SURFACE='^(pnpm-lock\.yaml|pnpm-workspace\.yaml|docs/security/accepted-advisories\.json|scripts/check-dependency-audit\.mjs)$'
readonly NULL_SHA='0000000000000000000000000000000000000000'

# Fork point to measure against when the remote tip is unknown (a new branch): the default branch.
default_branch_tip() {
  local ref
  for ref in origin/main main; do
    if git rev-parse --verify --quiet "$ref" >/dev/null; then
      git rev-parse "$ref"
      return 0
    fi
  done
  return 1
}

changed=()
while read -r local_ref local_sha remote_ref remote_sha; do
  [ -n "${local_sha:-}" ] || continue
  [ "$local_sha" != "$NULL_SHA" ] || continue    # ref deletion: nothing to verify
  [ "$local_sha" != "$remote_sha" ] || continue  # nothing new on the remote
  base="$remote_sha"
  if [ "$base" = "$NULL_SHA" ] || ! git cat-file -e "$base^{commit}" 2>/dev/null; then
    tip="$(default_branch_tip)" || continue
    base="$(git merge-base "$tip" "$local_sha")" || continue
  fi
  while IFS= read -r path; do changed+=("$path"); done < <(git diff --name-only "$base" "$local_sha")
done

[ "${#changed[@]}" -gt 0 ] || exit 0

# grep reads the whole list (no -q): an early exit could turn the writer's SIGPIPE into a false "no".
if printf '%s\n' "${changed[@]}" | grep -E "$DEPENDENCY_SURFACE" >/dev/null; then
  echo "pre-push: this push changes the dependency surface -- running the production dependency audit gate (AGENTS.md §7.2)" >&2
  pnpm node scripts/check-dependency-audit.mjs
fi

hits="$(printf '%s\n' "${changed[@]}" | grep -E "$SURFACES" | sort -u || true)"
[ -n "$hits" ] || exit 0

{
  echo "pre-push: this push changes surfaces that make the Anvil fork integration run mandatory (AGENTS.md §9.3):"
  while IFS= read -r path; do echo "  $path"; done <<< "$hits"
  cat <<'USAGE'
Run it before relying on this push (the verse flows need the seeded verse):
  anvil --fork-url https://ethereum-sepolia-rpc.publicnode.com --port 8545
  bash script/seed-integration-verse.sh http://localhost:8545 11155111
  TEST_CHAIN_ID=11155111 ANVIL_URL=http://localhost:8545 VERSE_ID=1000000000000000000000001 \
    pnpm exec vitest run tests/integration --no-file-parallelism
USAGE
} >&2

if [ -t 2 ] && { : </dev/tty; } 2>/dev/null; then
  read -r -p "pre-push: push anyway without running tests/integration? [y/N] " reply </dev/tty
  case "$reply" in
    y|Y) exit 0 ;;
    *)
      echo "pre-push: aborted -- run the suite above, or push once it has been run." >&2
      exit 1
      ;;
  esac
fi
exit 0
