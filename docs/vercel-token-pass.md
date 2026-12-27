# vercel-token-pass

Tailors Pi's Vercel AI Gateway provider to the API token you actually use.

Pi ships a static catalog with hundreds of `vercel-ai-gateway` models. That
list is the same for every user, regardless of which models a particular token
can access. The gateway exposes a token-scoped list at
`GET https://ai-gateway.vercel.sh/v1/models`; this extension fetches that list
at startup and overrides the built-in provider so `/model`, `--list-models`,
and model availability reflect your token.

## Quick start

1. Configure a Vercel AI Gateway credential in Pi (for example
   `/login vercel-ai-gateway`) **or** export `AI_GATEWAY_API_KEY`.
2. Restart Pi or run `/reload`.

No configuration file or command is needed. If no credential is available, the
extension quietly does nothing and Pi's normal auth flow handles the provider.

## Credential resolution

Resolution matches Pi's behavior:

1. **Stored credential** in `$PI_CODING_AGENT_DIR/auth.json`
   (default `~/.pi/agent/auth.json`), under `vercel-ai-gateway` with
   `"type": "api_key"`:
   - a literal key is used directly;
   - a key starting with `!` is executed as a shell command (10 second timeout)
     and its trimmed stdout is used, which lets you source the secret from a
     password manager without writing it to disk.
   - a key starting with `$` is not interpolated here (that syntax belongs to
     `models.json` API-key config), so it is ignored.
2. **Environment variable** `AI_GATEWAY_API_KEY`, used when no stored key is
   present or the stored `!command` yields no output / fails.

The agent directory is resolved from `PI_CODING_AGENT_DIR` or defaults to
`~/.pi/agent`. A missing, unreadable, or malformed `auth.json` falls back to the
environment variable.

Example `auth.json` entry using a command helper:

```json
{
  "vercel-ai-gateway": {
    "type": "api_key",
    "key": "!security find-generic-password -ws 'vercel-ai-gateway'"
  }
}
```

## Behavior

### Startup discovery

The extension factory is async. At load it:

1. Finds the built-in `vercel-ai-gateway` provider. If it does not exist, does
   nothing.
2. Resolves the API key. If none is found, returns without registering anything.
3. Requests `${GATEWAY}/v1/models` with
   `Authorization: Bearer <key>` and a 15 second timeout.
4. On success, registers an override of the built-in provider:
   - keeps the built-in provider's auth, classifier, and other behavior;
   - sets `baseUrl` to `https://ai-gateway.vercel.sh/v1`;
   - routes `stream` / `streamSimple` through the OpenAI-compatible API;
   - serves `getModels()` / `getAllModels()` from the fetched catalog.
5. On HTTP/network/parse failure, logs to stderr (`model discovery failed;
   keeping built-in catalog (...)`) and leaves the built-in provider untouched,
   so Pi continues with its static catalog.

### Refreshing the catalog

The override implements `refreshModels`:

- Returns immediately when `allowNetwork` is `false` or the signal is aborted.
- Uses the credential supplied by Pi for the refresh (an API-key credential's
  key). No credential → no request.
- Fetches the catalog again with the refresh signal, then calls
  `publish({ update })` to swap the in-memory list synchronously. The catalog is
  **not persisted**; it is live gateway state and is re-fetched on later
  launches/refreshes.
- On failure logs `refresh failed (...)` and keeps the previous catalog.

### Model mapping

Each entry from `/v1/models` becomes a Pi model definition:

| Gateway field | Pi field | Default |
|---|---|---|
| `id` | `id` (entries without a non-empty string id are skipped) | — |
| `name` | `name` | `id` |
| `tags` containing `reasoning` | `reasoning` | `false` |
| `modalities.input` containing `image` | `input` | `["text"]`, or `["text", "image"]` |
| `context_window` | `contextWindow` | `128000` |
| `max_tokens` | `maxTokens` | `16384` |
| `pricing.input` | `cost.input` | `0` |
| `pricing.output` | `cost.output` | `0` |
| `pricing.input_cache_read` | `cost.cacheRead` | `0` |
| `pricing.input_cache_write` | `cost.cacheWrite` | `0` |

Pricing values from the gateway are per-token; Pi's cost fields are per
million tokens, so each value is multiplied by `1_000_000`. Missing or
non-numeric pricing becomes `0`.

## Security notes

- The API key is sent only to `https://ai-gateway.vercel.sh/v1/models` and is
  never written to logs or files by this extension.
- `!command` helpers run through a shell with a 10 second timeout, like Pi's
  own credential helpers. Only use commands you trust.
- The extension makes a network request on every Pi startup where a key is
  configured. Offline mode or a failed request falls back to the built-in
  static catalog.

## Testing

```bash
node --test tests/vercel-token-pass-core.test.ts tests/vercel-token-pass-extension.test.ts
```

- `tests/vercel-token-pass-core.test.ts` covers agent-dir resolution, model
  mapping/defaults, credential resolution (literal, `!command`, empty/failing
  helper, `$`-prefixed entry, malformed JSON), and fetch behavior with an
  injected `fetch` (auth header, signal forwarding, malformed entries, HTTP
  errors, invalid payloads).
- `tests/vercel-token-pass-extension.test.ts` covers provider registration with
  a fake Pi API and mocked `fetch`: no key, startup failure fallback, successful
  override, offline/aborted/missing-credential refresh, publish updates, refresh
  failure, and `auth.json` command helpers.

No test makes a real network request or touches a real agent directory.
