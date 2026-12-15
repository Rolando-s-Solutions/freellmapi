const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');

const statusBarItem = {
	text: '',
	tooltip: '',
	command: '',
	show() {},
	dispose() {}
};
let registeredHandler;
const vscode = {
	StatusBarAlignment: { Right: 1 },
	window: {
		createStatusBarItem() {
			return statusBarItem;
		}
	},
	commands: {
		registerCommand(_id, handler) {
			registeredHandler = handler;
			return { dispose() {} };
		}
	},
	workspace: {
		getConfiguration() {
			return { get: (_key, fallback) => fallback };
		},
		onDidChangeConfiguration() {
			return { dispose() {} };
		}
	}
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
	if (request === 'vscode') {
		return vscode;
	}
	return originalLoad.call(this, request, parent, isMain);
};

let parseUsageSummary;
let formatUsageTooltip;
let UsageStatus;
try {
	({ parseUsageSummary, formatUsageTooltip, UsageStatus } = require('../out/usageStatus.js'));
} finally {
	Module._load = originalLoad;
}

test('parses monthly usage and reports remaining per-key caps without inventing a global balance', () => {
	const summary = parseUsageSummary({
		month: '2026-11',
		resetsAt: '2026-12-01T00:00:00.000Z',
		requests: 3,
		tokens: 84,
		byKey: [
			{ platform: 'groq', label: 'work key', tokens: 60, tokenCap: 100 },
			{ platform: 'google', label: 'uncapped', tokens: 20, tokenCap: null },
			{ platform: 'removed', label: 'old key', tokens: 4, tokenCap: null }
		]
	});

	const tooltip = formatUsageTooltip(summary);
	assert.match(tooltip, /84 tokens consumed across 3 requests/);
	assert.match(tooltip, /work key \(groq\): 60 used of 100; 40 remaining/);
	assert.match(tooltip, /uncapped \(google\): 20 used; no monthly token cap/);
	assert.match(tooltip, /old key \(removed\): 4 used; cap unavailable/);
	assert.match(tooltip, /not a single account-wide token allowance/);
});

test('rejects malformed monthly usage and per-key cap data', () => {
	assert.throws(
		() => parseUsageSummary({ month: '2026-11', resetsAt: null, requests: -1, tokens: 4 }),
		/invalid usage response/
	);
	assert.throws(
		() => parseUsageSummary({
			month: '2026-11',
			resetsAt: null,
			requests: 0,
			tokens: 0,
			byKey: [{ platform: 'groq', tokens: 1, tokenCap: 'unlimited' }]
		}),
		/invalid per-key usage data/
	);
});

test('loads usage with the configured unified key and renders it in the status bar', async () => {
	const originalFetch = global.fetch;
	let requestedUrl;
	let requestOptions;
	global.fetch = async (url, options) => {
		requestedUrl = url;
		requestOptions = options;
		return {
			ok: true,
			async json() {
				return { month: '2026-11', resetsAt: null, requests: 2, tokens: 200, byKey: [] };
			}
		};
	};
	try {
		const status = new UsageStatus({
			secrets: { async get() { return 'unified-key'; } }
		});
		await status.refresh();

		assert.equal(requestedUrl, 'http://127.0.0.1:31415/v1/usage');
		assert.equal(requestOptions.headers.Authorization, 'Bearer unified-key');
		assert.match(statusBarItem.text, /200 used/);
		assert.match(statusBarItem.tooltip, /200 tokens consumed across 2 requests/);
		assert.equal(statusBarItem.command, 'freellmapi.refreshUsage');
		assert.equal(typeof registeredHandler, 'function');
		status.dispose();
	} finally {
		global.fetch = originalFetch;
	}
});
