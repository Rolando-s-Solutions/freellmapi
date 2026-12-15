# Build log
## Run 1 — 2026-11-27T20:37
Base commit: c7fc04823c2b4288b8cc2f0cf0d4c3ce7c07a62e (git initialised by sdd-build; branch `fix/freellmapi-communication`)
Toolchain: TypeScript 5.9 · typecheck `npx tsc --noEmit` · build `npm run compile` · test `npm test` · package `make vsix`
Baseline: tsc ✔ · tests 5 passed / 0 failed

### T-01 Default base URL → `http://127.0.0.1:31415/v1` — DONE
- Files: package.json, src/apiUtils.ts (exported `DEFAULT_BASE_URL`), src/extension.ts, src/provider.ts, README.md
- Tests: `defaults to the FreeLLMAPI desktop app URL (AC-1)`
- Review: Spec ✅ · Code quality ✅ (removed duplicated constant)
- Checks: tsc ✔ test ✔ (7 passed)

### T-02 Derive `toolCalling` from `supported_parameters` — DONE
- Files: src/apiUtils.ts (`supportsToolCalling`)
- Tests: `derives tool calling from supported_parameters (AC-2)`
- Review: Spec ✅ · Code quality ✅
- Checks: tsc ✔ test ✔ (7 passed)
- Commit: shared with T-01 (both tasks edit src/apiUtils.ts) — `fix(models): default to desktop URL and derive tool support [T-01][T-02]`

### T-03 … T-09 Provider protocol fixes — DONE
- Files: src/provider.ts, test/provider.test.cjs
- New exports: `buildRequestBody` (T-03), `convertMessages(messages, { toolCalling })` (T-04…T-07), `parseEventStream` (T-08), `parseJsonCompletion` (T-09); shared `ResponseAccumulator` for SSE + JSON.
- Tests (14 in provider.test.cjs): tools guard (AC-2); JSON/+json/prompt-tsx/unknown parts + name sanitization, empty-name drop, system role (AC-5); role:'tool' ordering (AC-3); non-tool degradation + orphan tool results (AC-4); SSE comments/choice-less/usage/[DONE], reasoning fallback, streamed tool-call assembly, error payloads, JSON completion content/tool_calls/reasoning/error (AC-6).
- Review: Spec ✅ (AC-2…AC-6) · Code quality ✅ (one accumulator, type-guarded field access, no new deps)
- Checks: tsc ✔ test ✔ (19 passed, ~130 ms)
- Deviation: all seven tasks rewrite the same module (src/provider.ts), so they were test-driven together (12 red → 19 green) and committed as one commit listing every task ID instead of one commit per task.
- Commit: `fix(provider): OpenAI-compliant messages, tool guard and resilient parsing [T-03][T-04][T-05][T-06][T-07][T-08][T-09]`

