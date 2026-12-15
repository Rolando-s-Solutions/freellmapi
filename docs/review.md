# Review: Terminal Error Watcher & Fix Assistant
Iteration: 1 · Base: b4e5226 · Head: 3497412
Checks re-run: typecheck ✔ (`npx tsc --noEmit`) · build ✔ (`npm run compile`) · test ✔ (`npm test`, 33 passed / 0 failed, 600 ms) · package ✔ (`make vsix`, 56.05 KB)

## Spec coverage
| Spec ID | Implemented in | Proven by test | OK |
|---|---|---|---|
| FR-1 | `package.json:38-44,58-67`, `src/extension.ts:12,17,20-23`, `src/terminalWatcher.ts:50,68-109,145-184` | `test/terminalWatcher.test.cjs:184-245` | ✅ |
| FR-2 | `src/terminalUtils.ts:22-119`, `src/terminalWatcher.ts:186-222,272-278` | `test/terminalUtils.test.cjs:13-52` | ❌ (`F-02`: `commandLine` not redacted) |
| FR-3 | `src/terminalUtils.ts:33-43,121-146`, `src/terminalWatcher.ts:210-265` | `test/terminalUtils.test.cjs:54-74`, `test/terminalWatcher.test.cjs:184-267` | ⚠️ (`F-04` race, `F-06` cooldown test) |
| FR-4 | `package.json:46-48`, `src/extension.ts:24`, `src/terminalWatcher.ts:58,111-117,282-303` | `test/terminalWatcher.test.cjs:269-358` | ✅ |
| FR-5 | `src/terminalUtils.ts:148-165`, `src/terminalWatcher.ts:305-312` | `test/terminalUtils.test.cjs:76-98`, `test/terminalWatcher.test.cjs:269-294` | ✅ |
| FR-6 | `package.json:68-72`, `src/terminalWatcher.ts:314-432`, `src/terminalUtils.ts:167-223` | `test/terminalUtils.test.cjs:100-119`, `test/terminalWatcher.test.cjs:296-358` | ❌ (`F-03`: missing-key & HTTP error paths untested; `F-05`: no SSE fallback) |
| NFR-1 | `src/terminalUtils.ts:54-67`, `src/terminalWatcher.ts:272-278,416-432` | `test/terminalUtils.test.cjs:18-39`, `test/terminalWatcher.test.cjs:322-356` | ❌ (`F-02`: `commandLine` unredacted) |
| NFR-2 | `src/terminalUtils.ts:69-119`, `src/terminalWatcher.ts:119-128,170-184`, `src/extension.ts:17` | `test/terminalUtils.test.cjs:41-52`, `test/terminalWatcher.test.cjs:218-244` | ✅ |
| NFR-3 | `package.json:5,114-121` | Working tree only | ❌ (`F-01`: clean checkout of `HEAD` fails `tsc`) |
| AC-1 | `src/terminalWatcher.ts:86-109,145-154` | `test/terminalWatcher.test.cjs:184-245` | ✅ |
| AC-2 | `src/terminalUtils.ts:45-119` | `test/terminalUtils.test.cjs:13-52` | ⚠️ (output covered; see `F-02` for `commandLine`) |
| AC-3 | `src/terminalUtils.ts:144-146`, `src/terminalWatcher.ts:257-264` | `test/terminalUtils.test.cjs:67-74`, `test/terminalWatcher.test.cjs:200-217` | ✅ |
| AC-4 | `src/terminalWatcher.ts:210-241,260-263` | `test/terminalWatcher.test.cjs:247-267` | ⚠️ (`F-06`: post-trigger cooldown not explicitly asserted) |
| AC-5 | `src/terminalWatcher.ts:111-117,300-312` | `test/terminalWatcher.test.cjs:269-294` | ✅ |
| AC-6 | `src/terminalWatcher.ts:314-432` | `test/terminalWatcher.test.cjs:296-358` | ✅ |

## Findings
### BLOCKER
- **F-01** `src/extension.ts:5,11,18` — Commit `485d7ac` committed `src/extension.ts` importing `./usageStatus` and calling `provider.onDidCompleteChatResponse(...)`, while `src/usageStatus.ts` and `test/usageStatus.test.cjs` remain untracked (`??`), `src/provider.ts` (`onDidCompleteChatResponse`) is uncommitted (`M`), and `src/chatParticipant.ts` / `test/chatParticipant.test.cjs` deletions are uncommitted (`D`). A clean checkout of `HEAD` (`3497412`) fails `npx tsc --noEmit` and `npm test` → Stage and commit the pending `UsageStatus` / `provider.ts` / `chatParticipant` changes cleanly (with a clean checkout check confirming `HEAD` compiles and passes tests).

