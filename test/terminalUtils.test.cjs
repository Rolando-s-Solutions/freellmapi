const assert = require('node:assert/strict');
const test = require('node:test');
const {
	buildTerminalFixPrompt,
	createOutputBuffer,
	extractErrorSection,
	matchesErrorPattern,
	parseFixTipsResponse,
	redactSecrets,
	shouldTriggerOnExit,
	stripAnsi
} = require('../out/terminalUtils.js');

test('stripAnsi removes CSI colors, OSC 633 shell markers, and CR noise (AC-2)', () => {
	const raw = '\x1b]633;C\x07\x1b[31mError:\x1b[0m failed\r\n\x1b]633;D;1\x1b\\line 2\r';
	assert.equal(stripAnsi(raw), 'Error: failed\nline 2');
});

test('redactSecrets masks API keys, Bearer tokens, provider keys, and env secrets (AC-2)', () => {
	const raw = [
		'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc.def',
		'standalone bearer myLowerCaseToken12345',
		'API_KEY=supersecretvalue123',
		'DB_PASSWORD="my-password!"',
		'token: sk-proj-1234567890abcdef',
		'ghp_1234567890abcdefghijklmnop',
		'AIzaSyD-1234567890abcdefghijklmno',
		'custom key: freellmapi-my-secret-key'
	].join('\n');

	const sanitized = redactSecrets(raw, ['freellmapi-my-secret-key']);
	assert.doesNotMatch(sanitized, /eyJhbGciOi/);
	assert.doesNotMatch(sanitized, /myLowerCaseToken12345/);
	assert.doesNotMatch(sanitized, /supersecretvalue123/);
	assert.doesNotMatch(sanitized, /my-password!/);
	assert.doesNotMatch(sanitized, /sk-proj-1234567890abcdef/);
	assert.doesNotMatch(sanitized, /ghp_1234567890/);
	assert.doesNotMatch(sanitized, /AIzaSyD-/);
	assert.doesNotMatch(sanitized, /freellmapi-my-secret-key/);
	assert.match(sanitized, /Authorization: Bearer \[redacted\]/);
	assert.match(sanitized, /API_KEY=\[redacted\]/);
});

test('createOutputBuffer caps lines and characters while returning newly completed lines (AC-2)', () => {
	const buf = createOutputBuffer(3, 25);
	assert.deepEqual(buf.append('one\ntwo\n'), ['one', 'two']);
	assert.deepEqual(buf.append('three'), []);
	assert.deepEqual(buf.append('\nfour\nfive\n'), ['three', 'four', 'five']);
	assert.equal(buf.getText(), 'three\nfour\nfive');

	const charBuf = createOutputBuffer(100, 10);
	charBuf.append('123456789012345');
	assert.equal(charBuf.getText().length, 10);
	assert.equal(charBuf.getText(), '6789012345');
});

test('matchesErrorPattern detects built-in errors, honors custom patterns, and ignores invalid regexes (AC-4)', () => {
	assert.equal(matchesErrorPattern('TypeError: Cannot read properties of undefined'), true);
	assert.equal(matchesErrorPattern('npm ERR! code ENOENT'), true);
	assert.equal(matchesErrorPattern('Traceback (most recent call last):'), true);
	assert.equal(matchesErrorPattern('src/index.ts(12,5): error TS2322: Type string is not assignable'), true);
	assert.equal(matchesErrorPattern('panic: runtime error: invalid memory address'), true);
	assert.equal(matchesErrorPattern('Compiled successfully with 0 errors.'), false);
	assert.equal(matchesErrorPattern('Listening on http://localhost:3000'), false);

	assert.equal(matchesErrorPattern('CUSTOM_BOOM happened', ['CUSTOM_BOOM']), true);
	assert.equal(matchesErrorPattern('normal log', ['[unclosed-regex']), false);
});

