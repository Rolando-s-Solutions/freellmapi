const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');

function createHarness(initialConfig = {}) {
	const configValues = {
		'baseUrl': 'http://127.0.0.1:31415/v1',
		'terminalWatcher.mode': 'dedicated',
		'terminalWatcher.model': 'auto',
		'terminalWatcher.errorPatterns': [],
		...initialConfig
	};

	const listeners = {
		startExec: [],
		endExec: [],
		closeTerm: [],
		configChange: []
	};

	const createdTerminals = [];
	const warningCalls = [];
	const infoCalls = [];
	const executedCommands = [];
	const clipboardWrites = [];
	const outputLines = [];
	let outputShown = 0;
	let nextWarningResult = undefined;
	let warningHandler = undefined;
	let chatOpenError = undefined;
	let storedApiKey = 'freellmapi-test-secret';

	const statusBarItem = {
		text: '',
		tooltip: '',
		command: '',
		shown: false,
		disposed: false,
		show() { this.shown = true; },
		dispose() { this.disposed = true; }
	};

	const outputChannel = {
		appendLine(line) { outputLines.push(line); },
		show() { outputShown += 1; },
		dispose() {}
	};

	const vscode = {
		StatusBarAlignment: { Left: 1, Right: 2 },
		ConfigurationTarget: { Global: 1 },
		window: {
			createStatusBarItem: () => statusBarItem,
			createOutputChannel: () => outputChannel,
			createTerminal: opts => {
				const term = {
					name: opts?.name ?? 'Terminal',
					shown: false,
					sentTexts: [],
					executedShellCommands: [],
					shellIntegration: {
						executeCommand(cmd) {
							term.executedShellCommands.push(cmd);
							return {};
						}
					},
					show() { this.shown = true; },
					sendText(text) { this.sentTexts.push(text); }
				};
				createdTerminals.push(term);
				return term;
			},
			onDidStartTerminalShellExecution: fn => {
				listeners.startExec.push(fn);
				return { dispose() {} };
			},
			onDidEndTerminalShellExecution: fn => {
				listeners.endExec.push(fn);
				return { dispose() {} };
			},
			onDidCloseTerminal: fn => {
				listeners.closeTerm.push(fn);
				return { dispose() {} };
			},
			showWarningMessage: async (message, ...rest) => {
				warningCalls.push({ message, rest });
				if (warningHandler) {
					return warningHandler(message, rest);
				}
				return nextWarningResult;
			},
			showInformationMessage: async (message, ...rest) => {
				infoCalls.push({ message, rest });
				return undefined;
			}
		},
		workspace: {
			getConfiguration: () => ({
				get: (key, fallback) => (key in configValues ? configValues[key] : fallback),
				update: async (key, value) => {
					configValues[key] = value;
					for (const fn of listeners.configChange) {
						fn({ affectsConfiguration: section => section.includes(key) || section === 'freellmapi.terminalWatcher' });
					}
				}
			}),
			onDidChangeConfiguration: fn => {
				listeners.configChange.push(fn);
				return { dispose() {} };
			}
		},
		commands: {
			executeCommand: async (command, ...args) => {
				executedCommands.push({ command, args });
				if (command === 'workbench.action.chat.open' && chatOpenError) {
					throw chatOpenError;
				}
				return undefined;
			}
		},
		env: {
			clipboard: {
				writeText: async text => {
					clipboardWrites.push(text);
				}
			}
		}
	};

	const context = {
		secrets: {
			get: async () => storedApiKey
		}
	};

	const originalLoad = Module._load;
	delete require.cache[require.resolve('../out/terminalWatcher.js')];
	Module._load = function (request, parent, isMain) {
		if (request === 'vscode') {
			return vscode;
		}
		return originalLoad.call(this, request, parent, isMain);
	};

	let TerminalErrorWatcher;
	try {
		({ TerminalErrorWatcher } = require('../out/terminalWatcher.js'));
	} finally {
		Module._load = originalLoad;
	}

	return {
		TerminalErrorWatcher,
		context,
		configValues,
		listeners,
		statusBarItem,
		createdTerminals,
		warningCalls,
		infoCalls,
		executedCommands,
		clipboardWrites,
		outputLines,
		getOutputShown: () => outputShown,
		setNextWarningResult: v => { nextWarningResult = v; },
		setWarningHandler: fn => { warningHandler = fn; },
		setChatOpenError: err => { chatOpenError = err; },
		setApiKey: key => { storedApiKey = key; }
	};
}

