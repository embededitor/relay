import _ from 'lodash';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { describe, expect, it, vi } from 'vitest';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { NOT_A_LINK_TEXT } from './constants.js';
import linkToken from './link-token.js';
import mcp from './mcp.js';
import type { Sessions } from './types.js';

const token = 'k'.repeat(43);
const link = `http://localhost:8787/link#${token}`;

// an MCP client of the relay at `origin`, each of its requests answered by the server as the routes' /mcp answers it, on
// `sessions`
const connect = async ({
	origin,
	sessions
}: {
	origin: string;
	sessions: Sessions;
}) => {
	const client = new Client({ name: 'spec', version: '0.0.0' });
	const transport = new StreamableHTTPClientTransport(
		new URL('/mcp', origin),
		{
			fetch: async (url, init) => {
				const req = new Request(url, init);

				return mcp.handle({ origin, req, sessions });
			}
		}
	);

	await client.connect(transport);

	return client;
};

// the sessions a call reaches, each answer as a spec gives it
const fakeSessions = (answers: Partial<Sessions>): Sessions => {
	return {
		end: vi.fn(),
		list: vi.fn(),
		open: vi.fn(),
		run: vi.fn(),
		socket: vi.fn(),
		...answers
	};
};

describe('src/core/mcp', () => {
	describe('handle', () => {
		// a GET would open a stream nothing writes to, and there is no session to DELETE
		it.each(['GET', 'DELETE'])(
			'should answer a %s with 405, allowing POST alone',
			async method => {
				const req = new Request('http://localhost:8787/mcp', {
					method
				});
				const res = await mcp.handle({
					origin: 'http://localhost:8787',
					req,
					sessions: fakeSessions({})
				});
				const body = await res.json();

				expect({
					allow: res.headers.get('allow'),
					body,
					status: res.status
				}).toEqual({
					allow: 'POST',
					body: {
						error: {
							code: -32000,
							message:
								'Method not allowed: this server takes a POST for each call.'
						},
						id: null,
						jsonrpc: '2.0'
					},
					status: 405
				});
			}
		);

		// a deployed relay's links start with its own address, not the local one
		it("should name the relay's own address in its instructions and in the link each tool takes", async () => {
			for (const origin of [
				'http://localhost:8787',
				'https://relay.example.com'
			]) {
				const client = await connect({
					origin,
					sessions: fakeSessions({})
				});
				const { tools } = await client.listTools();
				const links = _.map(tools, tool => {
					return {
						link: _.get(tool.inputSchema, [
							'properties',
							'link',
							'description'
						]),
						name: tool.name
					};
				});

				expect({
					instructions: client.getInstructions(),
					links
				}).toEqual({
					instructions: [
						"This server drives a person's Embed Editor (an image editor open in their browser tab) through the editor's own commands.",
						`The person gives you a link from the editor, like ${origin}/link#… — call list_commands with it first, then run_command for each command, the link in every call.`,
						'The commands annotate the photo (arrows, texts, boxes), blur or pixelate areas, adjust, filter, crop, frame, undo and save.'
					].join('\n'),
					links: [
						{
							link: `The link the person copied from the editor, as they pasted it (like ${origin}/link#…).`,
							name: 'list_commands'
						},
						{
							link: `The link the person copied from the editor, as they pasted it (like ${origin}/link#…).`,
							name: 'run_command'
						}
					]
				});

				await client.close();
			}
		});

		// a token too short, a link that is no string: checked before the tool's name (the relay reads the token after the #
		// whatever the host before it)
		it("should answer a call whose link is no editor's with why, reaching no session", async () => {
			const list = vi.fn();
			const run = vi.fn();
			const client = await connect({
				origin: 'http://localhost:8787',
				sessions: fakeSessions({ list, run })
			});
			const listed = await client.callTool({
				arguments: { link: 'http://localhost:8787/link#abc' },
				name: 'list_commands'
			});
			const ran = await client.callTool({
				arguments: { input: {}, link: 42, name: 'read_size' },
				name: 'run_command'
			});

			expect(list).not.toHaveBeenCalled();
			expect(run).not.toHaveBeenCalled();
			expect([listed, ran]).toEqual([
				{
					content: [{ text: NOT_A_LINK_TEXT, type: 'text' }],
					isError: true
				},
				{
					content: [{ text: NOT_A_LINK_TEXT, type: 'text' }],
					isError: true
				}
			]);

			await client.close();
		});

		it("should answer list_commands with what the link's session answers, the session named by the token's hash", async () => {
			const list = vi
				.fn()
				.mockResolvedValueOnce({
					content: [
						{
							text: 'The guide, then [{"name":"read_size"}]',
							type: 'text'
						}
					],
					isError: false
				})
				.mockResolvedValueOnce({
					content: [
						{
							text: 'This editor link expired. Ask the person for a new link from their editor.',
							type: 'text'
						}
					],
					isError: true
				});
			const client = await connect({
				origin: 'http://localhost:8787',
				sessions: fakeSessions({ list })
			});
			const input = { arguments: { link }, name: 'list_commands' };
			const listed = await client.callTool(input);
			const ended = await client.callTool(input);
			const hash = await linkToken.hash(token);

			expect(list.mock.calls).toEqual([[hash], [hash]]);
			expect([listed, ended]).toEqual([
				{
					content: [
						{
							text: 'The guide, then [{"name":"read_size"}]',
							type: 'text'
						}
					],
					isError: false
				},
				{
					content: [
						{
							text: 'This editor link expired. Ask the person for a new link from their editor.',
							type: 'text'
						}
					],
					isError: true
				}
			]);

			await client.close();
		});

		// a name goes into the editor's CALL and the relay's log: one past 128 characters is no command's
		it("should answer a run_command whose name is no string, or one past 128 characters, with what it takes, running nothing on the link's session", async () => {
			const run = vi.fn();
			const client = await connect({
				origin: 'http://localhost:8787',
				sessions: fakeSessions({ run })
			});
			const unnamed = await client.callTool({
				arguments: { input: {}, link },
				name: 'run_command'
			});
			const numbered = await client.callTool({
				arguments: { input: {}, link, name: 7 },
				name: 'run_command'
			});
			const long = await client.callTool({
				arguments: { input: {}, link, name: 'a'.repeat(129) },
				name: 'run_command'
			});

			expect(run).not.toHaveBeenCalled();
			expect([unnamed, numbered, long]).toEqual([
				{
					content: [
						{
							text: "run_command takes the command's name, as list_commands gives it.",
							type: 'text'
						}
					],
					isError: true
				},
				{
					content: [
						{
							text: "run_command takes the command's name, as list_commands gives it.",
							type: 'text'
						}
					],
					isError: true
				},
				{
					content: [
						{
							text: "run_command takes the command's name, as list_commands gives it.",
							type: 'text'
						}
					],
					isError: true
				}
			]);

			await client.close();
		});

		it("should run the command on the link's session, its input {} when the call gives none, and answer what the session answers", async () => {
			const run = vi
				.fn()
				.mockResolvedValueOnce({
					content: [
						{ text: '{"height":600,"width":800}', type: 'text' }
					],
					isError: false
				})
				.mockResolvedValueOnce({
					content: [
						{
							text: 'Rejected INVALID_COMMAND (steps).',
							type: 'text'
						}
					],
					isError: true
				});
			const client = await connect({
				origin: 'http://localhost:8787',
				sessions: fakeSessions({ run })
			});
			const sized = await client.callTool({
				arguments: { link, name: 'read_size' },
				name: 'run_command'
			});
			const undone = await client.callTool({
				arguments: { input: { steps: -1 }, link, name: 'history_undo' },
				name: 'run_command'
			});
			const hash = await linkToken.hash(token);

			expect(run.mock.calls).toEqual([
				[{ hash, input: {}, name: 'read_size' }],
				[{ hash, input: { steps: -1 }, name: 'history_undo' }]
			]);
			expect([sized, undone]).toEqual([
				{
					content: [
						{ text: '{"height":600,"width":800}', type: 'text' }
					],
					isError: false
				},
				{
					content: [
						{
							text: 'Rejected INVALID_COMMAND (steps).',
							type: 'text'
						}
					],
					isError: true
				}
			]);

			await client.close();
		});

		it('should answer a tool this server has not with the two it has', async () => {
			const client = await connect({
				origin: 'http://localhost:8787',
				sessions: fakeSessions({})
			});
			const res = await client.callTool({
				arguments: { link },
				name: 'read_size'
			});

			expect(res).toEqual({
				content: [
					{
						text: 'No tool read_size: this server has list_commands and run_command.',
						type: 'text'
					}
				],
				isError: true
			});

			await client.close();
		});
	});
});
