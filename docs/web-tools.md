# web-tools

Adds two first-class Pi tools backed directly by Exa's HTTP API — no MCP
server configuration needed:

- `web_search` — ranked web results with titles, URLs, dates, authors, and
  excerpts.
- `web_fetch` — readable page text for a known URL, with a configurable output
  limit.

This replaces the equivalent `web_search_exa` / `web_fetch_exa` Exa MCP server
for basic search and fetch.

## Quick start

Set an Exa API key using any of the supported sources, then `/reload` or start
a new Pi session:

```bash
export EXA_API_KEY="exa-..."
```

The key is resolved when a tool is called, not when the extension loads.

## Tool reference

### `web_search`

Parameters:

| Name | Type | Required | Description |
|---|---|---|---|
| `query` | string | yes | Natural-language search query. |
| `numResults` | integer 1–10 | no | Number of results (default `5`). |

Calls `POST https://api.exa.ai/search` with `type: "auto"`, highlights, and
text excerpts capped at 1,000 characters per result. Returns markdown:

```text
## Results for "query"

### 1. Title
https://example.com/page
Published: 2026-01-02 | Author: Alice

Excerpt text...
```

Empty result sets return `_No results._`.

### `web_fetch`

Parameters:

| Name | Type | Required | Description |
|---|---|---|---|
| `url` | string | yes | `http://` or `https://` URL to fetch. |
| `maxCharacters` | integer 1–100000 | no | Maximum characters returned (default `20000`). |

Calls `POST https://api.exa.ai/contents` with `text: true`, then returns the
page title, URL, optional publication date/author, and content. Content longer
than `maxCharacters` is truncated and a note reports the original length.

Both tools include structured details on the result (search results array, or
fetch URL/title/character counts/truncated flag).

## Credential resolution

Keys are resolved on every tool call; no secret is logged or written by this
extension. Sources, in priority order:

1. `EXA_API_KEY` environment variable.
2. `<agent-dir>/auth.json` — an `"exa"` entry with `"type": "api_key"`:
   - a literal key is used directly;
   - a `!command` value runs via the shell (10 second timeout) and uses its
     trimmed stdout;
   - `$`-prefixed values are ignored.
3. `<agent-dir>/web-tools.json` — an optional `exaApiKey` field (literal or
   `!command`).
4. `<agent-dir>/mcp.json` — migration fallback: the `x-api-key` header of
   `mcpServers.exa.headers`, supporting a literal key, `!command`, or a single
   `${ENV_VAR}` reference. This lets an existing Exa MCP config keep working
   until you move the key to one of the sources above.

`<agent-dir>` is `$PI_CODING_AGENT_DIR` or `~/.pi/agent`, resolved per call so
`--agent-dir` and environment changes are honored.

Missing, unreadable, or malformed files are skipped silently. If no source
yields a key, `web_search` / `web_fetch` throw an actionable error listing the
supported locations.

Example `auth.json` entry:

```json
{
  "exa": {
    "type": "api_key",
    "key": "!security find-generic-password -ws 'exa'"
  }
}
```

Example `web-tools.json`:

```json
{
  "exaApiKey": "exa-..."
}
```

## Error handling

- Empty query, invalid URL scheme, out-of-range limits, and malformed API
  payloads return clear errors.
- HTTP errors include the status and a short response body with any occurrence
  of the API key redacted.
- Exa `/contents` status errors (for example `CRAWL_NOT_FOUND (HTTP 404)`), or
  pages with no readable text, are reported as tool errors.
- Requests use timeout signals (30s search, 60s fetch) combined with Pi's
  cancellation signal.

## Migrating from the Exa MCP server

1. Confirm `web_search` and `web_fetch` work with your existing key (the
   `mcp.json` fallback covers this).
2. Move the key to `EXA_API_KEY`, `auth.json`, or `web-tools.json` so it no
   longer depends on the MCP entry.
3. Remove `exa` from `~/.pi/agent/mcp.json` (or use `pi mcp remove exa`) and
   `/reload`.

## Testing

```bash
node --test tests/web-tools-core.test.ts tests/web-tools-extension.test.ts
```

The tests are offline: they use temporary agent directories, injected/mocked
`fetch`, and never touch a real agent directory or Exa API.
