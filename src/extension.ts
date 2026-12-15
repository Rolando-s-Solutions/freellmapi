import * as vscode from 'vscode';
import { DEFAULT_BASE_URL, normalizeBaseUrl } from './apiUtils';
import { FreeLLMAPIProvider } from './provider';
import { TerminalErrorWatcher } from './terminalWatcher';
import { UsageStatus } from './usageStatus';

const API_KEY_SECRET = 'freellmapi.apiKey';

export function activate(context: vscode.ExtensionContext): void {
	const provider = new FreeLLMAPIProvider(context);
	const usageStatus = new UsageStatus(context);
	const terminalWatcher = new TerminalErrorWatcher(context);
	context.subscriptions.push(
		vscode.lm.registerLanguageModelChatProvider('freellmapi', provider),
		provider,
		usageStatus,
		terminalWatcher,
		provider.onDidCompleteChatResponse(() => void usageStatus.refresh()),
		vscode.commands.registerCommand('freellmapi.configure', () => configureConnection(context, provider, usageStatus)),
		vscode.commands.registerCommand('freellmapi.openWatchedTerminal', () => {
			terminalWatcher.openWatchedTerminal();
		}),
		vscode.commands.registerCommand('freellmapi.toggleTerminalWatcher', () => terminalWatcher.toggleMode()),
		vscode.commands.registerCommand('freellmapi.fixLastTerminalError', () => terminalWatcher.fixLastError())
	);
}

async function configureConnection(
	context: vscode.ExtensionContext,
	provider: FreeLLMAPIProvider,
	usageStatus: UsageStatus
): Promise<void> {
	const currentUrl = vscode.workspace.getConfiguration('freellmapi').get<string>('baseUrl', DEFAULT_BASE_URL);
	const baseUrl = await vscode.window.showInputBox({
		title: 'Configure FreeLLMAPI',
		prompt: 'Enter the FreeLLMAPI OpenAI-compatible base URL.',
		value: currentUrl,
		placeHolder: DEFAULT_BASE_URL,
		validateInput: value => {
			try {
				normalizeBaseUrl(value);
				return undefined;
			} catch (error) {
				return error instanceof Error ? error.message : 'Enter a valid HTTP or HTTPS URL.';
			}
		}
	});
	if (baseUrl === undefined) {
		return;
	}

	const apiKey = await vscode.window.showInputBox({
		title: 'Configure FreeLLMAPI',
		prompt: 'Enter the unified API key from the FreeLLMAPI dashboard.',
		password: true,
		ignoreFocusOut: true,
		validateInput: value => value.trim().length > 0 ? undefined : 'The API key cannot be empty.'
	});
	if (apiKey === undefined) {
		return;
	}

	const normalizedUrl = normalizeBaseUrl(baseUrl);
	await vscode.workspace.getConfiguration('freellmapi').update(
		'baseUrl',
		normalizedUrl,
		vscode.ConfigurationTarget.Global
	);
	await context.secrets.store(API_KEY_SECRET, apiKey.trim());
	provider.clearModelCache();
	await usageStatus.refresh();
	void vscode.window.showInformationMessage('FreeLLMAPI connection saved. Select a FreeLLMAPI model in the Chat model picker.');
}

export function deactivate(): void {}