### MAJOR
- **F-02** `src/terminalWatcher.ts:272-281` — `emitError` redacts `state.buffer.getText()` but passes `state.commandLine` raw into `errorContext.commandLine`, allowing inline command secrets (e.g., `API_KEY=secret npm test`, `curl -H "Authorization: Bearer ..."`) to leak to FreeLLMAPI, VS Code Chat, OutputChannel, and notifications → Redact `state.commandLine` with `redactSecrets(state.commandLine, apiKey ? [apiKey] : [])` and add a unit test asserting secrets in `commandLine` are masked in both Chat prompts and FreeLLMAPI payloads.
- **F-03** `test/terminalWatcher.test.cjs:168,296-358` — Negative paths required by T-13 and spec §6 Errors lack test proof: `setApiKey` is unused, and neither missing API key (`Configure` prompt -> `freellmapi.configure`) nor FreeLLMAPI HTTP error (redacted error logged to OutputChannel + warning offering `Fix in Chat`) is tested → Add unit tests in `test/terminalWatcher.test.cjs` covering both paths.

### MINOR
- **F-04** `src/terminalWatcher.ts:200,203-222,243-265` — `onExecutionEnd` synchronously sets `state.ended = true` before `consumeStream` drains trailing chunks, risking dropped stderr on fast-failing commands → Store `streamPromise` on `ExecutionState` and await `Promise.race([state.streamPromise, delay(150)])` before ending and emitting exit errors.
- **F-05** `src/terminalWatcher.ts:375-377` — `fetchFixTips` calls `response.json()` unconditionally, without handling an SSE (`text/event-stream`) fallback as noted in spec §6 → Check `content-type` and fall back to SSE text extraction when `text/event-stream` is returned.
- **F-06** `src/terminalUtils.ts:63`, `test/terminalWatcher.test.cjs:247-267` — Standalone `Bearer` redaction lacks the `/i` flag; tests also don't explicitly assert post-trigger live cooldown suppression, empty `fixLastError()` info message, or `sendText` fallback when `shellIntegration` is absent → Add `i` flag to `Bearer` regex and add those edge-case test assertions.

### NIT
- **F-07** `src/terminalWatcher.ts:214`, `src/terminalUtils.ts:134` — Config lookup per chunk and `new RegExp` per line; consider caching compiled custom regexes on config change.
- **F-08** `src/terminalUtils.ts:203-212` — `extractJsonBlock` does not extract bare `{...}` preceded by prose without fences.
- **F-09** `src/extension.ts:18`, `src/terminalWatcher.ts:351-378` — `UsageStatus` is not refreshed after `Get Fix Tips` calls FreeLLMAPI.

## Cross-task / contract impact (Sync findings)
- `F-01` (git/cross-feature integrity): partial `UsageStatus` working-tree changes were swept into `485d7ac`/`3497412` while `src/usageStatus.ts` and `src/provider.ts` remained uncommitted.
- No downstream unchecked tasks or `docs/maps/` exist.

## What is good
- Clean architectural split between pure, dependency-free `src/terminalUtils.ts` and VS Code wiring in `src/terminalWatcher.ts`, keeping `npm test` at 600 ms.
- Solid `Disposable` lifecycle management for timers, active executions, watched terminals, status bar item, and output channel.
- Strict modal confirmation (`{ modal: true }, 'Run Command'`) enforced before executing any `suggestedCommand`, verified for both cancel and confirm flows.
- Zero new runtime dependencies added; README and `package.json` schema match the implementation.

## Risks and trade-offs
- Pre-existing `canvas` entry in `package.json` `dependencies` (from base commit `b4e5226`) is excluded from `.vsix` via `.vscodeignore`, keeping the package at 56 KB.
- Terminals with VS Code Shell Integration disabled will not emit execution events (documented in spec §11 and status-bar tooltips).

## Adjustment tasks added
- R-01 (F-01): Commit pending `UsageStatus` / `provider.ts` / `chatParticipant` working-tree changes so a clean checkout of `HEAD` compiles and passes tests.
- R-02 (F-02, F-06): Redact `commandLine` in `emitError`, make standalone `Bearer` redaction case-insensitive, and add unit tests.
- R-03 (F-03, F-06): Add missing unit tests for missing API key (`Configure` prompt), FreeLLMAPI HTTP error redaction + `Fix in Chat` fallback, live cooldown suppression, empty `fixLastError()`, and `sendText` fallback.
- R-04 (F-04, F-05): Drain `consumeStream` briefly before emitting exit errors in `onExecutionEnd`, add SSE fallback in `fetchFixTips`, and rebuild `freellmapi-vscode-0.2.0.vsix`.

Status: CHANGES REQUESTED
