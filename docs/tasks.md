# Tasks: Terminal Error Watcher & Fix Assistant
Spec: docs/spec.md (Revision 2)
Base commit: b4e5226

## Task list
- [x] T-01 Default base URL → `http://127.0.0.1:31415/v1`
  - Target: extension config
  - Depends on: —
  - Covers: FR-1 (Rev 1), AC-1 (Rev 1)
  - Files: package.json, src/extension.ts, src/provider.ts, README.md, test/apiUtils.test.cjs
  - Done when: all defaults, input-box placeholders and README examples use `http://127.0.0.1:31415/v1`; a test asserts the exported default constant.

- [x] T-02 Derive `toolCalling` from `supported_parameters`
  - Target: src/apiUtils.ts
  - Depends on: —
  - Covers: FR-2 (Rev 1), AC-2 (Rev 1)
  - Files: src/apiUtils.ts, test/apiUtils.test.cjs
  - Consumes: `GET {baseUrl}/models?execution_status=ready` → `{ data: Array<{ id, supported_parameters?: string[] }> }`
  - Done when: tests prove `auto` and `glm-5.3-flash` → `toolCalling: true`; `fusion` and `deepseek-v4-flash-0731` → `toolCalling: false`.

- [x] T-03 Guard `tools` / `tool_choice` in the request body
  - Target: src/provider.ts
  - Depends on: T-02
  - Covers: FR-3 (Rev 1), AC-2 (Rev 1), NFR-1 (Rev 1)
  - Files: src/provider.ts, test/provider.test.cjs
  - API Contract: `export function buildRequestBody(model: FreeLLMModel, messages: readonly LanguageModelChatRequestMessage[], options: ProvideLanguageModelChatResponseOptions): Record<string, unknown>`
  - Consumes: `POST {baseUrl}/chat/completions` (spec §6)
  - Done when: tests prove `tools` is omitted when `toolCalling=false`, included otherwise, and `tool_choice: 'required'` is set only in Required mode for tool-capable models.

- [x] T-04 Rich content parts and `name` sanitization
  - Target: src/provider.ts
  - Depends on: —
  - Covers: FR-5 (Rev 1), AC-5 (Rev 1)
  - Files: src/provider.ts, test/provider.test.cjs
  - Done when: tests prove `application/json` and `+json` data parts are decoded, `LanguageModelPromptTsxPart` yields text, unknown parts don't throw, and `"GitHub Copilot"` → `"GitHub_Copilot"`.

- [x] T-05 System role mapping
  - Target: src/provider.ts
  - Depends on: T-04
  - Covers: FR-5 (Rev 1), AC-5 (Rev 1)
  - Files: src/provider.ts, test/provider.test.cjs
  - Done when: a test proves a role-3 message is converted to `{ role: 'system', content }` without throwing.

- [x] T-06 `role: 'tool'` conversion and ordering
  - Target: src/provider.ts
  - Depends on: T-04
  - Covers: FR-4 (Rev 1), AC-3 (Rev 1)
  - Files: src/provider.ts, test/provider.test.cjs
  - Done when: a test proves output order assistant(`tool_calls`) → `{ role: 'tool', tool_call_id, content }` → `{ role: 'user', ... }`.

- [x] T-07 Degrade tool history for non-tool models
  - Target: src/provider.ts
  - Depends on: T-02, T-06
  - Covers: FR-4 (Rev 1), AC-4 (Rev 1)
  - Files: src/provider.ts, test/provider.test.cjs
  - Done when: a test proves no `tool_calls` / `role: 'tool'` remain when converting for a model with `toolCalling=false`, with the content preserved as plain text.

- [x] T-08 Resilient SSE stream parsing
  - Target: src/provider.ts
  - Depends on: —
  - Covers: FR-6 (Rev 1), AC-6 (Rev 1)
  - Files: src/provider.ts, test/provider.test.cjs
  - Consumes: SSE `chat.completion.chunk` stream (spec §6)
  - Done when: tests prove a stream containing comments, chunks without `choices`, usage-only chunks, `[DONE]` and reasoning-only deltas produces text without error, and `{ error }` payloads still throw.

- [x] T-09 JSON (non-SSE) completion fallback
  - Target: src/provider.ts
  - Depends on: T-08
  - Covers: FR-6 (Rev 1), AC-6 (Rev 1), NFR-1 (Rev 1)
  - Files: src/provider.ts, test/provider.test.cjs
  - Consumes: `application/json` `chat.completion` object (spec §6)
  - Done when: tests prove `message.content`, `message.reasoning` (fallback) and `message.tool_calls` are reported from a JSON response.