function makeExecution(commandLine, chunks, cwd = '/repo') {
	return {
		commandLine: { value: commandLine },
		cwd: { fsPath: cwd },
		async *read() {
			for (const chunk of chunks) {
				yield chunk;
			}
		}
	};
}

test('filters terminals by mode (dedicated / all / off) and cleans up on close (AC-1, AC-3)', async () => {
	const h = createHarness({ 'terminalWatcher.mode': 'dedicated' });
	const watcher = new h.TerminalErrorWatcher(h.context, { debounceMs: 10, cooldownMs: 500 });

	const regularTerm = { name: 'zsh', sentTexts: [] };
	const watchedTerm = watcher.openWatchedTerminal();
	assert.equal(watchedTerm.shown, true);

	// Failing command in regular terminal is ignored in dedicated mode.
	const regExec = makeExecution('npm test', ['Error: fail\n']);
	for (const fn of h.listeners.startExec) { fn({ terminal: regularTerm, execution: regExec }); }
	await new Promise(r => setTimeout(r, 25));
	for (const fn of h.listeners.endExec) { fn({ terminal: regularTerm, execution: regExec, exitCode: 1 }); }
	await new Promise(r => setTimeout(r, 25));
	assert.equal(h.warningCalls.length, 0);

	// Failing command in watched terminal triggers notification.
	const watchedExec = makeExecution('npm test', ['bad stuff\n']);
	for (const fn of h.listeners.startExec) { fn({ terminal: watchedTerm, execution: watchedExec }); }
	await new Promise(r => setTimeout(r, 25));
	for (const fn of h.listeners.endExec) { fn({ terminal: watchedTerm, execution: watchedExec, exitCode: 1 }); }
	await new Promise(r => setTimeout(r, 25));
	assert.equal(h.warningCalls.length, 1);

	// Exit 0 and 130 (SIGINT) do not trigger.
	const okExec = makeExecution('echo ok', ['ok\n']);
	for (const fn of h.listeners.startExec) { fn({ terminal: watchedTerm, execution: okExec }); }
	for (const fn of h.listeners.endExec) { fn({ terminal: watchedTerm, execution: okExec, exitCode: 0 }); }
	const sigintExec = makeExecution('sleep 10', ['^C\n']);
	for (const fn of h.listeners.startExec) { fn({ terminal: watchedTerm, execution: sigintExec }); }
	for (const fn of h.listeners.endExec) { fn({ terminal: watchedTerm, execution: sigintExec, exitCode: 130 }); }
	await new Promise(r => setTimeout(r, 25));
	assert.equal(h.warningCalls.length, 1);

	// Closing watched terminal removes it from dedicated set.
	for (const fn of h.listeners.closeTerm) { fn(watchedTerm); }
	const afterCloseExec = makeExecution('npm test', ['boom\n']);
	for (const fn of h.listeners.startExec) { fn({ terminal: watchedTerm, execution: afterCloseExec }); }
	for (const fn of h.listeners.endExec) { fn({ terminal: watchedTerm, execution: afterCloseExec, exitCode: 1 }); }
	await new Promise(r => setTimeout(r, 25));
	assert.equal(h.warningCalls.length, 1);

	// Switching mode to 'all' watches regular terminals too.
	await watcher.toggleMode(); // dedicated -> all
	assert.equal(h.configValues['terminalWatcher.mode'], 'all');
	const allExec = makeExecution('make', ['failed\n']);
	for (const fn of h.listeners.startExec) { fn({ terminal: regularTerm, execution: allExec }); }
	for (const fn of h.listeners.endExec) { fn({ terminal: regularTerm, execution: allExec, exitCode: 2 }); }
	await new Promise(r => setTimeout(r, 25));
	assert.equal(h.warningCalls.length, 2);

	// Switching mode to 'off' suppresses all notifications.
	await watcher.toggleMode(); // all -> off
	assert.equal(h.configValues['terminalWatcher.mode'], 'off');
	const offExec = makeExecution('make', ['failed\n']);
	for (const fn of h.listeners.startExec) { fn({ terminal: regularTerm, execution: offExec }); }
	for (const fn of h.listeners.endExec) { fn({ terminal: regularTerm, execution: offExec, exitCode: 2 }); }
	await new Promise(r => setTimeout(r, 25));
	assert.equal(h.warningCalls.length, 2);

	watcher.dispose();
});

