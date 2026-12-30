# custom-pi-extensions

Personal [Pi](https://pi.dev) extensions packaged as one Pi package.

| Extension | Entry point | What it does |
|---|---|---|
| [prepare-to-compact](docs/prepare-to-compact.md) | `extensions/prepare-to-compact.ts` | One-shot alarm that compacts the session once after the next agent run settles. |
| dummy | `extensions/dummy.ts` | Intentionally minimal extension used to demonstrate package resource exclusion in `settings.json`. |
| [pin-model](docs/pin-model.md) | `extensions/pin-model.ts` | Pin one model for every session; switch to it on startup/resume while still honoring `--model`. |
| [vercel-token-pass](docs/vercel-token-pass.md) | `extensions/vercel-token-pass.ts` | Replaces the static Vercel AI Gateway catalog with the token-scoped `GET /v1/models` list. |
| [web-tools](docs/web-tools.md) | `extensions/web-tools.ts` | Adds direct `web_search` and `web_fetch` tools backed by Exa's HTTP API (no MCP server needed). |

All extensions are independent; install the package and load only the ones you want.

## Requirements

- Pi `>= 1.10.0`
- Node.js `>= 22.18` for running the test suite with native TypeScript support

## Install

Install the whole package from Git:

```bash
pi install git:github.com/cainiaocome/custom-pi-extensions
```

Or try it for one invocation without changing settings:

```bash
pi -e git:github.com/cainiaocome/custom-pi-extensions
```

For local development, install the checkout by absolute path (local paths are not copied):

```bash
pi install /path/to/custom-pi-extensions
# or load just one file for one run
pi -e ./extensions/pin-model.ts
```

### Choose which extensions to load

By default all extensions load. To exclude an extension while keeping the rest
of the package, use the object form in `~/.pi/agent/settings.json` (or
`.pi/settings.json` with `--local`). For example, this excludes the dummy
extension:

```json
{
  "packages": [
    {
      "source": "git:github.com/cainiaocome/custom-pi-extensions",
      "extensions": ["!extensions/dummy.ts"]
    }
  ]
}
```

Filters narrow the package manifest; they cannot enable resources the package
did not declare. To keep only some extensions, list them explicitly (and
exclude any unwanted ones with `!pattern`):

```json
{
  "packages": [
    {
      "source": "git:github.com/cainiaocome/custom-pi-extensions",
      "extensions": [
        "extensions/pin-model.ts",
        "!extensions/vercel-token-pass.ts",
        "!extensions/web-tools.ts"
      ]
    }
  ]
}
```

Or toggle discovered resources interactively with `pi config` (press Tab to
switch between personal and project scope; use `pi config --local` to start
with project overrides).

Common package management commands:

```bash
pi list
pi update --extensions
pi remove git:github.com/cainiaocome/custom-pi-extensions
```

## Extensions

### prepare-to-compact

Send a long task, then arm a one-shot compaction alarm while Pi is still
working on it (extension commands run immediately even during streaming). The
next time Pi fully settles (`agent_settled`), the session is compacted once and
the alarm is automatically consumed.

```text
/prepare-to-compact                              # compact after the next completed run
/prepare-to-compact focus on the migration plan  # arm with custom summary instructions
/prepare-to-compact status                       # show whether an alarm is armed
/prepare-to-compact cancel                       # disarm (aliases: off, clear, disarm, unset)
```

The alarm is in-memory and specific to the current extension instance. See
[docs/prepare-to-compact.md](docs/prepare-to-compact.md) for details.

### pin-model

Pin a model once and have every new, resumed, or reloaded session use it.

```text
/pin-model                 # searchable picker (or prints the current pin without UI)
/pin-model provider/model  # pin by exact reference
/pin-model <unique-id>     # unique bare id or fuzzy match also works
/pin-model off             # clear the pin (also: clear, none, unpin)
```

The pin is stored in `$PI_CODING_AGENT_DIR/pinned-model.json` (default
`~/.pi/agent/pinned-model.json`) with owner-only permissions. An explicit
`--model` CLI flag still wins for that process. See
[docs/pin-model.md](docs/pin-model.md) for behavior, precedence, and
troubleshooting.

### vercel-token-pass

Built-in Pi lists hundreds of Vercel AI Gateway models. This extension asks
`GET https://ai-gateway.vercel.sh/v1/models` with your credential, so the
catalog matches what your token can actually use.

Credentials are resolved like Pi does:

1. `vercel-ai-gateway` API-key entry in `$PI_CODING_AGENT_DIR/auth.json`
   (literal or `!command` helper)
2. `AI_GATEWAY_API_KEY` environment variable

If no key is found or startup discovery fails, the extension logs a warning
and leaves Pi's built-in catalog untouched. See
[docs/vercel-token-pass.md](docs/vercel-token-pass.md) for details.

### web-tools

Adds two tools that call Exa's HTTP API directly, replacing a basic Exa MCP
server:

- `web_search({ query, numResults? })` — ranked results with URLs and excerpts.
- `web_fetch({ url, maxCharacters? })` — readable page content for a URL.

The key is resolved per call from `EXA_API_KEY`, `<agent-dir>/auth.json`
(`exa` API-key entry), `<agent-dir>/web-tools.json` (`exaApiKey`), or, as a
migration fallback, the `x-api-key` header of `mcpServers.exa` in
`<agent-dir>/mcp.json`. See [docs/web-tools.md](docs/web-tools.md) for
credential setup and MCP migration.

## Repository layout

```text
.
├── extensions/                 # Pi extension entry points (declared in package.json)
│   ├── prepare-to-compact.ts
│   ├── dummy.ts
│   ├── pin-model.ts
│   ├── vercel-token-pass.ts
│   └── web-tools.ts
├── src/                        # Testable core logic (no Pi runtime required)
│   ├── prepare-to-compact-core.ts
│   ├── pin-model-core.ts
│   ├── vercel-token-pass-core.ts
│   └── web-tools-core.ts
├── tests/                      # node:test unit and extension wiring tests
├── docs/                       # Detailed per-extension documentation
├── package.json                # Pi package manifest + dev dependencies
├── Makefile                    # Convenience targets
└── tsconfig.json
```

The Pi host packages used by extensions (`@earendil-works/pi-ai`,
`@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, `typebox`) are
declared as `peerDependencies` and mapped by Pi at runtime. They are only in
`devDependencies` for local typechecking and tests; they are not bundled.

## Development

```bash
npm install
make test        # node --test
make typecheck   # tsc --noEmit
make check       # typecheck + tests
```

Tests are offline: gateway HTTP calls use injected/mock `fetch`, and file I/O
uses temporary agent directories. Do not point tests at a real agent directory.

## Security notes

- No credentials are stored in this repository. Runtime credentials are read
  from Pi's agent directory or the environment, and tokens are never logged.
- Before adding any sensitive file, check the repository's existing
  `git-crypt` setup and follow the rules in `AGENTS.md`.
- Extensions execute with your full user permissions. Review changes before
  installing a package update.