- [x] T-10 Version bump, docs and package build
  - Target: packaging
  - Depends on: T-01, T-02, T-03, T-04, T-05, T-06, T-07, T-08, T-09
  - Covers: NFR-2 (Rev 1), NFR-3 (Rev 1)
  - Files: package.json, README.md
  - Done when: `npm test` is green in < 5s, `npx tsc --noEmit` is clean, version is 0.1.2, and `make vsix` produces `freellmapi-vscode-0.1.2.vsix`.

- [x] T-11 Pure terminal output sanitization, buffering, error detection & prompt/tips parsing
  - Target: src/terminalUtils.ts
  - Depends on: —
  - Covers: FR-2, FR-3, FR-5, FR-6, NFR-1, NFR-2, AC-2, AC-3, AC-4
  - Files: src/terminalUtils.ts, test/terminalUtils.test.cjs
  - API Contract:
    - `export function stripAnsi(input: string): string`
    - `export function redactSecrets(input: string, extraSecrets?: readonly string[]): string`
    - `export function createOutputBuffer(maxLines?: number, maxChars?: number): { append(chunk: string): string[]; getText(): string }`
    - `export function matchesErrorPattern(line: string, customPatterns?: readonly string[]): boolean`
    - `export function shouldTriggerOnExit(exitCode: number | undefined): boolean`
    - `export function buildTerminalFixPrompt(error: TerminalErrorContext): string`
    - `export function parseFixTipsResponse(rawText: string): TerminalFixTips`
  - Done when: unit tests prove ANSI/OSC stripping, secret redaction, bounded 100-line/8 KB ring buffer, built-in + custom regex error matching (safely skipping invalid regexes), exit code filtering (`0`/`130`/`undefined` ignored), structured Chat prompt generation, and JSON/fenced-JSON/markdown tips parsing.

- [x] T-12 Terminal watcher core: mode filtering, shell execution streaming & debounced error detection
  - Target: src/terminalWatcher.ts
  - Depends on: T-11
  - Covers: FR-1, FR-2, FR-3, NFR-2, AC-1, AC-3, AC-4
  - Files: src/terminalWatcher.ts, test/terminalWatcher.test.cjs
  - Consumes: Provider: T-11 (`src/terminalUtils.ts`); VS Code Terminal Shell Integration API (`onDidStartTerminalShellExecution`, `onDidEndTerminalShellExecution`, `onDidCloseTerminal`)
  - Done when: unit tests prove `dedicated`/`all`/`off` mode filtering, cleanup on terminal close, non-zero exit triggers, debounced live stream error coalescing + cooldown, and duplicate suppression when a live-triggered execution exits non-zero.

- [x] T-13 Remediation actions: notification UX, Fix in Chat handoff, FreeLLMAPI tips & confirmed command execution
  - Target: src/terminalWatcher.ts
  - Depends on: T-12
  - Covers: FR-4, FR-5, FR-6, NFR-1, AC-5, AC-6
  - Files: src/terminalWatcher.ts, test/terminalWatcher.test.cjs
  - Consumes: `POST {baseUrl}/chat/completions` (spec §6); `workbench.action.chat.open`
  - Done when: unit tests prove warning notification actions (`Get Fix Tips` / `Fix in Chat`), `fixLastError` replay, Chat open with clipboard fallback, FreeLLMAPI request with configured model (`auto` default) & OutputChannel display, missing-key configure prompt, and modal confirmation gate before executing `suggestedCommand`.

- [x] T-14 Wire commands, settings & status-bar toggle in extension manifest and entrypoint
  - Target: package.json, src/extension.ts
  - Depends on: T-13
  - Covers: FR-1, FR-4, FR-6, AC-1, AC-5, AC-6
  - Files: package.json, src/extension.ts
  - API Contract:
    - Commands: `freellmapi.openWatchedTerminal`, `freellmapi.toggleTerminalWatcher`, `freellmapi.fixLastTerminalError`
    - Settings: `freellmapi.terminalWatcher.mode` (`off | dedicated | all`, default `dedicated`), `freellmapi.terminalWatcher.model` (default `auto`), `freellmapi.terminalWatcher.errorPatterns` (`string[]`, default `[]`)
  - Done when: commands, settings schema, and status-bar toggle are registered and disposed in `activate()`; `npx tsc --noEmit` and `npm test` pass.

- [x] T-15 Update README, bump version (`0.2.0`), and rebuild `.vsix`
  - Target: packaging & docs
  - Depends on: T-14
  - Covers: NFR-3
  - Files: package.json, package-lock.json, README.md
  - Done when: `README.md` documents the Terminal Error Watcher modes, commands, and settings; version is `0.2.0`; `npx tsc --noEmit`, `npm test` (<5s), and `make vsix` (`freellmapi-vscode-0.2.0.vsix`) all pass cleanly.