test('coalesces multi-line live stream errors with debounce and suppresses duplicate exit notification (AC-4)', async () => {
	const h = createHarness({ 'terminalWatcher.mode': 'all' });
	const watcher = new h.TerminalErrorWatcher(h.context, { debounceMs: 25, cooldownMs: 200 });
	const term = { name: 'dev' };

	const exec = makeExecution('npm run dev', [
		'TypeError: Cannot read properties of undefined\n',
		'    at Object.<anonymous> (app.js:12:5)\n',
		'Error: Secondary line\n'
	]);
	for (const fn of h.listeners.startExec) { fn({ terminal: term, execution: exec }); }
	await new Promise(r => setTimeout(r, 70));
	assert.equal(h.warningCalls.length, 1);

	// When the same execution exits non-zero shortly after, no duplicate notification is shown.
	for (const fn of h.listeners.endExec) { fn({ terminal: term, execution: exec, exitCode: 1 }); }
	await new Promise(r => setTimeout(r, 25));
	assert.equal(h.warningCalls.length, 1);

	watcher.dispose();
});

test('Fix in Chat opens workbench.action.chat.open and falls back to clipboard on failure (AC-5)', async () => {
	const h = createHarness({ 'terminalWatcher.mode': 'all' });
	h.setNextWarningResult('Fix in Chat');
	const watcher = new h.TerminalErrorWatcher(h.context, { debounceMs: 10, cooldownMs: 500 });
	const term = { name: 'zsh' };

	const exec = makeExecution('npm test', ['AssertionError: 1 !== 2\n']);
	for (const fn of h.listeners.startExec) { fn({ terminal: term, execution: exec }); }
	await new Promise(r => setTimeout(r, 25));
	for (const fn of h.listeners.endExec) { fn({ terminal: term, execution: exec, exitCode: 1 }); }
	await new Promise(r => setTimeout(r, 30));

	assert.equal(h.executedCommands.length, 1);
	assert.equal(h.executedCommands[0].command, 'workbench.action.chat.open');
	assert.equal(h.executedCommands[0].args[0].isPartialQuery, true);
	assert.equal(h.executedCommands[0].args[0].mode, 'agent');
	assert.match(h.executedCommands[0].args[0].query, /npm test/);
	assert.match(h.executedCommands[0].args[0].query, /AssertionError: 1 !== 2/);

	// Test clipboard fallback via fixLastError when chat command throws.
	h.setChatOpenError(new Error('chat unavailable'));
	h.setNextWarningResult('Fix in Chat');
	await watcher.fixLastError();
	assert.equal(h.clipboardWrites.length, 1);
	assert.match(h.clipboardWrites[0], /npm test/);

	watcher.dispose();
});

