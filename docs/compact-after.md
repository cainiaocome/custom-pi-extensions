# compact-after

A one-shot compaction alarm. Arm it before starting a long-running task, walk
away, and Pi compacts the session once after the agent settles. The alarm is
consumed automatically and does not repeat on later runs.

## Usage

```text
/compact-after                                # arm for the next completed run
/compact-after focus on the API migration     # arm with custom summary instructions
/compact-after status                         # show armed state
/compact-after cancel                         # disarm
```

Cancel aliases: `off`, `clear`, `disarm`, `unset`. Status aliases: `show`.

Typical workflow:

1. Type `/compact-after` (optionally with summary instructions).
2. Send the long task prompt.
3. When the task finishes and Pi reaches `agent_settled`, compaction runs once.

While armed, the extension shows `compact when done` in Pi's status area.

## Behavior

- Listens to `agent_settled`, not `agent_end`. `agent_end` fires after one
  low-level run, but Pi may still retry, auto-compact, or process queued
  follow-ups. `agent_settled` is the final idle point.
- Consumes (clears) the alarm before calling `ctx.compact()`, so compaction can
  never re-trigger the alarm.
- The alarm is one-shot: after a run settles, later runs do not compact unless
  `/compact-after` is armed again.
- If the armed run is aborted, the alarm still fires once at `agent_settled`.
  Use `/compact-after cancel` before aborting if you do not want that.
- Calls `ctx.compact({ customInstructions, onComplete, onError })`. Completion
  and failure are reported through `ctx.ui.notify`.
- If the session is already compacted or has nothing old enough to summarize,
  Pi reports `Already compacted` or `Nothing to compact (session too small)`;
  the alarm is still consumed.
- The armed flag is in-memory in the current extension instance. `/reload`,
  `/new`, `/resume`, or `/fork` reloads the extension and clears it.
- Compaction uses the current model to summarize older context, so it costs
  tokens and adds some time after the run finishes. Recent context is kept
  according to Pi's `keepRecentTokens` setting.

## Development

```bash
node --test tests/compact-after-core.test.ts tests/compact-after-extension.test.ts
```
