# Spec: Terminal Error Watcher & Fix Assistant
Revision: 2
Type: feature
Base commit: 1091fcd
Language/stack: TypeScript 5.9 (ES2022 / Node16), VS Code Extension API (^1.104.0), Node.js built-in test runner (`node:test`)
Commands: build=`npm run compile` · lint=`npx tsc --noEmit` · test=`npm test` · run=`make vsix`

## 1. Context
`freellmapi-vscode` currently registers FreeLLMAPI as a `vscode.LanguageModelChatProvider` (`src/provider.ts`, `src/apiUtils.ts`, `src/extension.ts`) so users can use FreeLLMAPI models in VS Code Chat and Agent mode. Revision 1 fixed VS Code ↔ FreeLLMAPI communication (base commit `1091fcd`).

Users frequently run build commands, test suites, and long-running dev servers/watchers in VS Code terminals and have to manually copy-paste console errors into Chat or search for fixes. Because VS Code `^1.104.0` provides the built-in Terminal Shell Integration API (`window.onDidStartTerminalShellExecution`, `execution.read()`, `window.onDidEndTerminalShellExecution`), the extension can watch terminal output natively with zero runtime dependencies, detect errors, fetch concise fix tips from FreeLLMAPI, or open VS Code Chat pre-filled with a structured fix prompt — while always letting the user decide whether to apply or execute any fix.

## 2. Goals
- G-1: Allow users to watch terminal errors either in a dedicated opt-in watched terminal or across all VS Code terminals via a configurable mode setting and status-bar toggle.
- G-2: Detect both non-zero command exits (ignoring `Ctrl+C` / exit code `130`) and debounced live error patterns during long-running processes (e.g., dev servers, file watchers).
- G-3: Offer non-intrusive, user-controlled remediation actions on every detected error: **Get Fix Tips** (direct FreeLLMAPI analysis with optional confirmed shell command execution) and **Fix in Chat** (pre-filled structured prompt in VS Code Chat).
- G-4: Strip ANSI escape sequences, cap output context, and redact secrets/tokens before sending any terminal output to FreeLLMAPI or Chat.

## 3. Non-goals / Out of scope
- Automatically executing shell commands or modifying workspace files without explicit user confirmation.
- Building a custom Webview terminal emulator or replacing VS Code's built-in terminal renderer.
- Adding runtime npm dependencies (`dependencies` in `package.json` remains empty).
- Supporting terminals where VS Code Shell Integration is unavailable via invasive shell rc-file injection (degrade gracefully with a clear notice when shell integration is not active).

## 4. Functional requirements
- **FR-1 (Watcher Mode & Dedicated Terminal):**
  - Add configuration setting `freellmapi.terminalWatcher.mode` (`"off" | "dedicated" | "all"`, default `"dedicated"`).
  - Add command `freellmapi.openWatchedTerminal` (**FreeLLMAPI: Open Watched Terminal**) that creates and shows a VS Code terminal tracked as a dedicated watched terminal.
  - Add command `freellmapi.toggleTerminalWatcher` (**FreeLLMAPI: Toggle Terminal Watcher**) and a status bar item showing current watcher state (`Off` / `Dedicated` / `All` + pause/cycle on click).
  - Track terminal lifecycle (`window.onDidCloseTerminal`) to clean up closed watched terminals without leaking memory.
- **FR-2 (Output Capture, ANSI Stripping & Secret Redaction):**
  - Subscribe to `window.onDidStartTerminalShellExecution` and `window.onDidEndTerminalShellExecution`.
  - When a terminal is watched (either `mode === "all"` or the terminal was opened via `freellmapi.openWatchedTerminal` while `mode === "dedicated"`), stream `execution.read()` into a bounded ring buffer (max 100 lines / 8,000 characters).
  - Strip ANSI/VT100 escape sequences and OSC shell-integration control codes from captured text.
  - Redact common secret patterns (configured FreeLLMAPI API key, `Bearer <token>`, `sk-...`, `ghp_...`, `AIza...`, and `KEY=/TOKEN=/SECRET=/PASSWORD=` env assignments) before using output in prompts or API calls.
  - Extract only the relevant error section (`extractErrorSection`: up to 3 context lines before the first matching error line through the error/stack-trace block, capped at 40 lines / 3,000 chars; falling back to the last 20 lines if no error pattern matches) instead of sending the entire console log.
