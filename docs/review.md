# Review: Terminal Error Watcher & Fix Assistant
Iteration: 2 · Base: b4e5226 · Head: 02bfe2d
Checks re-run: typecheck ✔ (`npx tsc --noEmit`) · build ✔ (`npm run compile`) · test ❌ (`npm test`, 36 passed / 1 failed — `F-10`) · working tree ✔ (clean)

## Iteration 1 findings resolution
- F-01 (BLOCKER) — RESOLVED (`ebdee28`, clean `HEAD` compiles & passes `tsc`)
- F-02 (MAJOR) — RESOLVED (`src/terminalWatcher.ts:292-297`, `test/terminalWatcher.test.cjs:360-393`)
- F-03 (MAJOR) — RESOLVED (`test/terminalWatcher.test.cjs:395-440`)
- F-04 (MINOR) — RESOLVED (`src/terminalWatcher.ts:19,37,202,245-285`, `test/terminalWatcher.test.cjs:512-533`)
- F-05 (MINOR) — RESOLVED (`src/terminalWatcher.ts:397-401,487-559`, `test/terminalWatcher.test.cjs:484-528`)
- F-06 (MINOR) — RESOLVED (`src/terminalUtils.ts:63`, `test/terminalUtils.test.cjs:21,32`, `test/terminalWatcher.test.cjs:409-411,442-482`)

## Spec coverage
| Spec ID | Implemented in | Proven by test | OK |
|---|---|---|---|
| FR-1..FR-6, NFR-1..NFR-3, AC-1..AC-6 | `src/terminalUtils.ts`, `src/terminalWatcher.ts`, `src/extension.ts`, `package.json`, `README.md` | `test/terminalUtils.test.cjs`, `test/terminalWatcher.test.cjs` | ❌ (`F-10` breaks `AC-6` test under timing jitter) |

## Findings
### BLOCKER
- **F-10** `src/terminalWatcher.ts:227,245-285` & `test/terminalWatcher.test.cjs:272,319-337` — `npm test` failed on `Get Fix Tips ... (AC-6)` at line 329 (`actual: undefined, expected: true`) due to two coupled issues:
  1. `onExecutionEnd` leaves `state.ended = false` during the 150 ms `STREAM_DRAIN_MS` wait, allowing `consumeStream` to schedule a new live trigger on an already-ended execution when `debounceMs < STREAM_DRAIN_MS`.
  2. In `test/terminalWatcher.test.cjs:272,319`, `cooldownMs: 50` with a `25ms` sleep before `endExec` expires under minor event-loop jitter, causing a duplicate `'exit'` notification after the live trigger.
  → Add an `ending: boolean` flag on `ExecutionState` set synchronously in `onExecutionEnd` (and checked in `scheduleLiveTrigger`), set `state.ended = true` in `dispose()`, and raise `cooldownMs` (e.g. `500` ms) in `test/terminalWatcher.test.cjs:272,319` so tests are deterministic.

### MAJOR
- None.

### MINOR / NIT
- `src/terminalWatcher.ts:121-130`: set `state.ended = true` on in-flight executions inside `dispose()`.
- `src/terminalWatcher.ts:397-398`: lowercase `contentType` before `.includes('text/event-stream')`.

## Cross-task / contract impact (Sync findings)
- None (working tree clean, no downstream unchecked tasks or `docs/maps/`).

## What is good
- Every Iteration 1 finding (`F-01`–`F-06`) was fixed cleanly with direct test proof.

## Adjustment tasks added
- R-05 (F-10): Guard `scheduleLiveTrigger` with `state.ending` during drain, mark `state.ended = true` in `dispose()`, lowercase `content-type` check, stabilize `cooldownMs` in `test/terminalWatcher.test.cjs`, verify `npm test` passes reliably across repeated runs, and rebuild `freellmapi-vscode-0.2.0.vsix`.

Status: CHANGES REQUESTED
