# Project notes for agents

This repository is a single Pi package containing personal extensions.

## Commands

- `make help` — list targets
- `make check` — typecheck (`tsc --noEmit`) and tests (`node --test "tests/*.test.ts"`)
- `make test` — run tests only (offline; uses temp agent dirs and mocked fetch)
- `make typecheck` — type-check only

## Structure and conventions

- `extensions/*.ts` are Pi entry points listed in `package.json`'s `pi.extensions`
  manifest. Keep them focused on wiring Pi APIs/UI.
- `src/*-core.ts` holds pure, testable logic. Avoid importing Pi runtime values
  there; type-only imports are fine.
- `tests/*.test.ts` use Node's built-in test runner and TypeScript type
  stripping (Node >= 22.18). Local imports include the `.ts` extension.
- Host packages (`@earendil-works/pi-ai`, `pi-coding-agent`, `pi-tui`) belong in
  `peerDependencies` with `"*"`; never put them in `dependencies` or import
  copies from `node_modules`.
- Resolve Pi config paths at call time (`getAgentDir()` / env), not in
  module-level constants, so `--agent-dir` and `PI_CODING_AGENT_DIR` work.
- Tests must not touch `~/.pi/agent`, make real network calls, or print
  credentials.

## Documentation

Update `README.md` and the relevant `docs/*.md` when behavior or options change.

## Secrets

Never commit credentials or tokens. The repository uses `git-crypt`; only stage
a sensitive file after adding the `.gitattributes` rule, verifying encryption,
and confirming it is intended to be tracked.