- **FR-3 (Exit-Code & Live Error-Pattern Detection):**
  - **Exit-code trigger:** When `onDidEndTerminalShellExecution` fires with a numeric `exitCode !== undefined && exitCode !== 0 && exitCode !== 130`, emit an error event with `{ commandLine, cwd, exitCode, output, trigger: 'exit' }`.
  - **Live stream trigger (long-running processes):** While `execution.read()` is streaming, inspect newly completed lines against built-in error patterns (`Error:`, `ERR!`, `Traceback (most recent call last)`, `SyntaxError`, `TypeError`, `ReferenceError`, `FATAL`, `panic:`, `error TS\d+`, `FAILED`, `Exception:`) plus optional user-configured regexes (`freellmapi.terminalWatcher.errorPatterns`).
  - Debounce/coalesce live stream errors per terminal (wait ~1,500 ms after the first matching line so stack traces finish printing, and enforce a cooldown of 10,000 ms before raising another live notification for the same execution). If a command ends with a non-zero exit code right after a live trigger for the same execution, avoid duplicate notifications.
- **FR-4 (User Notification & Action Choices):**
  - When an error event fires, show a VS Code warning notification (`window.showWarningMessage`) summarizing the command/error with actions:
    - **`Get Fix Tips`**
    - **`Fix in Chat`**
    - **`Dismiss`** (or close)
  - Also store the latest captured error so a command `freellmapi.fixLastTerminalError` (**FreeLLMAPI: Fix Last Terminal Error**) can re-open tips or send to Chat at any time, even after a notification is dismissed.
- **FR-5 (Fix in Chat Prompt Handoff):**
  - Clicking **`Fix in Chat`** builds a structured markdown prompt containing: command line, working directory, exit code (or `"running process"` for live errors), and the sanitized error output block, asking the assistant to explain the root cause and propose minimal fixes.
  - Opens VS Code Chat pre-filled as an editable draft in Agent mode via `vscode.commands.executeCommand('workbench.action.chat.open', { query: prompt, isPartialQuery: true, mode: 'agent' })` so the user can review/modify the prompt before sending (falling back to copying the prompt to clipboard with an info message if the chat command is unavailable).
- **FR-6 (Inline Fix Tips via FreeLLMAPI & Confirmed Command Execution):**
  - Add setting `freellmapi.terminalWatcher.model` (string, default `"auto"`) for which FreeLLMAPI model analyzes terminal errors.
  - Clicking **`Get Fix Tips`** calls `POST {baseUrl}/chat/completions` (non-streaming JSON or reusing `parseJsonCompletion` / `parseEventStream`) with a concise system prompt requesting JSON or structured sections:
    1. Root cause explanation (1–3 sentences)
    2. Actionable fix tips (bullet points)
    3. Optional single suggested shell command (`suggestedCommand`) if a terminal command can resolve the issue.
  - Display the diagnosis and tips in a dedicated **FreeLLMAPI Terminal Assistant** `OutputChannel` (shown automatically) and a quick-pick/notification offering:
    - **`Run Suggested Command`** (only when `suggestedCommand` is present): ALWAYS shows a modal confirmation dialog (`window.showWarningMessage(..., { modal: true }, 'Run Command')`) displaying the exact command before running it in the originating terminal (`shellIntegration.executeCommand` or `terminal.sendText`).
    - **`Open Fix Prompt in Chat`**: hands off the error + tips to VS Code Chat (FR-5) so the user can apply code edits.
  - If FreeLLMAPI is not configured (missing API key), prompt to run `freellmapi.configure` instead of throwing an unhandled error.

## 5. Non-functional requirements
- **NFR-1 (Security & Privacy):** Never send raw unredacted secrets (including the stored `freellmapi.apiKey`) to FreeLLMAPI or VS Code Chat; never execute a suggested command without explicit modal user confirmation.
- **NFR-2 (Performance & Bounded Memory):** Output buffering per terminal execution must stay bounded (≤ 100 lines / ≤ 8 KB) and dispose timers/buffers on terminal close and extension deactivation.
- **NFR-3 (Zero Runtime Dependencies & Verification):** Zero runtime dependencies in `package.json`; `npx tsc --noEmit`, `npm test` (completing in < 5s), and `make vsix` must all pass cleanly.

## 6. Contracts
### API / interfaces
- **New VS Code Commands (`package.json`):**
  - `freellmapi.openWatchedTerminal` — "FreeLLMAPI: Open Watched Terminal"
  - `freellmapi.toggleTerminalWatcher` — "FreeLLMAPI: Toggle Terminal Watcher"
  - `freellmapi.fixLastTerminalError` — "FreeLLMAPI: Fix Last Terminal Error"
