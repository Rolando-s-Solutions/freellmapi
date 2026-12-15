export interface TerminalErrorContext {
	commandLine: string;
	cwd?: string;
	exitCode?: number;
	output: string;
	trigger: 'exit' | 'stream';
	timestamp: number;
}

export interface TerminalFixTips {
	summary: string;
	tips: string[];
	suggestedCommand?: string;
	rawMarkdown: string;
}

export interface OutputBuffer {
	append(chunk: string): string[];
	getText(): string;
}

const DEFAULT_MAX_LINES = 100;
const DEFAULT_MAX_CHARS = 8_000;
const ERROR_CONTEXT_BEFORE = 3;
const ERROR_SECTION_MAX_LINES = 40;
const ERROR_SECTION_MAX_CHARS = 3_000;
const FALLBACK_TAIL_LINES = 20;

/** Removes CSI/OSC/VT100 terminal escape sequences and normalizes CRLF to LF. */
// eslint-disable-next-line no-control-regex
const OSC_PATTERN = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
// eslint-disable-next-line no-control-regex
const CSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]/g;
// eslint-disable-next-line no-control-regex
const ESC_SINGLE_PATTERN = /\x1b[@-Z\\-_]/g;

const BUILTIN_ERROR_PATTERNS: readonly RegExp[] = [
	/\b(?:TypeError|ReferenceError|SyntaxError|RangeError|EvalError|URIError|AssertionError)\b/,
	/\bError:/,
	/\bERR!/,
	/Traceback \(most recent call last\):/,
	/\bFATAL\b/,
	/\bpanic:/,
	/\berror TS\d+\b/,
	/\bFAILED\b/,
	/\bException:/
];

export function stripAnsi(input: string): string {
	return input
		.replace(OSC_PATTERN, '')
		.replace(CSI_PATTERN, '')
		.replace(ESC_SINGLE_PATTERN, '')
		.replace(/\r\n/g, '\n')
		.replace(/\r/g, '');
}

export function redactSecrets(input: string, extraSecrets: readonly string[] = []): string {
	let result = input;
	for (const secret of extraSecrets) {
		if (secret && secret.length > 0) {
			result = result.replaceAll(secret, '[redacted]');
		}
	}
	result = result
		.replace(/(Authorization:\s*Bearer\s+)[^\s'"]+/gi, '$1[redacted]')
		.replace(/(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[redacted]')
		.replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{10,}|AIza[0-9A-Za-z_-]{10,}|freellmapi-[A-Za-z0-9_-]{8,})\b/g, '[redacted]')
		.replace(/(\b[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)[A-Z0-9_]*\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s]+)/gi, '$1[redacted]');
	return result;
}

export function createOutputBuffer(
	maxLines = DEFAULT_MAX_LINES,
	maxChars = DEFAULT_MAX_CHARS
): OutputBuffer {
	const lines: string[] = [];
	let partial = '';

	const trim = (): void => {
		while (lines.length > maxLines) {
			lines.shift();
		}
		const combined = partial.length > 0 ? [...lines, partial].join('\n') : lines.join('\n');
		if (combined.length > maxChars) {
			const tail = combined.slice(combined.length - maxChars);
			const parts = tail.split('\n');
			lines.length = 0;
			if (partial.length > 0) {
				partial = parts.pop() ?? '';
				lines.push(...parts);
			} else {
				lines.push(...parts);
			}
			while (lines.length > maxLines) {
				lines.shift();
			}
		}
	};

	return {
		append(chunk: string): string[] {
			const clean = stripAnsi(chunk);
			if (!clean) {
				return [];
			}
			const combined = partial + clean;
			const segments = combined.split('\n');
			partial = segments.pop() ?? '';
			const completed: string[] = [];
			for (const line of segments) {
				lines.push(line);
				completed.push(line);
			}
			trim();
			return completed;
		},
		getText(): string {
			const all = partial.length > 0 ? [...lines, partial] : lines;
			return all.join('\n').trim();
		}
	};
}

export function matchesErrorPattern(line: string, customPatterns: readonly string[] = []): boolean {
	const text = line.trim();
	if (!text) {
		return false;
	}
	if (BUILTIN_ERROR_PATTERNS.some(pattern => pattern.test(text))) {
		return true;
	}
	for (const raw of customPatterns) {
		if (!raw || typeof raw !== 'string') {
			continue;
		}
		try {
			if (new RegExp(raw).test(text)) {
				return true;
			}
		} catch {
			// Ignore malformed user regex patterns without breaking stream monitoring.
		}
	}
	return false;
}

export function shouldTriggerOnExit(exitCode: number | undefined): boolean {
	return typeof exitCode === 'number' && Number.isFinite(exitCode) && exitCode !== 0 && exitCode !== 130;
}

/**
 * Extracts only the error section (up to 3 context lines before the first matching error line
 * through the error/stack-trace block, capped at 40 lines / 3,000 chars). Falls back to the
 * last 20 lines when a non-zero exit produced no explicit error pattern match.
 */
export function extractErrorSection(
	output: string,
	customPatterns: readonly string[] = []
): string {
	const trimmed = output.trim();
	if (!trimmed) {
		return '';
	}
	const lines = trimmed.split('\n');
	const firstErrorIndex = lines.findIndex(line => matchesErrorPattern(line, customPatterns));

	let selected: string[];
	if (firstErrorIndex === -1) {
		selected = lines.slice(-FALLBACK_TAIL_LINES);
	} else {
		const start = Math.max(0, firstErrorIndex - ERROR_CONTEXT_BEFORE);
		selected = lines.slice(start);
		if (selected.length > ERROR_SECTION_MAX_LINES) {
			// Keep the head of the error block if it fits, or the most recent error block near the tail.
			const lastErrorOffset = findLastErrorIndex(selected, customPatterns);
			if (lastErrorOffset >= ERROR_SECTION_MAX_LINES) {
				selected = selected.slice(Math.max(0, lastErrorOffset - ERROR_CONTEXT_BEFORE), lastErrorOffset - ERROR_CONTEXT_BEFORE + ERROR_SECTION_MAX_LINES);
			} else {
				selected = selected.slice(0, ERROR_SECTION_MAX_LINES);
			}
		}
	}

	let text = selected.join('\n').trim();
	if (text.length > ERROR_SECTION_MAX_CHARS) {
		text = text.slice(text.length - ERROR_SECTION_MAX_CHARS).trim();
	}
	return text;
}

function findLastErrorIndex(lines: readonly string[], customPatterns: readonly string[]): number {
	for (let i = lines.length - 1; i >= 0; i -= 1) {
		if (matchesErrorPattern(lines[i], customPatterns)) {
			return i;
		}
	}
	return -1;
}

const FILE_LOCATION_PATTERNS: readonly RegExp[] = [
	// TypeScript/MSVC: src/index.ts(12,5)
	/([A-Za-z0-9_./-]+\.[A-Za-z0-9]+)\((\d+)(?:,\d+)?\)/g,
	// Python: File "/path/app.py", line 12
	/File "([^"]+)", line (\d+)/g,
	// JS/TS/Go/Rust/GCC: src/user.ts:14:9 or /abs/path/app.js:12
	/(?:^|[\s(])((?:\/|\.{1,2}\/|[A-Za-z0-9_-]+\/)[A-Za-z0-9_./-]+\.[A-Za-z0-9]+):(\d+)(?::\d+)?/g
];

