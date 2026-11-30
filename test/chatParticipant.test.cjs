const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');

class ChatRequestTurn {
	constructor(prompt) {
		this.prompt = prompt;
	}
}

class ChatResponseMarkdownPart {
	constructor(value) {
		this.value = value;
	}
}

class ChatResponseTurn {
	constructor(response) {
		this.response = response;
	}
}

let handler;
let feedbackListener;
const vscode = {
	ChatRequestTurn,
	ChatResponseMarkdownPart,
	ChatResponseTurn,
	ChatResultFeedbackKind: { Unhelpful: 0, Helpful: 1 },
	LanguageModelChatMessage: {
		User: content => ({ role: 'user', content }),
		Assistant: content => ({ role: 'assistant', content })
	},
	chat: {
		createChatParticipant(_id, requestHandler) {
			handler = requestHandler;
			return {
				onDidReceiveFeedback(listener) {
					feedbackListener = listener;
					return { dispose() {} };
				},
				dispose() {}
			};
		}
	},
	window: {
		showInformationMessage() {},
		showErrorMessage(message) {
			throw new Error(message);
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

let createFeedbackChatParticipant;
try {
	({ createFeedbackChatParticipant } = require('../out/chatParticipant.js'));
} finally {
	Module._load = originalLoad;
}

test('streams selected-model responses and stores only local rating metadata', async () => {
	let state;
	const context = {
		subscriptions: [],
		globalState: {
			get(_key, fallback) {
				return state ?? fallback;
			},
			async update(_key, value) {
				state = value;
			}
		}
	};
	createFeedbackChatParticipant(context);

	let sentMessages;
	const chunks = {
		async *[Symbol.asyncIterator]() {
			yield 'A';
			yield 'nswer';
		}
	};
	const output = [];
	const result = await handler({
		prompt: 'Current prompt',
		model: {
			vendor: 'freellmapi',
			id: 'auto',
			async sendRequest(messages) {
				sentMessages = messages;
				return { text: chunks };
			}
		}
	}, {
		history: [
			new ChatRequestTurn('Earlier prompt'),
			new ChatResponseTurn([new ChatResponseMarkdownPart('Earlier answer')])
		]
	}, {
		markdown(value) {
			output.push(value);
		}
	}, {});

	assert.deepEqual(sentMessages, [
		{ role: 'user', content: 'Earlier prompt' },
		{ role: 'assistant', content: 'Earlier answer' },
		{ role: 'user', content: 'Current prompt' }
	]);
	assert.equal(output.join(''), 'Answer');

	feedbackListener({ kind: vscode.ChatResultFeedbackKind.Helpful, result });
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(state.length, 1);
	assert.equal(state[0].rating, 'helpful');
	assert.equal(state[0].modelId, 'auto');
	assert.equal(typeof state[0].timestamp, 'string');
	assert.equal(typeof state[0].feedbackId, 'string');
	assert.deepEqual(Object.keys(state[0]).sort(), ['feedbackId', 'modelId', 'rating', 'timestamp']);

	feedbackListener({ kind: vscode.ChatResultFeedbackKind.Unhelpful, result });
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(state.length, 1);
	assert.equal(state[0].rating, 'unhelpful');
	assert.equal(context.subscriptions.length, 2);
});

test('requires a FreeLLMAPI model for feedback-enabled chat', async () => {
	createFeedbackChatParticipant({ subscriptions: [], globalState: { get() {}, update() {} } });
	await assert.rejects(
		handler({ prompt: 'Hello', model: { vendor: 'other' } }, { history: [] }, { markdown() {} }, {}),
		/Select a FreeLLMAPI model/
	);
});
