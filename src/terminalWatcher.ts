import * as vscode from 'vscode';
import { DEFAULT_BASE_URL, errorMessageFromResponse, normalizeBaseUrl } from './apiUtils';
import {
	buildTerminalFixPrompt,
	createOutputBuffer,
	extractErrorSection,
	matchesErrorPattern,
	OutputBuffer,
	parseFixTipsResponse,
	redactSecrets,
	shouldTriggerOnExit,
	TerminalErrorContext,
	TerminalFixTips
} from './terminalUtils';

const API_KEY_SECRET = 'freellmapi.apiKey';
const TOGGLE_COMMAND = 'freellmapi.toggleTerminalWatcher';
const DEFAULT_DEBOUNCE_MS = 1_500;
const DEFAULT_COOLDOWN_MS = 10_000;
const STREAM_DRAIN_MS = 150;
const REQUEST_TIMEOUT_MS = 30_000;

export type TerminalWatcherMode = 'off' | 'dedicated' | 'all';

const MODE_ORDER: readonly TerminalWatcherMode[] = ['dedicated', 'all', 'off'];

export interface TerminalWatcherOptions {
	debounceMs?: number;
	cooldownMs?: number;
	fetchImpl?: typeof fetch;
}

interface ExecutionState {
	terminal: vscode.Terminal;
	commandLine: string;
	cwd?: string;
	buffer: OutputBuffer;
	streamPromise?: Promise<void>;
	debounceTimer?: ReturnType<typeof setTimeout>;
	lastLiveTriggerAt: number;
	liveTriggered: boolean;
	ending: boolean;
	ended: boolean;
}

const FIX_TIPS_SYSTEM_PROMPT = [
	'You are a concise terminal error assistant inside VS Code.',
	'Given a failing terminal command and its sanitized output, reply with JSON (no prose outside the JSON):',
	'{"summary":"1-2 sentence root cause","tips":["actionable tip 1","actionable tip 2"],"suggestedCommand":"optional single shell command or null"}',
	'Only set suggestedCommand if a single safe shell command can fix or verify the issue; otherwise set it to null.'
].join('\n');

