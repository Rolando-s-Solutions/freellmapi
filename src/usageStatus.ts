import * as vscode from 'vscode';
import { DEFAULT_BASE_URL, errorMessageFromResponse, normalizeBaseUrl } from './apiUtils';

const API_KEY_SECRET = 'freellmapi.apiKey';
const REFRESH_COMMAND = 'freellmapi.refreshUsage';

interface UsageKey {
	platform: string;
	label: string;
	tokens: number;
	tokenCap: number | null;
}

interface UsageSummary {
	month: string;
	resetsAt: string | null;
	requests: number;
	tokens: number;
	byKey: UsageKey[];
}

export function parseUsageSummary(payload: unknown): UsageSummary {
	if (!isRecord(payload) ||
		typeof payload.month !== 'string' ||
		(payload.resetsAt !== null && typeof payload.resetsAt !== 'string') ||
		!isNonNegativeNumber(payload.requests) ||
		!isNonNegativeNumber(payload.tokens) ||
		(payload.byKey !== undefined && !Array.isArray(payload.byKey))) {
		throw new Error('FreeLLMAPI returned an invalid usage response.');
	}

	const byKey = (payload.byKey ?? []).map((item): UsageKey => {
		if (!isRecord(item) ||
			typeof item.platform !== 'string' ||
			!isNonNegativeNumber(item.tokens) ||
			(item.tokenCap !== null && !isNonNegativeNumber(item.tokenCap))) {
			throw new Error('FreeLLMAPI returned invalid per-key usage data.');
		}
		return {
			platform: item.platform,
			label: typeof item.label === 'string' && item.label.length > 0 ? item.label : 'Provider key',
			tokens: item.tokens,
			tokenCap: item.tokenCap === 0 ? null : item.tokenCap
		};
	});

	return {
		month: payload.month,
		resetsAt: payload.resetsAt,
		requests: payload.requests,
		tokens: payload.tokens,
		byKey
	};
}

export function formatUsageTooltip(usage: UsageSummary): string {
	const lines = [
		`FreeLLMAPI monthly usage (${usage.month})`,
		`${formatNumber(usage.tokens)} tokens consumed across ${formatNumber(usage.requests)} requests`
	];
	if (usage.resetsAt) {
		lines.push(`Resets: ${new Date(usage.resetsAt).toLocaleString()}`);
	}
	if (usage.byKey.length > 0) {
		lines.push('', 'Per-provider-key usage and token caps (reported keys):');
		for (const key of usage.byKey) {
			const used = `${formatNumber(key.tokens)} used`;
			if (key.platform === 'removed') {
				lines.push(`${key.label} (removed): ${used}; cap unavailable`);
			} else if (key.tokenCap === null) {
				lines.push(`${key.label} (${key.platform}): ${used}; no monthly token cap`);
			} else {
				const remaining = Math.max(0, key.tokenCap - key.tokens);
				const overCap = Math.max(0, key.tokens - key.tokenCap);
				lines.push(
					`${key.label} (${key.platform}): ${used} of ${formatNumber(key.tokenCap)}; ` +
					`${formatNumber(remaining)} remaining${overCap > 0 ? `, ${formatNumber(overCap)} over cap` : ''}`
				);
			}
		}
	} else {
		lines.push('', 'No per-provider-key usage was reported.');
	}
	lines.push('', 'This API reports monthly usage and per-key caps, not a single account-wide token allowance. Click to refresh.');
	return lines.join('\n');
}

export class UsageStatus implements vscode.Disposable {
	private readonly statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
	private readonly subscriptions: vscode.Disposable[] = [];
	private refreshPromise: Promise<void> | undefined;

	constructor(private readonly context: vscode.ExtensionContext) {
		this.statusBarItem.command = REFRESH_COMMAND;
		this.statusBarItem.text = '$(sync~spin) FreeLLMAPI usage';
		this.statusBarItem.tooltip = 'Loading monthly token usage…';
		this.statusBarItem.show();
		this.subscriptions.push(
			this.statusBarItem,
			vscode.commands.registerCommand(REFRESH_COMMAND, () => this.refresh()),
			vscode.workspace.onDidChangeConfiguration(event => {
				if (event.affectsConfiguration('freellmapi.baseUrl')) {
					void this.refresh();
				}
			})
		);
		void this.refresh();
	}

	refresh(): Promise<void> {
		if (!this.refreshPromise) {
			this.refreshPromise = this.loadUsage().finally(() => {
				this.refreshPromise = undefined;
			});
		}
		return this.refreshPromise;
	}

	dispose(): void {
		this.subscriptions.forEach(subscription => subscription.dispose());
	}

	private async loadUsage(): Promise<void> {
		this.statusBarItem.text = '$(sync~spin) FreeLLMAPI usage';
		this.statusBarItem.tooltip = 'Loading monthly token usage…';
		this.statusBarItem.command = REFRESH_COMMAND;
		try {
			const apiKey = await this.context.secrets.get(API_KEY_SECRET);
			if (!apiKey) {
				this.statusBarItem.text = '$(key) FreeLLMAPI: Configure';
				this.statusBarItem.tooltip = 'Configure FreeLLMAPI to load monthly usage.';
				this.statusBarItem.command = 'freellmapi.configure';
				return;
			}

			const baseUrl = normalizeBaseUrl(
				vscode.workspace.getConfiguration('freellmapi').get<string>('baseUrl', DEFAULT_BASE_URL)
			);
			const response = await fetch(`${baseUrl}/usage`, {
				headers: { Authorization: `Bearer ${apiKey}` },
				signal: AbortSignal.timeout(10_000)
			});
			if (!response.ok) {
				throw new Error(errorMessageFromResponse(response.status, await response.text(), apiKey));
			}
			const usage = parseUsageSummary(await response.json());
			this.statusBarItem.text = `$(graph-line) FreeLLMAPI: ${formatCompactNumber(usage.tokens)} used`;
			this.statusBarItem.tooltip = formatUsageTooltip(usage);
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			this.statusBarItem.text = '$(warning) FreeLLMAPI usage unavailable';
			this.statusBarItem.tooltip = `Could not load monthly token usage: ${detail}\nClick to retry.`;
		}
	}
}

function formatNumber(value: number): string {
	return new Intl.NumberFormat().format(value);
}

function formatCompactNumber(value: number): string {
	return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
}

function isNonNegativeNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
