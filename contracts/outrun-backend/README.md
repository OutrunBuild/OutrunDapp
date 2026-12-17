# OutrunBackend contracts

Vendored copies of `OutrunBackend/contracts/*.json`. The frontend unit tests
read these files; the backend `pnpm invariants` compares them when both
checkouts are present.

Do not edit a copy alone: change the backend fixture, re-copy it here, then run
both repos' tests.