export class TerminalErrorWatcher implements vscode.Disposable {
	private readonly statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99);
	private readonly outputChannel = vscode.window.createOutputChannel('FreeLLMAPI Terminal Assistant');
	private readonly subscriptions: vscode.Disposable[] = [];
	private readonly watchedTerminals = new Set<vscode.Terminal>();
	private readonly activeExecutions = new Map<vscode.TerminalShellExecution, ExecutionState>();
	private readonly debounceMs: number;
	private readonly cooldownMs: number;
	private readonly fetchImpl: typeof fetch;
	private lastError: { context: TerminalErrorContext; terminal?: vscode.Terminal } | undefined;

	constructor(
		private readonly context: vscode.ExtensionContext,
		options: TerminalWatcherOptions = {}
	) {
		this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
		this.cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
		this.fetchImpl = options.fetchImpl ?? fetch;

		this.statusBarItem.command = TOGGLE_COMMAND;
		this.updateStatusBar();
		this.statusBarItem.show();

		this.subscriptions.push(
			this.statusBarItem,
			this.outputChannel,
			vscode.window.onDidStartTerminalShellExecution(event => this.onExecutionStart(event)),
			vscode.window.onDidEndTerminalShellExecution(event => this.onExecutionEnd(event)),
			vscode.window.onDidCloseTerminal(terminal => this.onTerminalClose(terminal)),
			vscode.workspace.onDidChangeConfiguration(event => {
				if (event.affectsConfiguration('freellmapi.terminalWatcher')) {
					this.updateStatusBar();
				}
			})
		);
	}

	openWatchedTerminal(): vscode.Terminal {
		const terminal = vscode.window.createTerminal({ name: 'FreeLLMAPI Watched Terminal' });
		this.watchedTerminals.add(terminal);
		terminal.show();
		if (this.getMode() === 'off') {
			void vscode.workspace.getConfiguration('freellmapi').update(
				'terminalWatcher.mode',
				'dedicated',
				vscode.ConfigurationTarget.Global
			);
		}
		return terminal;
	}

	async toggleMode(): Promise<void> {
		const current = this.getMode();
		const next = MODE_ORDER[(MODE_ORDER.indexOf(current) + 1) % MODE_ORDER.length];
		await vscode.workspace.getConfiguration('freellmapi').update(
			'terminalWatcher.mode',
			next,
			vscode.ConfigurationTarget.Global
		);
		this.updateStatusBar();
	}

	async fixLastError(): Promise<void> {
		if (!this.lastError) {
			void vscode.window.showInformationMessage('FreeLLMAPI has not captured any terminal errors yet.');
			return;
		}
		await this.promptForError(this.lastError.context, this.lastError.terminal);
	}

	dispose(): void {
		for (const state of this.activeExecutions.values()) {
			state.ending = true;
			state.ended = true;
			if (state.debounceTimer) {
				clearTimeout(state.debounceTimer);
			}
		}
		this.activeExecutions.clear();
		this.watchedTerminals.clear();
		this.subscriptions.forEach(subscription => subscription.dispose());
	}

	private getMode(): TerminalWatcherMode {
		const raw = vscode.workspace.getConfiguration('freellmapi').get<string>('terminalWatcher.mode', 'dedicated');
		return raw === 'off' || raw === 'all' || raw === 'dedicated' ? raw : 'dedicated';
	}

	private getModel(): string {
		const raw = vscode.workspace.getConfiguration('freellmapi').get<string>('terminalWatcher.model', 'auto');
		return raw.trim() || 'auto';
	}

	private getCustomErrorPatterns(): string[] {
		const raw = vscode.workspace.getConfiguration('freellmapi').get<unknown>('terminalWatcher.errorPatterns', []);
		return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : [];
	}

	private isTerminalWatched(terminal: vscode.Terminal): boolean {
		const mode = this.getMode();
		if (mode === 'off') {
			return false;
		}
		if (mode === 'all') {
			return true;
		}
		return this.watchedTerminals.has(terminal);
	}

	private updateStatusBar(): void {
		const mode = this.getMode();
		if (mode === 'off') {
			this.statusBarItem.text = '$(eye-closed) FreeLLMAPI Watch: Off';
			this.statusBarItem.tooltip = 'Terminal error watcher is off. Click to switch to Dedicated mode (requires VS Code Shell Integration).';
		} else if (mode === 'all') {
			this.statusBarItem.text = '$(eye) FreeLLMAPI Watch: All';
			this.statusBarItem.tooltip = 'Watching all VS Code terminals for errors. Click to pause (requires VS Code Shell Integration).';
		} else {
			this.statusBarItem.text = '$(terminal) FreeLLMAPI Watch: Dedicated';
			this.statusBarItem.tooltip = 'Watching terminals opened via "FreeLLMAPI: Open Watched Terminal". Click to switch to All terminals.';
		}
	}

	private onTerminalClose(terminal: vscode.Terminal): void {
		this.watchedTerminals.delete(terminal);
		for (const [execution, state] of this.activeExecutions.entries()) {
			if (state.terminal === terminal) {
				if (state.debounceTimer) {
					clearTimeout(state.debounceTimer);
				}
				state.ended = true;
				this.activeExecutions.delete(execution);
			}
		}
		if (this.lastError?.terminal === terminal) {
			this.lastError = { context: this.lastError.context };
		}
	}

	private onExecutionStart(event: vscode.TerminalShellExecutionStartEvent): void {
		if (!this.isTerminalWatched(event.terminal)) {
			return;
		}
		const state: ExecutionState = {
			terminal: event.terminal,
			commandLine: event.execution.commandLine?.value ?? '',
			cwd: event.execution.cwd?.fsPath,
			buffer: createOutputBuffer(),
			lastLiveTriggerAt: 0,
			liveTriggered: false,
			ending: false,
			ended: false
		};
		this.activeExecutions.set(event.execution, state);
		state.streamPromise = this.consumeStream(event.execution, state);
	}

	private async consumeStream(execution: vscode.TerminalShellExecution, state: ExecutionState): Promise<void> {
		try {
			const stream = execution.read();
			for await (const chunk of stream) {
				if (state.ended) {
					break;
				}
				const lines = state.buffer.append(chunk);
				if (lines.length === 0 || !this.isTerminalWatched(state.terminal)) {
					continue;
				}
				const customPatterns = this.getCustomErrorPatterns();
				if (lines.some(line => matchesErrorPattern(line, customPatterns))) {
					this.scheduleLiveTrigger(state);
				}
			}
		} catch {
			// Terminal stream closed or shell integration interrupted.
		}
	}

	private scheduleLiveTrigger(state: ExecutionState): void {
		if (state.ending || state.ended || state.debounceTimer) {
			return;
		}
		const now = Date.now();
		if (state.lastLiveTriggerAt > 0 && now - state.lastLiveTriggerAt < this.cooldownMs) {
			return;
		}
		state.debounceTimer = setTimeout(() => {
			state.debounceTimer = undefined;
			if (state.ending || state.ended || !this.isTerminalWatched(state.terminal)) {
				return;
			}
			state.lastLiveTriggerAt = Date.now();
			state.liveTriggered = true;
			void this.emitError(state, 'stream');
		}, this.debounceMs);
	}

	private onExecutionEnd(event: vscode.TerminalShellExecutionEndEvent): void {
		const state = this.activeExecutions.get(event.execution);
		this.activeExecutions.delete(event.execution);
		if (!state) {
			return;
		}
		state.ending = true;
		if (state.debounceTimer) {
			clearTimeout(state.debounceTimer);
			state.debounceTimer = undefined;
		}
		void this.finalizeExecutionEnd(event, state);
	}

	private async finalizeExecutionEnd(
		event: vscode.TerminalShellExecutionEndEvent,
		state: ExecutionState
	): Promise<void> {
		// Briefly allow execution.read() to drain trailing stderr chunks on fast-failing commands.
		if (state.streamPromise) {
			await Promise.race([
				state.streamPromise,
				new Promise<void>(resolve => setTimeout(resolve, STREAM_DRAIN_MS))
			]);
		}
		state.ended = true;
		if (state.debounceTimer) {
			clearTimeout(state.debounceTimer);
			state.debounceTimer = undefined;
		}
		if (!this.isTerminalWatched(event.terminal)) {
			return;
		}
		if (!shouldTriggerOnExit(event.exitCode)) {
			return;
		}
		// Avoid duplicate notifications when a live error already fired for this exact execution.
		if (state.liveTriggered && Date.now() - state.lastLiveTriggerAt < this.cooldownMs) {
			return;
		}
		await this.emitError(state, 'exit', event.exitCode);
	}

	private async emitError(
		state: ExecutionState,
		trigger: 'exit' | 'stream',
		exitCode?: number
	): Promise<void> {
		const apiKey = await this.context.secrets.get(API_KEY_SECRET);
		const extraSecrets = apiKey ? [apiKey] : [];
		const sanitizedCommand = redactSecrets(state.commandLine || '(unknown command)', extraSecrets);
		const rawOutput = redactSecrets(state.buffer.getText(), extraSecrets);
		const sanitizedOutput = extractErrorSection(rawOutput, this.getCustomErrorPatterns());
		const errorContext: TerminalErrorContext = {
			commandLine: sanitizedCommand,
			cwd: state.cwd,
			exitCode,
			output: sanitizedOutput,
			trigger,
			timestamp: Date.now()
		};
		this.lastError = { context: errorContext, terminal: state.terminal };
		await this.promptForError(errorContext, state.terminal);
	}

	private async promptForError(
		errorContext: TerminalErrorContext,
		terminal?: vscode.Terminal
	): Promise<void> {
		const label = errorContext.commandLine.length > 60
			? `${errorContext.commandLine.slice(0, 57)}...`
			: errorContext.commandLine;
		const message = errorContext.trigger === 'exit' && typeof errorContext.exitCode === 'number'
			? `Terminal command failed (exit ${errorContext.exitCode}): ${label}`
			: `Terminal error detected in running process: ${label}`;

		const selection = await vscode.window.showWarningMessage(message, 'Get Fix Tips', 'Fix in Chat');
		if (selection === 'Get Fix Tips') {
			await this.showFixTips(errorContext, terminal);
		} else if (selection === 'Fix in Chat') {
			await this.openFixInChat(buildTerminalFixPrompt(errorContext));
		}
	}

	private async openFixInChat(prompt: string): Promise<void> {
		try {
			await vscode.commands.executeCommand('workbench.action.chat.open', {
				query: prompt,
				isPartialQuery: true,
				mode: 'agent'
			});
		} catch {
			await vscode.env.clipboard.writeText(prompt);
			void vscode.window.showInformationMessage('Could not open VS Code Chat directly. The fix prompt was copied to your clipboard.');
		}
	}

	private async showFixTips(
		errorContext: TerminalErrorContext,
		terminal?: vscode.Terminal
	): Promise<void> {
		const apiKey = await this.context.secrets.get(API_KEY_SECRET);
		if (!apiKey) {
			const action = await vscode.window.showWarningMessage(
				'FreeLLMAPI is not configured. Configure your API key to get terminal fix tips.',
				'Configure',
				'Fix in Chat'
			);
			if (action === 'Configure') {
				await vscode.commands.executeCommand('freellmapi.configure');
			} else if (action === 'Fix in Chat') {
				await this.openFixInChat(buildTerminalFixPrompt(errorContext));
			}
			return;
		}

		try {
			const tips = await this.fetchFixTips(errorContext, apiKey);
			this.renderTipsToOutput(errorContext, tips);
			await this.offerTipsActions(errorContext, tips, terminal);
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			this.outputChannel.appendLine(`[${new Date().toISOString()}] Failed to fetch fix tips: ${detail}`);
			this.outputChannel.show(true);
			const action = await vscode.window.showWarningMessage(
				`Could not get FreeLLMAPI fix tips: ${detail}`,
				'Fix in Chat'
			);
			if (action === 'Fix in Chat') {
				await this.openFixInChat(buildTerminalFixPrompt(errorContext));
			}
		}
	}

	private async fetchFixTips(errorContext: TerminalErrorContext, apiKey: string): Promise<TerminalFixTips> {
		const baseUrl = normalizeBaseUrl(
			vscode.workspace.getConfiguration('freellmapi').get<string>('baseUrl', DEFAULT_BASE_URL)
		);
		const model = this.getModel();
		const response = await this.fetchImpl(`${baseUrl}/chat/completions`, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${apiKey}`,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				model,
				messages: [
					{ role: 'system', content: FIX_TIPS_SYSTEM_PROMPT },
					{ role: 'user', content: buildTerminalFixPrompt(errorContext) }
				],
				stream: false
			}),
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		});
		if (!response.ok) {
			throw new Error(errorMessageFromResponse(response.status, await response.text(), apiKey));
		}
		const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
		if (contentType.includes('text/event-stream')) {
			const content = await extractSseCompletionText(response.body);
			return parseFixTipsResponse(content);
		}
		const payload: unknown = await response.json();
		const content = extractCompletionText(payload);
		return parseFixTipsResponse(content);
	}

	private renderTipsToOutput(errorContext: TerminalErrorContext, tips: TerminalFixTips): void {
		this.outputChannel.appendLine('────────────────────────────────────────────────────────────');
		this.outputChannel.appendLine(`Command: ${errorContext.commandLine}`);
		if (errorContext.cwd) {
			this.outputChannel.appendLine(`CWD: ${errorContext.cwd}`);
		}
		if (typeof errorContext.exitCode === 'number') {
			this.outputChannel.appendLine(`Exit code: ${errorContext.exitCode}`);
		}
		this.outputChannel.appendLine('');
		this.outputChannel.appendLine(tips.rawMarkdown);
		this.outputChannel.appendLine('');
		this.outputChannel.show(true);
	}

	private async offerTipsActions(
		errorContext: TerminalErrorContext,
		tips: TerminalFixTips,
		terminal?: vscode.Terminal
	): Promise<void> {
		const buttons = tips.suggestedCommand
			? ['Run Suggested Command', 'Open Fix Prompt in Chat']
			: ['Open Fix Prompt in Chat'];
		const summary = tips.suggestedCommand
			? `${tips.summary} Suggested command: ${tips.suggestedCommand}`
			: tips.summary;

		const choice = await vscode.window.showWarningMessage(summary, ...buttons);
		if (choice === 'Open Fix Prompt in Chat') {
			const prompt = `${buildTerminalFixPrompt(errorContext)}\n\nInitial analysis:\n${tips.rawMarkdown}`;
			await this.openFixInChat(prompt);
		} else if (choice === 'Run Suggested Command' && tips.suggestedCommand) {
			await this.confirmAndRunCommand(tips.suggestedCommand, terminal);
		}
	}

	private async confirmAndRunCommand(command: string, terminal?: vscode.Terminal): Promise<void> {
		const confirmed = await vscode.window.showWarningMessage(
			`Run this command in the terminal?\n\n${command}`,
			{ modal: true },
			'Run Command'
		);
		if (confirmed !== 'Run Command') {
			return;
		}
		const target = terminal ?? this.openWatchedTerminal();
		target.show();
		if (target.shellIntegration) {
			target.shellIntegration.executeCommand(command);
		} else {
			target.sendText(command, true);
		}
	}
}

function extractCompletionText(payload: unknown): string {
	if (!isRecord(payload)) {
		throw new Error('FreeLLMAPI returned an invalid response.');
	}
	if (isRecord(payload.error)) {
		const message = typeof payload.error.message === 'string'
			? payload.error.message
			: 'The model returned an error.';
		throw new Error(message);
	}
	const choices = Array.isArray(payload.choices) ? payload.choices : [];
	for (const choice of choices) {
		if (!isRecord(choice) || !isRecord(choice.message)) {
			continue;
		}
		if (typeof choice.message.content === 'string' && choice.message.content.trim().length > 0) {
			return choice.message.content;
		}
		if (typeof choice.message.reasoning === 'string' && choice.message.reasoning.trim().length > 0) {
			return choice.message.reasoning;
		}
	}
	throw new Error('FreeLLMAPI returned an empty response.');
}

async function extractSseCompletionText(stream: ReadableStream<Uint8Array> | null): Promise<string> {
	if (!stream) {
		throw new Error('FreeLLMAPI returned an empty streaming response.');
	}
	const reader = stream.getReader();
	const decoder = new TextDecoder();
	const contentParts: string[] = [];
	const reasoningParts: string[] = [];
	let buffer = '';

	const consumeLine = (line: string): void => {
		if (!line.startsWith('data:')) {
			return;
		}
		const data = line.slice(5).trim();
		if (!data || data === '[DONE]') {
			return;
		}
		const parsed: unknown = JSON.parse(data);
		if (!isRecord(parsed)) {
			return;
		}
		if (isRecord(parsed.error)) {
			const message = typeof parsed.error.message === 'string'
				? parsed.error.message
				: 'The model returned an error.';
			throw new Error(message);
		}
		const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
		for (const choice of choices) {
			if (!isRecord(choice)) {
				continue;
			}
			const delta = isRecord(choice.delta) ? choice.delta : choice.message;
			if (!isRecord(delta)) {
				continue;
			}
			if (typeof delta.content === 'string') {
				contentParts.push(delta.content);
			}
			if (typeof delta.reasoning === 'string') {
				reasoningParts.push(delta.reasoning);
			}
		}
	};

	try {
		while (true) {
			const { value, done } = await reader.read();
			if (done) {
				break;
			}
			buffer += decoder.decode(value, { stream: true });
			let idx: number;
			while ((idx = buffer.indexOf('\n')) !== -1) {
				consumeLine(buffer.slice(0, idx).replace(/\r$/, ''));
				buffer = buffer.slice(idx + 1);
			}
		}
		buffer += decoder.decode();
		if (buffer.length > 0) {
			consumeLine(buffer.replace(/\r$/, ''));
		}
	} finally {
		reader.releaseLock();
	}

	const text = contentParts.join('').trim() || reasoningParts.join('').trim();
	if (!text) {
		throw new Error('FreeLLMAPI returned an empty streaming response.');
	}
	return text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