test('Get Fix Tips calls FreeLLMAPI and requires modal confirmation before executing suggestedCommand (AC-6)', async () => {
	const h = createHarness({ 'terminalWatcher.mode': 'all', 'terminalWatcher.model': 'auto' });
	const fetchCalls = [];
	const mockFetch = async (url, init) => {
		fetchCalls.push({ url, body: JSON.parse(init.body) });
		return {
			ok: true,
			status: 200,
			headers: new Headers({ 'content-type': 'application/json' }),
			json: async () => ({
				choices: [{
					message: {
						content: JSON.stringify({
							summary: 'Missing lodash dependency.',
							tips: ['Install lodash with npm.'],
							suggestedCommand: 'npm install lodash'
						})
					}
				}]
			})
		};
	};

	const watcher = new h.TerminalErrorWatcher(h.context, { debounceMs: 10, cooldownMs: 500, fetchImpl: mockFetch });
	const term = watcher.openWatchedTerminal();

	// First run: user clicks Get Fix Tips -> Run Suggested Command -> Cancels modal.
	let callIndex = 0;
	h.setWarningHandler(async (_msg, rest) => {
		callIndex += 1;
		if (callIndex === 1) { return 'Get Fix Tips'; }
		if (callIndex === 2) { return 'Run Suggested Command'; }
		// Modal confirmation check
		assert.equal(rest[0]?.modal, true);
		return undefined; // user cancels
	});

	const exec1 = makeExecution('node index.js', ['Error: Cannot find module "lodash"\n']);
	for (const fn of h.listeners.startExec) { fn({ terminal: term, execution: exec1 }); }
	await new Promise(r => setTimeout(r, 25));
	for (const fn of h.listeners.endExec) { fn({ terminal: term, execution: exec1, exitCode: 1 }); }
	await new Promise(r => setTimeout(r, 40));

	assert.equal(fetchCalls.length, 1);
	assert.equal(fetchCalls[0].url, 'http://127.0.0.1:31415/v1/chat/completions');
	assert.equal(fetchCalls[0].body.model, 'auto');
	assert.equal(h.getOutputShown(), 1);
	assert.equal(term.executedShellCommands.length, 0);

	// Second run via fixLastError: user confirms modal -> command executes!
	callIndex = 0;
	h.setWarningHandler(async (_msg, rest) => {
		callIndex += 1;
		if (callIndex === 1) { return 'Get Fix Tips'; }
		if (callIndex === 2) { return 'Run Suggested Command'; }
		assert.equal(rest[0]?.modal, true);
		return 'Run Command';
	});
	await watcher.fixLastError();
	assert.deepEqual(term.executedShellCommands, ['npm install lodash']);

	watcher.dispose();
});

test('redacts inline secrets from commandLine in Chat prompts and FreeLLMAPI payloads (R-02)', async () => {
	const h = createHarness({ 'terminalWatcher.mode': 'all' });
	const fetchBodies = [];
	const mockFetch = async (_url, init) => {
		fetchBodies.push(init.body);
		return {
			ok: true,
			status: 200,
			headers: new Headers({ 'content-type': 'application/json' }),
			json: async () => ({ choices: [{ message: { content: '{"summary":"Auth failed","tips":[]}' } }] })
		};
	};
	h.setNextWarningResult('Get Fix Tips');
	const watcher = new h.TerminalErrorWatcher(h.context, { debounceMs: 10, cooldownMs: 500, fetchImpl: mockFetch });
	const term = { name: 'zsh' };

	const exec = makeExecution('API_KEY=inlineSecret99 curl -H "Authorization: Bearer myToken99999" https://example.test', ['Error: 401\n']);
	for (const fn of h.listeners.startExec) { fn({ terminal: term, execution: exec }); }
	for (const fn of h.listeners.endExec) { fn({ terminal: term, execution: exec, exitCode: 1 }); }
	await new Promise(r => setTimeout(r, 40));

	assert.equal(fetchBodies.length, 1);
	assert.doesNotMatch(fetchBodies[0], /inlineSecret99/);
	assert.doesNotMatch(fetchBodies[0], /myToken99999/);
	assert.match(fetchBodies[0], /API_KEY=\[redacted\]/);

	h.setNextWarningResult('Fix in Chat');
	await watcher.fixLastError();
	const chatQuery = h.executedCommands.find(c => c.command === 'workbench.action.chat.open')?.args[0]?.query ?? '';
	assert.doesNotMatch(chatQuery, /inlineSecret99/);
	assert.doesNotMatch(chatQuery, /myToken99999/);

	watcher.dispose();
});