## Traceability (Revision 2)
| Spec ID | Tasks |
|---|---|
| FR-1 | T-12, T-14 |
| FR-2 | T-11, T-12 |
| FR-3 | T-11, T-12 |
| FR-4 | T-13, T-14 |
| FR-5 | T-11, T-13 |
| FR-6 | T-11, T-13, T-14 |
| NFR-1 | T-11, T-13 |
| NFR-2 | T-11, T-12 |
| NFR-3 | T-15 |
| AC-1 | T-12, T-14 |
| AC-2 | T-11 |
| AC-3 | T-11, T-12 |
| AC-4 | T-11, T-12 |
| AC-5 | T-13, T-14 |
| AC-6 | T-13, T-14 |

## Review adjustments
<!-- sdd-review appends R-xx tasks here -->
- [x] R-01 Ensure clean `HEAD` commit integrity (`UsageStatus` / `provider.ts` / `chatParticipant`)
  - Target: git working tree & build integrity
  - Depends on: T-15
  - Covers: F-01, NFR-3
  - Files: src/usageStatus.ts, test/usageStatus.test.cjs, src/provider.ts, src/chatParticipant.ts (deleted), test/chatParticipant.test.cjs (deleted)
  - Done when: all files referenced by `HEAD:src/extension.ts` are committed and a clean checkout (`git archive` or clean worktree) passes `npx tsc --noEmit` and `npm test`.

- [x] R-02 Redact `commandLine` secrets and case-insensitive `Bearer` tokens
  - Target: src/terminalWatcher.ts, src/terminalUtils.ts
  - Depends on: R-01
  - Covers: F-02, F-06, FR-2, NFR-1, AC-2
  - Files: src/terminalWatcher.ts, src/terminalUtils.ts, test/terminalUtils.test.cjs, test/terminalWatcher.test.cjs
  - Done when: `state.commandLine` is passed through `redactSecrets` in `emitError`, standalone `bearer <token>` is redacted case-insensitively, and unit tests prove inline command secrets are masked in Chat prompts and FreeLLMAPI requests.

- [x] R-03 Add negative-path and edge-case tests for `TerminalErrorWatcher`
  - Target: test/terminalWatcher.test.cjs
  - Depends on: R-02
  - Covers: F-03, F-06, FR-3, FR-4, FR-6, AC-4, AC-6
  - Files: test/terminalWatcher.test.cjs
  - Done when: unit tests prove missing API key (`Configure` prompt -> `freellmapi.configure`), FreeLLMAPI HTTP error (redacted key in OutputChannel + `Fix in Chat` fallback), post-trigger live cooldown suppression, empty `fixLastError()` info message, and `sendText` fallback when `shellIntegration` is absent.

- [x] R-04 Drain stream before exit error & support SSE fallback in `fetchFixTips`
  - Target: src/terminalWatcher.ts
  - Depends on: R-03
  - Covers: F-04, F-05, FR-3, FR-6, NFR-3
  - Files: src/terminalWatcher.ts, test/terminalWatcher.test.cjs
  - Done when: `onExecutionEnd` briefly awaits `consumeStream` completion before ending so fast-failing commands don't lose output, `fetchFixTips` handles `text/event-stream` responses, all tests pass, and `freellmapi-vscode-0.2.0.vsix` is rebuilt.

- [x] R-05 Fix drain-window live-trigger race & flaky test cooldown
  - Target: src/terminalWatcher.ts, test/terminalWatcher.test.cjs
  - Depends on: R-04
  - Covers: F-10, FR-3, AC-6, NFR-3
  - Files: src/terminalWatcher.ts, test/terminalWatcher.test.cjs
  - Done when: `ExecutionState.ending` prevents live triggers during `finalizeExecutionEnd` drain, `dispose()` marks in-flight states `ended = true`, `content-type` SSE check is case-insensitive, `test/terminalWatcher.test.cjs` passes 3 consecutive `npm test` runs with zero flakiness, and `freellmapi-vscode-0.2.0.vsix` is rebuilt.

- [x] T-16 Extract only the error section from terminal output
  - Target: src/terminalUtils.ts, src/terminalWatcher.ts
  - Depends on: R-05
  - Covers: FR-2, AC-2
  - Files: src/terminalUtils.ts, src/terminalWatcher.ts, test/terminalUtils.test.cjs, test/terminalWatcher.test.cjs
  - API Contract: `export function extractErrorSection(output: string, customPatterns?: readonly string[]): string`
  - Done when: unit tests prove noisy build logs before an error are trimmed (keeping up to 3 lines before the error + the error/stack-trace block, capped at 40 lines / 3,000 chars), fallback returns last 20 lines when no pattern matches, and `TerminalErrorWatcher` sends only the extracted error section to Chat and FreeLLMAPI.

Status: TASKS READY
