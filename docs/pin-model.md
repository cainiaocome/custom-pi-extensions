# pin-model

Pins one model for every Pi session. Once pinned, new, resumed, forked, or
reloaded sessions are switched to that model automatically, without having to
remember `--model` or use `/model` each time.

## Quick start

```text
/pin-model
```

In TUI mode this opens a searchable picker. Type to fuzzy-filter, use
`↑`/`↓` or `PageUp`/`PageDown` to move, `Enter` to select, and `Esc` to cancel.
The currently pinned model is marked `(current)` and an
`Unpin (stop forcing a model)` entry is appended at the bottom.

Direct forms:

```text
/pin-model vercel-ai-gateway/deepseek/deepseek-v4.1-flash-1214
/pin-model deepseek-v4.1-flash-1214        # unique bare id
/pin-model flash                           # unique substring/fuzzy match
/pin-model off                             # unpin (also: clear, none, unpin)
/pin-model                                 # without UI: print current pin or usage hint
```

If a bare id exists under multiple providers, or a fuzzy query is ambiguous,
the command reports the matching `provider/model` references and does not
change the pin.

## Where the pin is stored

```text
$PI_CODING_AGENT_DIR/pinned-model.json   # default: ~/.pi/agent/pinned-model.json
```

```json
{
  "provider": "vercel-ai-gateway",
  "model": "deepseek/deepseek-v4.1-flash-1214"
}
```

The file is written atomically enough for single-process use with directory
mode `0700` and file mode `0600`. The path is resolved on every command/event,
so Pi's `--agent-dir` flag and changes to `PI_CODING_AGENT_DIR` are honored.

A missing file is normal (nothing pinned). A malformed file is ignored with an
error logged to stderr; the session then keeps its own model.

## Behavior

### When a pin is saved

`/pin-model <model>` first switches the current session with Pi's `setModel`.
The pin is saved only if that succeeds. If the model has no configured
credentials (or cannot be switched to), the command warns and leaves the
existing pin untouched.

`/pin-model off` (and its aliases) removes the config file; it does not change
the model of the current session, it only stops forcing a model in future
sessions.

### On session start

`session_start` runs for `startup`, `reload`, `new`, `resume`, and `fork`:

1. No pin file → do nothing.
2. Explicit `--model`/`--model=...` passed on the Pi command line → do nothing;
   the CLI override wins for this process.
3. Pinned model already selected in the session → do nothing.
4. Look up `provider/model` in the model registry. If it is missing, refresh
   the local catalog for that provider without network access
   (`refresh({ allowNetwork: false, providers: [...] })`) and look again. This
   handles `/reload` racing with extension-provider catalog loading.
5. If still unavailable → warning notification including the session reason.
6. Otherwise switch with `setModel`; on success notify
   `Pinned model applied: provider/model`, on failure warn that credentials
   are missing.

### UI modes

- **TUI**: custom searchable picker built with `@earendil-works/pi-tui`.
- **RPC / other UI modes**: falls back to `ctx.ui.select` with the same option
  labels. The current pinned model is placed first because the plain selector
  has no preselection.
- **No UI**: `/pin-model` with no argument prints the current pin or a short
  usage hint instead of opening a picker.

## Precedence and interactions

- A CLI `--model` always overrides the pin for that Pi process.
- `/model` changes the current session only; the pin file is unchanged and will
  be applied again on the next session start.
- Pinning a model saves it after switching the current session, so
  `/pin-model` is both "save for later" and "use now".
- `ctx.scopedModels` (`--models` / `enabledModels`) is preferred for picker
  contents, mirroring `/model`; if empty, available models are shown, then the
  full registry as a last resort.

## Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| `Pinned model provider/model is not available` | Provider not configured, model removed/renamed, or its catalog has not loaded. Run `/model` or `/reload`; check provider settings. |
| `No credentials for ...; pin was not saved` | Configure credentials with `/login <provider>` or environment variables, then retry. |
| Pin not applied | Check whether Pi was launched with `--model`; also confirm `--agent-dir`/`PI_CODING_AGENT_DIR` points at the agent directory containing `pinned-model.json`. |
| Malformed config warning | Delete or fix `pinned-model.json`, or run `/pin-model off`. |

## Testing

```bash
node --test tests/pin-model-core.test.ts tests/pin-model-extension.test.ts
```

- `tests/pin-model-core.test.ts` covers config parsing/validation, permissions,
  CLI flag detection, model argument resolution, and picker option building.
- `tests/pin-model-extension.test.ts` exercises the command handler and
  `session_start` behavior with a fake Pi runtime and temporary agent
  directories.