test('missing API key prompts to Configure and HTTP error logs redacted error with Fix in Chat fallback (R-03)', async () => {
	const h = createHarness({ 'terminalWatcher.mode': 'all' });
	const watcher = new h.TerminalErrorWatcher(h.context, {
		debounceMs: 10,
		cooldownMs: 50,
		fetchImpl: async () => ({
			ok: false,
			status: 401,
			headers: new Headers({ 'content-type': 'application/json' }),
			text: async () => '{"error":{"message":"bad key freellmapi-test-secret"}}'
		})
	});
	const term = { name: 'zsh' };

	// Empty fixLastError shows info message.
	await watcher.fixLastError();
	assert.equal(h.infoCalls.length, 1);

	// Missing API key -> Get Fix Tips -> Configure invokes freellmapi.configure.
	h.setApiKey(undefined);
	let step = 0;
	h.setWarningHandler(async () => {
		step += 1;
		return step === 1 ? 'Get Fix Tips' : 'Configure';
	});
	const exec = makeExecution('npm test', ['fail\n']);
	for (const fn of h.listeners.startExec) { fn({ terminal: term, execution: exec }); }
	for (const fn of h.listeners.endExec) { fn({ terminal: term, execution: exec, exitCode: 1 }); }
	await new Promise(r => setTimeout(r, 40));
	assert.equal(h.executedCommands.some(c => c.command === 'freellmapi.configure'), true);

	// HTTP 401 error -> key redacted in OutputChannel and Fix in Chat fallback works.
	h.setApiKey('freellmapi-test-secret');
	step = 0;
	h.setWarningHandler(async () => {
		step += 1;
		return step === 1 ? 'Get Fix Tips' : 'Fix in Chat';
	});
	await watcher.fixLastError();
	const logged = h.outputLines.join('\n');
	assert.match(logged, /\[redacted\]/);
	assert.doesNotMatch(logged, /freellmapi-test-secret/);
	assert.equal(h.executedCommands.some(c => c.command === 'workbench.action.chat.open'), true);

	watcher.dispose();
});

test('enforces live cooldown suppression and sendText fallback when shellIntegration is absent (R-03)', async () => {
	const h = createHarness({ 'terminalWatcher.mode': 'all' });
	const mockFetch = async () => ({
		ok: true,
		status: 200,
		headers: new Headers({ 'content-type': 'application/json' }),
		json: async () => ({
			choices: [{ message: { content: '{"summary":"Fix","tips":[],"suggestedCommand":"npm ci"}' } }]
		})
	});
	const watcher = new h.TerminalErrorWatcher(h.context, { debounceMs: 15, cooldownMs: 250, fetchImpl: mockFetch });
	const noShellIntTerm = { name: 'plain', shown: false, sentTexts: [], show() { this.shown = true; }, sendText(t) { this.sentTexts.push(t); } };

	const exec = {
		commandLine: { value: 'npm run dev' },
		cwd: { fsPath: '/repo' },
		async *read() {
			yield 'Error: first failure\n';
			await new Promise(r => setTimeout(r, 40));
			yield 'Error: second failure inside cooldown\n';
			await new Promise(r => setTimeout(r, 40));
		}
	};
	for (const fn of h.listeners.startExec) { fn({ terminal: noShellIntTerm, execution: exec }); }
	await new Promise(r => setTimeout(r, 110));
	// Only 1 live notification despite second error arriving after debounce within cooldownMs.
	assert.equal(h.warningCalls.length, 1);

	// Verify sendText fallback when terminal lacks shellIntegration.
	let step = 0;
	h.setWarningHandler(async () => {
		step += 1;
		if (step === 1) { return 'Get Fix Tips'; }
		if (step === 2) { return 'Run Suggested Command'; }
		return 'Run Command';
	});
	await watcher.fixLastError();
	assert.deepEqual(noShellIntTerm.sentTexts, ['npm ci']);

	watcher.dispose();
});