export function extractErrorFileLocations(output: string): string[] {
	const found = new Set<string>();
	for (const pattern of FILE_LOCATION_PATTERNS) {
		pattern.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = pattern.exec(output)) !== null) {
			const filePath = match[1];
			const line = match[2];
			if (!filePath || filePath.startsWith('node:') || filePath.includes('node_modules/')) {
				continue;
			}
			found.add(line ? `${filePath}:${line}` : filePath);
			if (found.size >= 5) {
				return [...found];
			}
		}
	}
	return [...found];
}

export function buildTerminalFixPrompt(error: TerminalErrorContext): string {
	const command = error.commandLine.trim() || '(unknown command)';
	const status = error.trigger === 'exit' && typeof error.exitCode === 'number'
		? `Exit code: ${error.exitCode}`
		: 'Status: error detected in running process';
	const fileLocations = extractErrorFileLocations(error.output);
	const lines = [
		'Fix this terminal error directly in the file(s) where it occurs. Inspect the referenced file(s), apply the minimal code fix directly to the file, and briefly summarize what you changed.',
		'',
		`- Command: \`${command}\``,
		...(error.cwd ? [`- Working directory: \`${error.cwd}\``] : []),
		...(fileLocations.length > 0 ? [`- Referenced file(s): ${fileLocations.map(loc => `\`${loc}\``).join(', ')}`] : []),
		`- ${status}`,
		'',
		'```text',
		error.output || '(no output captured)',
		'```'
	];
	return lines.join('\n');
}

export function parseFixTipsResponse(rawText: string): TerminalFixTips {
	const trimmed = rawText.trim();
	const jsonCandidate = extractJsonBlock(trimmed);
	if (jsonCandidate) {
		try {
			const parsed: unknown = JSON.parse(jsonCandidate);
			if (isRecord(parsed)) {
				const summary = typeof parsed.summary === 'string' && parsed.summary.trim().length > 0
					? parsed.summary.trim()
					: 'Error analysis';
				const tips = Array.isArray(parsed.tips)
					? parsed.tips.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map(item => item.trim())
					: [];
				const suggestedCommand = typeof parsed.suggestedCommand === 'string' && parsed.suggestedCommand.trim().length > 0
					? parsed.suggestedCommand.trim()
					: undefined;
				return {
					summary,
					tips,
					suggestedCommand,
					rawMarkdown: formatTipsMarkdown(summary, tips, suggestedCommand)
				};
			}
		} catch {
			// Fall back to raw markdown rendering below.
		}
	}

	const firstLine = trimmed.split('\n').find(line => line.trim().length > 0)?.trim() ?? 'Error analysis';
	return {
		summary: firstLine.slice(0, 200),
		tips: [],
		rawMarkdown: trimmed || 'No fix tips returned.'
	};
}

function extractJsonBlock(text: string): string | undefined {
	const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
	if (fenced?.[1]) {
		return fenced[1].trim();
	}
	if (text.startsWith('{') && text.endsWith('}')) {
		return text;
	}
	return undefined;
}

function formatTipsMarkdown(summary: string, tips: string[], suggestedCommand?: string): string {
	const lines = [summary];
	if (tips.length > 0) {
		lines.push('', ...tips.map(tip => `- ${tip}`));
	}
	if (suggestedCommand) {
		lines.push('', `Suggested command: \`${suggestedCommand}\``);
	}
	return lines.join('\n');
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
