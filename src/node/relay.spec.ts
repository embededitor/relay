import _ from 'lodash';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import WebSocket from 'ws';

import { createRelay } from './index.js';

type ToolResult = {
	content: { text: string; type: string }[];
	isError?: boolean;
};

const secret = 's'.repeat(64);

describe('src/node/relay', () => {
	let base = '';
	let server: ReturnType<ReturnType<typeof createRelay>['listen']>;

	// an MCP tools/call, as an agent makes it, its result
	const callTool = async ({
		args,
		name
	}: {
		args: Record<string, unknown>;
		name: string;
	}): Promise<ToolResult> => {
		const res = await fetch(`${base}/mcp`, {
			body: JSON.stringify({
				id: 1,
				jsonrpc: '2.0',
				method: 'tools/call',
				params: { arguments: args, name }
			}),
			headers: {
				accept: 'application/json, text/event-stream',
				'content-type': 'application/json'
			},
			method: 'POST'
		});
		const text = await res.text();
		const { result }: { result: ToolResult } = JSON.parse(text);

		return result;
	};
	// a link made for the shop's page
	const makeLink = async () => {
		const res = await fetch(`${base}/sessions`, {
			headers: { origin: 'https://shop.example.com' },
			method: 'POST'
		});
		const text = await res.text();
		const session: { link: string; token: string } = JSON.parse(text);

		return session;
	};
	// the editor's socket on the link's token, open, every message it hears kept
	const openEditor = async (token: string) => {
		const socket = new WebSocket(`${base.replace('http', 'ws')}/socket`, [
			'ee-agent',
			token
		]);
		let heard: Record<string, unknown>[] = [];

		socket.on('message', data => {
			const text = `${data}`;

			if (text !== 'pong') {
				heard = [...heard, JSON.parse(text)];
			}
		});
		await once(socket, 'open');

		return {
			heard: () => {
				return heard;
			},
			socket
		};
	};

	beforeAll(async () => {
		const relay = createRelay({
			agentSessionSecret: secret,
			allowedOrigins: ['https://shop.example.com'],
			publicOrigin: null
		});

		server = relay.listen(0);
		await once(server, 'listening');

		const address = server.address();
		const port = address && typeof address === 'object' ? address.port : 0;

		base = `http://127.0.0.1:${port}`;
	});

	afterAll(() => {
		server.close();
	});

	describe('createRelay', () => {
		// who makes a link: a page allowedOrigins names, with CORS for its origin alone, or a backend with the secret
		it.each([
			{
				allowOrigin: 'https://shop.example.com',
				headers: { origin: 'https://shop.example.com' },
				status: 200,
				who: "the shop's page"
			},
			{
				allowOrigin: null,
				headers: { origin: 'https://evil.example.com' },
				status: 403,
				who: "another site's page"
			},
			{
				allowOrigin: null,
				headers: { authorization: `Bearer ${secret}` },
				status: 200,
				who: 'a backend with the secret'
			},
			{
				allowOrigin: null,
				headers: { authorization: `Bearer ${'x'.repeat(64)}` },
				status: 403,
				who: 'a backend with a wrong secret'
			},
			{
				allowOrigin: null,
				headers: {},
				status: 403,
				who: 'a request with neither'
			}
		])(
			'should answer $status to $who asking for a link',
			async ({ allowOrigin, headers, status }) => {
				const res = await fetch(`${base}/sessions`, {
					headers,
					method: 'POST'
				});

				expect([
					res.status,
					res.headers.get('access-control-allow-origin')
				]).toEqual([status, allowOrigin]);
			}
		);

		it("should end the link at the editor's Disconnect, tell the editor, and tell a later call why", async () => {
			const { link, token } = await makeLink();
			const editor = await openEditor(token);
			const closed = once(editor.socket, 'close');
			const res = await fetch(`${base}/sessions/end`, {
				body: JSON.stringify({ token }),
				method: 'POST'
			});
			const [code] = await closed;
			const later = await callTool({
				args: { link },
				name: 'list_commands'
			});

			expect([res.status, code, editor.heard(), later]).toEqual([
				204,
				4000,
				[{ reason: 'DISCONNECTED', type: 'ENDED' }],
				{
					content: [
						{
							text: 'The person disconnected you from their editor. Ask them for a new link if they want you to keep editing.',
							type: 'text'
						}
					],
					isError: true
				}
			]);
		});

		it("should answer a call whose link isn't an Embed Editor link", async () => {
			const res = await callTool({
				args: { link: 'https://example.com/photo.jpg' },
				name: 'list_commands'
			});

			expect(res).toEqual({
				content: [
					{
						text: "That isn't an Embed Editor link. Ask the person to copy the link the editor shows, and pass it whole.",
						type: 'text'
					}
				],
				isError: true
			});
		});

		it("should carry the agent's calls to the editor's socket and its answers back", async () => {
			const { link, token } = await makeLink();
			const editor = await openEditor(token);

			editor.socket.on('message', data => {
				const text = `${data}`;
				const message: { id?: string; type?: string } =
					text === 'pong' ? {} : JSON.parse(text);

				if (message.type === 'CALL') {
					editor.socket.send(
						JSON.stringify({
							content: [{ text: '{"width":3000}', type: 'text' }],
							id: message.id,
							isError: false,
							type: 'RESULT'
						})
					);
				}
			});
			editor.socket.send(
				JSON.stringify({
					commands: [
						{
							description: 'The size.',
							inputSchema: { type: 'object' },
							name: 'read_size'
						}
					],
					type: 'COMMANDS'
				})
			);
			// the commands reach the relay on the socket, the agent's call over HTTP: listed once they landed
			await expect
				.poll(async () => {
					const listed = await callTool({
						args: { link },
						name: 'list_commands'
					});
					const [first] = listed.content;

					return first.text.includes('"name":"read_size"');
				})
				.toEqual(true);

			const ran = await callTool({
				args: { input: {}, link, name: 'read_size' },
				name: 'run_command'
			});

			expect([link, ran.content, editor.heard()]).toEqual([
				`${base}/link#${token}`,
				[{ text: '{"width":3000}', type: 'text' }],
				[
					{ type: 'AGENT_CONNECTED' },
					{
						id: expect.any(String),
						input: {},
						name: 'read_size',
						type: 'CALL'
					}
				]
			]);
			editor.socket.close();
		});

		// Node's server puts a Response of its own in place of the global one, which types no text body with headers of its
		// own: every text answer is typed as the hosted relay's
		it('should type every text answer as plain text, the ones with CORS headers included', async () => {
			const requests = [
				fetch(`${base}/sessions`, {
					headers: { origin: 'https://shop.example.com' }
				}),
				fetch(`${base}/sessions/end`, { body: '{}', method: 'POST' }),
				fetch(`${base}/socket`),
				fetch(`${base}/nope`)
			];
			const res = await Promise.all(requests);
			const answers = _.map(res, ({ headers, status }) => {
				return { status, type: headers.get('content-type') };
			});

			expect(answers).toEqual([
				{ status: 405, type: 'text/plain;charset=UTF-8' },
				{ status: 400, type: 'text/plain;charset=UTF-8' },
				{ status: 400, type: 'text/plain;charset=UTF-8' },
				{ status: 404, type: 'text/plain;charset=UTF-8' }
			]);
		});
	});
});