test('drains trailing stream output on fast exit and supports SSE fallback in fetchFixTips (R-04)', async () => {
	const h = createHarness({ 'terminalWatcher.mode': 'all' });
	const encoder = new TextEncoder();
	const ssePayload = [
		'data: {"choices":[{"delta":{"content":"{\\"summary\\":\\"SSE tip\\","}}]}\n\n',
		'data: {"choices":[{"delta":{"content":"\\"tips\\":[\\"Check env\\"],\\"suggestedCommand\\":null}"}}]}\n\n',
		'data: [DONE]\n\n'
	].join('');
	const mockFetch = async () => ({
		ok: true,
		status: 200,
		headers: new Headers({ 'content-type': 'text/event-stream' }),
		body: new ReadableStream({
			start(controller) {
				controller.enqueue(encoder.encode(ssePayload));
				controller.close();
			}
		})
	});

	let step = 0;
	h.setWarningHandler(async () => {
		step += 1;
		return step === 1 ? 'Get Fix Tips' : undefined;
	});
	const watcher = new h.TerminalErrorWatcher(h.context, { debounceMs: 50, cooldownMs: 200, fetchImpl: mockFetch });
	const term = { name: 'zsh' };

	// Fast-failing command where endExec fires synchronously right after startExec while read() yields asynchronously.
	const fastExec = {
		commandLine: { value: 'node broken.js' },
		cwd: { fsPath: '/repo' },
		async *read() {
			await new Promise(r => setTimeout(r, 15));
			yield 'SyntaxError: trailing stderr line\n';
		}
	};
	for (const fn of h.listeners.startExec) { fn({ terminal: term, execution: fastExec }); }
	for (const fn of h.listeners.endExec) { fn({ terminal: term, execution: fastExec, exitCode: 1 }); }
	await new Promise(r => setTimeout(r, 80));

	const logged = h.outputLines.join('\n');
	assert.match(logged, /SSE tip/);
	assert.match(logged, /Check env/);

	// Confirm the trailing stderr line was captured before emitError ran.
	h.setWarningHandler(async () => 'Fix in Chat');
	await watcher.fixLastError();
	const chatQuery = h.executedCommands.find(c => c.command === 'workbench.action.chat.open')?.args[0]?.query ?? '';
	assert.match(chatQuery, /SyntaxError: trailing stderr line/);

	watcher.dispose();
});

test('sends only the extracted error section rather than noisy preceding console output (T-16)', async () => {
	const h = createHarness({ 'terminalWatcher.mode': 'all' });
	h.setNextWarningResult('Fix in Chat');
	const watcher = new h.TerminalErrorWatcher(h.context, { debounceMs: 10, cooldownMs: 500 });
	const term = { name: 'zsh' };

	const noisyPrefix = Array.from({ length: 25 }, (_, i) => `build info line ${i + 1}\n`).join('');
	const exec = makeExecution('npm run build', [noisyPrefix, 'Error: Module not found: ./missing\n    at build.js:10:2\n']);
	for (const fn of h.listeners.startExec) { fn({ terminal: term, execution: exec }); }
	for (const fn of h.listeners.endExec) { fn({ terminal: term, execution: exec, exitCode: 1 }); }
	await new Promise(r => setTimeout(r, 40));

	const chatQuery = h.executedCommands.find(c => c.command === 'workbench.action.chat.open')?.args[0]?.query ?? '';
	assert.doesNotMatch(chatQuery, /build info line 1\b/);
	assert.doesNotMatch(chatQuery, /build info line 15\b/);
	assert.match(chatQuery, /Error: Module not found: \.\/missing/);
	assert.match(chatQuery, /at build\.js:10:2/);

	watcher.dispose();
});