- **New VS Code Configuration (`package.json`):**
  - `freellmapi.terminalWatcher.mode`: `"off" | "dedicated" | "all"` (default: `"dedicated"`)
  - `freellmapi.terminalWatcher.model`: `string` (default: `"auto"`)
  - `freellmapi.terminalWatcher.errorPatterns`: `string[]` (default: `[]`, additional JS regex strings)
- **Pure logic module (`src/terminalUtils.ts`):**
  - `stripAnsi(input: string): string`
  - `redactSecrets(input: string, extraSecrets?: readonly string[]): string`
  - `createOutputBuffer(maxLines?: number, maxChars?: number): { append(chunk: string): string[]; getText(): string }`
  - `matchesErrorPattern(line: string, customPatterns?: readonly string[]): boolean`
  - `extractErrorSection(output: string, customPatterns?: readonly string[]): string`
  - `shouldTriggerOnExit(exitCode: number | undefined): boolean`
  - `buildTerminalFixPrompt(error: TerminalErrorContext): string`
  - `parseFixTipsResponse(rawText: string): TerminalFixTips`
- **Watcher controller (`src/terminalWatcher.ts`):**
  - `class TerminalErrorWatcher implements vscode.Disposable`
  - `openWatchedTerminal(): vscode.Terminal`
  - `toggleMode(): Promise<void>`
  - `fixLastError(): Promise<void>`
- **External FreeLLMAPI endpoint consumed (`POST {baseUrl}/chat/completions`):**
  - Request JSON: `{ model, messages: [{ role: 'system', content }, { role: 'user', content }], stream: false }`
  - Response: OpenAI `chat.completion` JSON (or SSE fallback) parsed via existing error redaction (`errorMessageFromResponse`).

### Data model
- `TerminalErrorContext`:
  ```ts
  export interface TerminalErrorContext {
    commandLine: string;
    cwd?: string;
    exitCode?: number;
    output: string;
    trigger: 'exit' | 'stream';
    timestamp: number;
  }
  ```
- `TerminalFixTips`:
  ```ts
  export interface TerminalFixTips {
    summary: string;
    tips: string[];
    suggestedCommand?: string;
    rawMarkdown: string;
  }
  ```

### Errors
- Missing API key when clicking **Get Fix Tips**: offers **"Configure"** button to invoke `freellmapi.configure`.
- Invalid user regex in `freellmapi.terminalWatcher.errorPatterns`: ignored safely without crashing the stream reader.
- FreeLLMAPI HTTP/network failure: surfaces redacted error message in notification and OutputChannel, still allowing **Fix in Chat**.
- `workbench.action.chat.open` failure/unavailability: copies prompt to clipboard and notifies user.

## 7. Implementation & Testing Decisions
### Implementation decisions
- **Challenge 1 — Shell Integration API vs Custom `Pseudoterminal`:**
  - *Alternative considered:* Implement a custom `vscode.Pseudoterminal` spawning `node-pty` or `child_process`.
  - *Decision:* Use VS Code's native Terminal Shell Integration API (`onDidStartTerminalShellExecution` / `execution.read()` / `onDidEndTerminalShellExecution`). A `Pseudoterminal` cannot spawn an interactive PTY without native binary dependencies (`node-pty`), violating NFR-3, whereas Shell Integration works out of the box across zsh/bash/fish/pwsh in VS Code `^1.104.0` and supports both dedicated and all-terminal watching.
- **Challenge 2 — Structured tips parsing (Strict JSON mode vs resilient JSON-with-markdown fallback):**
  - *Alternative considered:* Require `response_format: { type: "json_object" }` on FreeLLMAPI.
  - *Decision:* Instruct the model to reply with a JSON block (`{ summary, tips, suggestedCommand }`), but do NOT send `response_format` (some free upstream models reject it). Parse JSON defensively (stripping markdown code fences if present) and fall back to rendering the raw markdown text as tips if the model replies in plain prose.
- **Challenge 3 — Separating pure logic (`src/terminalUtils.ts`) from VS Code wiring (`src/terminalWatcher.ts`):**
  - *Decision:* Keep all ANSI stripping, ring-buffering, redaction, regex matching, prompt generation, and tip parsing in pure TypeScript (`src/terminalUtils.ts`) so `node:test` can test every edge case fast without mocking the entire VS Code terminal host, and test `TerminalErrorWatcher` debounce/lifecycle behavior with a minimal `vscode` stub in `test/terminalWatcher.test.cjs`.