test('shouldTriggerOnExit triggers only on non-zero non-SIGINT exit codes (AC-3)', () => {
	assert.equal(shouldTriggerOnExit(1), true);
	assert.equal(shouldTriggerOnExit(2), true);
	assert.equal(shouldTriggerOnExit(127), true);
	assert.equal(shouldTriggerOnExit(0), false);
	assert.equal(shouldTriggerOnExit(130), false);
	assert.equal(shouldTriggerOnExit(undefined), false);
});

test('buildTerminalFixPrompt instructs agent to fix the failing file and lists detected file locations (AC-5)', () => {
	const exitPrompt = buildTerminalFixPrompt({
		commandLine: 'npm test',
		cwd: '/workspace/app',
		exitCode: 1,
		output: 'AssertionError: expected 1 to equal 2\n    at check (src/math.ts:14:9)',
		trigger: 'exit',
		timestamp: 1000
	});
	assert.match(exitPrompt, /Fix this terminal error directly in the file\(s\)/);
	assert.match(exitPrompt, /`npm test`/);
	assert.match(exitPrompt, /\/workspace\/app/);
	assert.match(exitPrompt, /`src\/math\.ts:14`/);
	assert.match(exitPrompt, /Exit code: 1/);
	assert.match(exitPrompt, /AssertionError: expected 1 to equal 2/);

	const streamPrompt = buildTerminalFixPrompt({
		commandLine: 'npm run dev',
		output: 'SyntaxError: Unexpected token',
		trigger: 'stream',
		timestamp: 2000
	});
	assert.match(streamPrompt, /running process/);
	assert.match(streamPrompt, /SyntaxError: Unexpected token/);
});

test('parseFixTipsResponse parses plain JSON, fenced JSON, and falls back on markdown prose (AC-6)', () => {
	const plain = parseFixTipsResponse(JSON.stringify({
		summary: 'Missing dependency.',
		tips: ['Install lodash', 'Re-run build'],
		suggestedCommand: 'npm install lodash'
	}));
	assert.equal(plain.summary, 'Missing dependency.');
	assert.deepEqual(plain.tips, ['Install lodash', 'Re-run build']);
	assert.equal(plain.suggestedCommand, 'npm install lodash');

	const fenced = parseFixTipsResponse('```json\n{"summary":"Port in use","tips":["Stop process on 3000"],"suggestedCommand":null}\n```');
	assert.equal(fenced.summary, 'Port in use');
	assert.deepEqual(fenced.tips, ['Stop process on 3000']);
	assert.equal(fenced.suggestedCommand, undefined);

	const fallback = parseFixTipsResponse('The build failed because `foo.ts` has a typo.\n- Fix the import path.');
	assert.match(fallback.summary, /typo/);
	assert.equal(fallback.suggestedCommand, undefined);
	assert.match(fallback.rawMarkdown, /Fix the import path/);
});

test('extractErrorSection trims noisy preceding logs and keeps only the error section (T-16)', () => {
	const noisyLogs = Array.from({ length: 30 }, (_, i) => `[info] compiling file ${i + 1}.ts`);
	const errorBlock = [
		'TypeError: Cannot read properties of undefined (reading "id")',
		'    at parseUser (src/user.ts:14:9)',
		'    at main (src/index.ts:42:3)'
	];
	const fullOutput = [...noisyLogs, ...errorBlock].join('\n');
	const extracted = extractErrorSection(fullOutput);

	assert.doesNotMatch(extracted, /compiling file 1\.ts/);
	assert.doesNotMatch(extracted, /compiling file 20\.ts/);
	assert.match(extracted, /compiling file 28\.ts/);
	assert.match(extracted, /TypeError: Cannot read properties of undefined/);
	assert.match(extracted, /at main \(src\/index\.ts:42:3\)/);

	// Fallback when no error pattern matches: returns last 20 lines only.
	const plainLines = Array.from({ length: 35 }, (_, i) => `step ${i + 1}`);
	const plainExtracted = extractErrorSection(plainLines.join('\n'));
	assert.doesNotMatch(plainExtracted, /\bstep 1\b/);
	assert.doesNotMatch(plainExtracted, /\bstep 15\b/);
	assert.match(plainExtracted, /\bstep 16\b/);
	assert.match(plainExtracted, /\bstep 35\b/);
});
