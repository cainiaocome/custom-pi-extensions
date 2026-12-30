# prepare-to-compact

A one-shot compaction alarm. Send a long-running task, arm the alarm while Pi
is still working on it (or arm it before sending the task), walk away, and Pi
compacts the session once after the agent settles. The alarm is consumed
automatically and does not repeat on later runs.

## Usage

```text
/prepare-to-compact                                # arm for the next completed run
/prepare-to-compact focus on the API migration     # arm with custom summary instructions
/prepare-to-compact status                         # show armed state
/prepare-to-compact cancel                         # disarm
```

Cancel aliases: `off`, `clear`, `disarm`, `unset`. Status aliases: `show`.

Typical workflow:

1. Send the long task prompt.
2. While Pi is still processing it, type `/prepare-to-compact` (optionally with
   summary instructions) and press Enter.
3. Walk away. When the task finishes and Pi reaches `agent_settled`, compaction
   runs once.

Extension commands execute immediately even while Pi is streaming, so arming
the alarm mid-run does not interrupt or steer the task and does not get queued
as model input. You can also arm before sending the task; the behavior is the
same.

While armed, the extension shows `compact when done` in Pi's status area.

## Behavior

- Listens to `agent_settled`, not `agent_end`. `agent_end` fires after one
  low-level run, but Pi may still retry, auto-compact, or process queued
  follow-ups. `agent_settled` is the final idle point.
- Consumes (clears) the alarm before calling `ctx.compact()`, so compaction can
  never re-trigger the alarm.
- The alarm is one-shot: after a run settles, later runs do not compact unless
  `/prepare-to-compact` is armed again.
- Arming during a run applies to that run: `/prepare-to-compact` executes immediately
  without aborting or queueing into the active agent run.
- If the armed run is aborted, the alarm still fires once at `agent_settled`.
  Use `/prepare-to-compact cancel` before aborting if you do not want that.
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
node --test tests/prepare-to-compact-core.test.ts tests/prepare-to-compact-extension.test.ts
```