### Testing decisions
- Unit tests in `test/terminalUtils.test.cjs`:
  - `stripAnsi` removes CSI colors, OSC 633 shell-integration markers, and carriage returns.
  - `redactSecrets` redacts API keys, `Bearer` tokens, `sk-`/`ghp_` tokens, and `SECRET=...` env assignments.
  - `createOutputBuffer` enforces line & character caps, keeping the most recent tail.
  - `matchesErrorPattern` matches standard error lines, ignores normal info/warning lines, honors custom patterns, and safely skips invalid custom regexes.
  - `shouldTriggerOnExit` returns `true` for exit codes `1`, `2`, `127`, and `false` for `0`, `130`, `undefined`.
  - `buildTerminalFixPrompt` includes command, cwd, exit status, and sanitized output.
  - `parseFixTipsResponse` parses clean JSON, fenced JSON, and gracefully falls back on plain markdown.
- Unit tests in `test/terminalWatcher.test.cjs`:
  - Verifies `dedicated` vs `all` vs `off` filtering.
  - Verifies non-zero exit triggers notification while exit `0` and `130` do not.
  - Verifies live stream debounce coalesces multi-line stack traces into one trigger and suppresses duplicate exit trigger for the same execution.
  - Verifies **Run Suggested Command** requires modal confirmation and only runs when confirmed.
  - Verifies **Fix in Chat** invokes `workbench.action.chat.open` with the built prompt.

### Modules / Services affected
- Internal: `package.json`, `README.md`, `src/extension.ts`, `src/terminalUtils.ts` (new), `src/terminalWatcher.ts` (new), `test/terminalUtils.test.cjs` (new), `test/terminalWatcher.test.cjs` (new)
- External dependencies: Local FreeLLMAPI HTTP OpenAI-compatible gateway (`POST /v1/chat/completions`)

## 8. Acceptance criteria
- **AC-1 (FR-1):** Given `freellmapi.terminalWatcher.mode` is `"dedicated"` (default), When the user runs a failing command in a regular terminal vs a terminal opened with `freellmapi.openWatchedTerminal`, Then only the watched terminal triggers error handling; when switched to `"all"`, both trigger; when `"off"`, neither triggers.
- **AC-2 (FR-2):** Given terminal output containing ANSI color codes, OSC 633 markers, >100 lines, and a `Bearer secret-token` + `API_KEY=supersecret`, When buffered and sanitized, Then ANSI/OSC sequences are removed, output is capped to the tail, and secrets are replaced with `[redacted]`.
- **AC-3 (FR-3):** Given a watched command exiting with code `1`, `0`, or `130`, When `onDidEndTerminalShellExecution` fires, Then only exit code `1` triggers an error event.
- **AC-4 (FR-3):** Given a long-running watched command that emits a multi-line `TypeError: ...` stack trace without exiting, When output streams in, Then a single debounced `'stream'` error event fires with the full stack trace snippet and does not spam on subsequent lines within the cooldown window.
- **AC-5 (FR-4, FR-5):** Given a detected terminal error, When the user clicks **Fix in Chat** (or runs `freellmapi.fixLastTerminalError`), Then VS Code Chat opens pre-filled with a structured markdown prompt containing the command, cwd, exit/running state, and sanitized output.
- **AC-6 (FR-4, FR-6):** Given a detected terminal error, When the user clicks **Get Fix Tips**, Then FreeLLMAPI is queried with the configured model (`auto` by default), tips are displayed in the `FreeLLMAPI Terminal Assistant` OutputChannel, and if a `suggestedCommand` is returned, it is ONLY sent to the terminal after the user explicitly confirms a modal dialog showing the exact command.

## 9. Assumptions
- A-1: VS Code Shell Integration is enabled (default in VS Code `^1.104.0` for zsh, bash, fish, and PowerShell).
- A-2: `workbench.action.chat.open` accepts `{ query: string }` in VS Code `^1.104.0` (standard Chat API; clipboard fallback handles environments without Chat UI).

## 10. Open questions
- None (`blocking: no`).

## 11. Risks and trade-offs
- **Shell integration disabled:** If a user explicitly disabled `terminal.integrated.shellIntegration.enabled` or uses an unsupported shell, `onDidStartTerminalShellExecution` will not fire. The watcher will note this in the OutputChannel/tooltip rather than injecting shell hooks.
- **Live pattern false positives:** Broad patterns like `Error:` can occasionally match benign log lines (e.g., `"0 errors"`). Default patterns will avoid matching `0 errors` and use word/colon boundaries, and users can pause watching with one click on the status bar.

## 12. Links
- Design doc: none (Standard inline decisions)
- Decision logs: none
- Source map: none

Approved-by: rolando
Approved-at: 2026-12-15
Status: READY