### T-10 Version bump, docs and package build — DONE
- Files: package.json, package-lock.json (0.1.2), README.md (URLs + per-model tool support), .vscodeignore (+`docs/**`, `*.vsix`)
- Review: Spec ✅ · Code quality ✅ — the package now contains only manifest, readme and out/*.js (7 files, 11.38 KB)
- Checks: tsc ✔ test ✔ (19 passed) · `make vsix` ✔ → freellmapi-vscode-0.1.2.vsix
- Commit: `chore(release): 0.1.2 with docs and packaging excludes [T-10]`

### Final verification
- Clean rebuild (`rm -rf out && npm run compile`) ✔ · tsc --noEmit ✔ · test ✔ (19 passed, 0 failed) · make vsix ✔
- All tasks T-01…T-10 are [x]; AC-1…AC-6 each covered by at least one passing test

Status: BUILD PASSED

## Run 2 — 2026-12-15T13:50
Base commit: b4e5226641966cd69e7bbf6e78ba758859d63682 (branch `fix/freellmapi-communication`)
Toolchain: TypeScript 5.9 · typecheck `npx tsc --noEmit` · build `npm run compile` · test `npm test` · package `make vsix`
Baseline: tsc ✔ · tests 22 passed / 0 failed (428 ms)

### T-11 Pure terminal output sanitization, buffering, error detection & prompt/tips parsing — DONE
- Files: src/terminalUtils.ts, test/terminalUtils.test.cjs
- Tests: 7 unit tests covering ANSI/OSC stripping, secret redaction, bounded output buffer, built-in + custom regex error matching (invalid regex safe), exit-code filter, Chat prompt generation, and JSON/fenced-JSON/markdown tips parsing
- Review: Spec ✅ (FR-2, FR-3, FR-5, FR-6, AC-2..AC-4) · Code quality ✅ (pure functions, bounded memory, zero deps)
- Checks: tsc ✔ test ✔ (29 passed, 362 ms)
- Commit: `feat(terminal): add pure output sanitization, error detection and tips utils [T-11]`

### T-12 & T-13 Terminal watcher core & remediation actions — DONE
- Files: src/terminalWatcher.ts, test/terminalWatcher.test.cjs
- Tests: 4 integration/unit tests covering dedicated/all/off mode filtering, terminal close cleanup, exit-code filtering (0/130 ignored), live stream debounce + duplicate exit suppression, Fix in Chat + clipboard fallback, FreeLLMAPI tips fetch, and modal confirmation gate before running suggestedCommand
- Review: Spec ✅ (FR-1..FR-6, NFR-1, NFR-2, AC-1, AC-3..AC-6) · Code quality ✅ (clean Disposable lifecycle, timer cleanup, redacted output)
- Checks: tsc ✔ test ✔ (33 passed, 668 ms)
- Commit: `feat(terminal): add TerminalErrorWatcher with tips, Chat handoff and confirmed run [T-12][T-13]`

### T-14 Wire commands, settings & status-bar toggle — DONE
- Files: package.json, src/extension.ts
- Review: Spec ✅ (FR-1, FR-4, FR-6, AC-1, AC-5, AC-6) · Code quality ✅ (disposed via context.subscriptions, preserves UsageStatus)
- Checks: tsc ✔ test ✔ (33 passed, 631 ms)
- Commit: `feat(terminal): register terminal watcher commands and settings [T-14]`

### T-15 Update README, bump version (0.2.0), and rebuild .vsix — DONE
- Files: package.json, package-lock.json, README.md
- Review: Spec ✅ (NFR-3) · Code quality ✅ (13 files, 56.05 KB in freellmapi-vscode-0.2.0.vsix)
- Checks: clean rebuild ✔ · tsc ✔ · test ✔ (33 passed, 653 ms) · make vsix ✔
- Commit: `chore(release): 0.2.0 with terminal error watcher docs and vsix [T-15]`

### Final verification
- Clean rebuild (`rm -rf out && npm run compile`) ✔ · `npx tsc --noEmit` ✔ · `npm test` ✔ (33 passed, 0 failed, 653 ms) · `make vsix` ✔ (`freellmapi-vscode-0.2.0.vsix`)
- All tasks T-01…T-15 are [x]; AC-1…AC-6 (Revision 2) each covered by passing tests

Review iteration 1: CHANGES REQUESTED — 4 tasks added (R-01..R-04)

Status: BUILD PENDING

## Run 3 — 2026-12-15T14:00 (Review adjustments R-01..R-04)
Base commit: 3497412 (branch `fix/freellmapi-communication`)
Toolchain: TypeScript 5.9 · typecheck `npx tsc --noEmit` · build `npm run compile` · test `npm test` · package `make vsix`
Baseline: tsc ✔ · tests 33 passed / 0 failed

### R-01 Clean HEAD commit integrity — DONE
- Files: src/usageStatus.ts, test/usageStatus.test.cjs, src/provider.ts, deleted src/chatParticipant.ts & test/chatParticipant.test.cjs
- Review: Spec ✅ (F-01, NFR-3) · Code quality ✅
- Checks: tsc ✔ test ✔ (33 passed)
- Commit: `chore(usage): commit pending UsageStatus and provider changes for clean HEAD [R-01]`

### R-02..R-04 Review adjustment fixes & tests — DONE
- Files: src/terminalUtils.ts, src/terminalWatcher.ts, test/terminalUtils.test.cjs, test/terminalWatcher.test.cjs
- Fixes: redacted `commandLine` secrets in `emitError`, case-insensitive standalone `Bearer` redaction, stream drain (`STREAM_DRAIN_MS = 150`) before exit error, SSE fallback (`extractSseCompletionText`) in `fetchFixTips`
- Tests: 4 new tests covering commandLine redaction, missing API key -> Configure, HTTP 401 redacted log + Fix in Chat fallback, live cooldown suppression, empty `fixLastError()`, `sendText` fallback, fast-exit stream drain, and SSE fallback
- Review: Spec ✅ (F-02..F-06) · Code quality ✅
- Checks: clean rebuild ✔ · tsc ✔ · test ✔ (37 passed, 0 failed, 949 ms) · make vsix ✔ (`freellmapi-vscode-0.2.0.vsix`, 56.76 KB)
- Commit: `fix(terminal): redact commandLine, drain stream on exit, add SSE fallback and tests [R-02][R-03][R-04]`

### Final verification (Run 3)
- Clean rebuild (`rm -rf out && npm run compile`) ✔ · `npx tsc --noEmit` ✔ · `npm test` ✔ (37 passed / 0 failed, 949 ms) · `make vsix` ✔ (`freellmapi-vscode-0.2.0.vsix`)
- Working tree clean; all tasks T-01..T-15 and R-01..R-04 are [x]

Review iteration 2: CHANGES REQUESTED — 1 task added (R-05)

Status: BUILD PENDING

## Run 4 — 2026-12-15T14:17 (R-05 + T-16)
Base commit: 02bfe2d (branch `fix/freellmapi-communication`)

### R-05 Fix drain-window live-trigger race & flaky test cooldown — DONE
- Files: src/terminalWatcher.ts, test/terminalWatcher.test.cjs
- Fixes: added `ExecutionState.ending` guard in `scheduleLiveTrigger`, set `state.ended = true` in `dispose()`, case-insensitive `content-type` SSE check, stabilized `cooldownMs` (500 ms) in tests
- Checks: 3 consecutive `npm test` runs ✔ (39 passed / 0 failed each)

### T-16 Extract only the error section from terminal output — DONE
- Files: src/terminalUtils.ts, src/terminalWatcher.ts, test/terminalUtils.test.cjs, test/terminalWatcher.test.cjs, docs/spec.md, docs/tasks.md
- Feature: `extractErrorSection` slices only up to 3 lines before the first error through the error/stack-trace block (capped at 40 lines / 3,000 chars; fallback last 20 lines if no pattern matches)
- Tests: 2 new tests proving noisy build logs are stripped in both unit and `TerminalErrorWatcher` Chat handoff flows
- Commit: `feat(terminal): fix drain race and extract only the error section [R-05][T-16]`

### Final verification (Run 4)
- Clean rebuild (`rm -rf out && npm run compile`) ✔ · `npx tsc --noEmit` ✔ · 3x `npm test` ✔ (39 passed / 0 failed) · `make vsix` ✔ (`freellmapi-vscode-0.2.0.vsix`, 57.33 KB)
- Working tree clean; all tasks T-01..T-16 and R-01..R-05 are [x]

Status: BUILD PASSED
