import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';

const FEEDBACK_STATE_KEY = 'freellmapi.responseFeedback';
const MAX_FEEDBACK_RECORDS = 500;

interface FeedbackRecord {
	feedbackId: string;
	rating: 'helpful' | 'unhelpful';
	modelId: string;
	timestamp: string;
}

export function createFeedbackChatParticipant(context: vscode.ExtensionContext): vscode.ChatParticipant {
	const participant = vscode.chat.createChatParticipant('freellmapi.chat', async (request, chatContext, response, token) => {
		if (request.model.vendor !== 'freellmapi') {
			throw new Error('Select a FreeLLMAPI model in the Chat model picker to use @FreeLLMAPI.');
		}

		const messages = chatContext.history.map(turn => {
			if (turn instanceof vscode.ChatRequestTurn) {
				return vscode.LanguageModelChatMessage.User(turn.prompt);
			}
			const text = turn.response
				.filter(part => part instanceof vscode.ChatResponseMarkdownPart)
				.map(part => typeof part.value === 'string' ? part.value : part.value.value)
				.join('');
			return vscode.LanguageModelChatMessage.Assistant(text);
		});
		messages.push(vscode.LanguageModelChatMessage.User(request.prompt));

		const result = await request.model.sendRequest(messages, {}, token);
		for await (const text of result.text) {
			response.markdown(text);
		}

		return { metadata: { feedbackId: randomUUID(), modelId: request.model.id } };
	});

	context.subscriptions.push(
		participant,
		participant.onDidReceiveFeedback(event => {
			const metadata = event.result.metadata;
			if (typeof metadata?.feedbackId !== 'string' || typeof metadata.modelId !== 'string') {
				return;
			}

			const record: FeedbackRecord = {
				feedbackId: metadata.feedbackId,
				rating: event.kind === vscode.ChatResultFeedbackKind.Helpful ? 'helpful' : 'unhelpful',
				modelId: metadata.modelId,
				timestamp: new Date().toISOString()
			};
			const records = context.globalState.get<FeedbackRecord[]>(FEEDBACK_STATE_KEY, []);
			void context.globalState.update(
				FEEDBACK_STATE_KEY,
				[...records.filter(item => item.feedbackId !== record.feedbackId).slice(-(MAX_FEEDBACK_RECORDS - 1)), record]
			).then(() => {
				void vscode.window.showInformationMessage('Thanks — your rating was saved locally and was not sent.');
			}, error => {
				void vscode.window.showErrorMessage(
					`Could not save response feedback locally: ${error instanceof Error ? error.message : String(error)}`
				);
			});
		})
	);
	return participant;
}
