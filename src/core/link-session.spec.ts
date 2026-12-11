import _ from 'lodash';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AGENT_GUIDE } from './constants.js';
import linkSession from './link-session.js';
import type { LinkSession, SessionHost, SessionRecord } from './types.js';

type FakeSocket = ReturnType<typeof editorSocket>;

const COMMANDS = [
	{
		description: 'The size.',
		inputSchema: { type: 'object' },
		name: 'read_size'
	}
];

// the CALL the socket `heard` heard last, answered with `text` on `socket` (the same one, or a newer)
const answer = async ({
	heard,
	session,
	socket,
	text
}: {
	heard: FakeSocket;
	session: LinkSession<FakeSocket>;
	socket: FakeSocket;
	text: string;
}) => {
	const call = _.last(heard.heard());
	const message = {
		content: [{ text, type: 'text' }],
		id: call?.id,
		isError: false,
		type: 'RESULT'
	};

	await session.readMessage({ socket, text: JSON.stringify(message) });
};

// the editor's socket as the session sees it, every close and message it got kept
const editorSocket = () => {
	let closes: { code: number; reason: string }[] = [];
	let heard: Record<string, unknown>[] = [];

	return {
		close: (code: number, reason: string) => {
			closes = [...closes, { code, reason }];
		},
		closes: () => {
			return closes;
		},
		heard: () => {
			return heard;
		},
		send: (text: string) => {
			heard = [...heard, JSON.parse(text)];
		}
	};
};

// the session's steps waiting on the platform done: a call's CALL sent, say
const flush = () => {
	return vi.advanceTimersByTimeAsync(0);
};

// a platform for the session: the sockets it kept (live until closed), their pings, and what it saved and scheduled
const platform = () => {
	const kept = new Map<FakeSocket, string>();
	const pinged = new Map<FakeSocket, number>();
	let removed = false;
	let saved: SessionRecord[] = [];
	let scheduled: number[] = [];

	const host: SessionHost<FakeSocket> = {
		pingedAt: socket => {
			return pinged.get(socket) ?? null;
		},
		remove: async () => {
			removed = true;
		},
		save: async record => {
			saved = [...saved, record];
		},
		schedule: async at => {
			scheduled = [...scheduled, at];
		},
		sockets: () => {
			const sockets = Array.from(kept.keys());

			return _.filter(sockets, socket => {
				return !_.size(socket.closes());
			});
		},
		tag: socket => {
			return kept.get(socket) ?? null;
		}
	};
	const session = linkSession.create({ host, stored: null });

	// the editor's socket opening on the session, as the platform hands it over
	const connect = async () => {
		const socket = editorSocket();

		await session.acceptSocket({
			close: socket.close,
			keep: tag => {
				kept.set(socket, tag);

				return socket;
			}
		});

		return socket;
	};

	return {
		connect,
		ping: (socket: FakeSocket) => {
			pinged.set(socket, Date.now());
		},
		removed: () => {
			return removed;
		},
		saved: () => {
			return _.last(saved);
		},
		scheduled: () => {
			return _.last(scheduled);
		},
		session
	};
};

describe('src/core/link-session', () => {
	beforeEach(() => {
		vi.useFakeTimers({ now: 1_000_000 });
		vi.spyOn(console, 'log').mockImplementation(vi.fn());
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	describe('create', () => {
		describe('acceptSocket', () => {
			it('should close a socket at once with 4000 and EXPIRED on a link never made, and with its reason on one that ended', async () => {
				const fresh = platform();
				const never = await fresh.connect();
				const ended = platform();

				await ended.session.open();
				await ended.session.disconnect({ closed: false });

				const late = await ended.connect();

				expect([never.closes(), late.closes()]).toEqual([
					[{ code: 4000, reason: 'EXPIRED' }],
					[{ code: 4000, reason: 'DISCONNECTED' }]
				]);
			});

			// a reload, a reconnect: a call sent on the old socket is answered on the new one
			it('should replace the open socket with 4001, its calls still waiting, and tell an agent already connected on the new one', async () => {
				const { connect, saved, session } = platform();

				await session.open();

				const first = await connect();
				const ran = session.run({ input: {}, name: 'read_size' });

				await flush();

				const second = await connect();

				await answer({
					heard: first,
					session,
					socket: second,
					text: '{"width":3000}'
				});

				const res = await ran;

				expect([
					first.closes(),
					second.heard(),
					_.get(saved(), 'disconnectedAt'),
					res
				]).toEqual([
					[{ code: 4001, reason: 'REPLACED' }],
					[{ type: 'AGENT_CONNECTED' }],
					null,
					{
						content: [{ text: '{"width":3000}', type: 'text' }],
						isError: false
					}
				]);
			});
		});

		describe('alarm', () => {
			it("should delete an ended link's record an hour after its end, not before, a call then told the link isn't valid", async () => {
				const { removed, session } = platform();

				await session.open();
				await session.disconnect({ closed: false });
				vi.advanceTimersByTime(60 * 60_000 - 1);
				await session.alarm();

				const before = removed();

				vi.advanceTimersByTime(1);
				await session.alarm();

				const res = await session.list();

				expect([before, removed(), res]).toEqual([
					false,
					true,
					{
						content: [
							{
								text: "This editor link isn't valid. Ask the person to copy it again from their editor.",
								type: 'text'
							}
						],
						isError: true
					}
				]);
			});

			it('should end the link as EXPIRED at its lifetime, its socket told and closed with 4000, its record kept another hour', async () => {
				const { connect, scheduled, session } = platform();
				const { expiresAt } = await session.open();
				const socket = await connect();

				vi.setSystemTime(expiresAt);
				await session.alarm();

				const res = await session.list();

				expect([
					socket.heard(),
					socket.closes(),
					scheduled(),
					res
				]).toEqual([
					[{ reason: 'EXPIRED', type: 'ENDED' }],
					[{ code: 4000, reason: 'EXPIRED' }],
					expiresAt + 60 * 60_000,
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
			});

			it('should end the link as TAB_CLOSED when no socket came within the 2 minutes, and keep it a moment before', async () => {
				const { saved, session } = platform();

				await session.open();
				vi.advanceTimersByTime(2 * 60_000 - 1);
				await session.alarm();

				const before = _.get(saved(), 'endedReason');

				vi.advanceTimersByTime(1);
				await session.alarm();

				expect([before, _.get(saved(), 'endedReason')]).toEqual([
					null,
					'TAB_CLOSED'
				]);
			});

			it("should schedule a live link's next deadline: its lifetime while its socket is open, else the grace's end", async () => {
				const { connect, scheduled, session } = platform();
				const { expiresAt } = await session.open();
				const opening = scheduled();

				await connect();
				vi.advanceTimersByTime(2 * 60_000);
				await session.alarm();

				expect([opening, scheduled()]).toEqual([
					1_000_000 + 2 * 60_000,
					expiresAt
				]);
			});
		});

		describe('disconnect', () => {
			it('should end the link as DISCONNECTED, or TAB_CLOSED for the closing tab, answering every call on its way, and change nothing once ended', async () => {
				const person = platform();
				const tab = platform();

				await Promise.all([person.session.open(), tab.session.open()]);

				const socket = await person.connect();
				const ran = person.session.run({
					input: {},
					name: 'read_size'
				});

				await flush();
				await person.session.disconnect({ closed: false });
				await person.session.disconnect({ closed: true });
				await tab.session.disconnect({ closed: true });

				const res = await ran;

				expect([
					_.get(person.saved(), 'endedReason'),
					_.get(tab.saved(), 'endedReason'),
					socket.closes(),
					res
				]).toEqual([
					'DISCONNECTED',
					'TAB_CLOSED',
					[{ code: 4000, reason: 'DISCONNECTED' }],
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
		});

		describe('dropSocket', () => {
			it("should lose the open socket, its calls told the tab disconnected and the grace started, and end nothing for a replaced socket's close", async () => {
				const { connect, saved, session } = platform();

				await session.open();

				const first = await connect();
				const second = await connect();

				await session.dropSocket({ code: 4001, socket: first });

				const replaced = _.get(saved(), 'disconnectedAt');
				const ran = session.run({ input: {}, name: 'read_size' });

				await flush();
				await session.dropSocket({ code: 1006, socket: second });

				const res = await ran;

				expect([
					replaced,
					_.get(saved(), 'socket'),
					_.get(saved(), 'disconnectedAt'),
					res
				]).toEqual([
					null,
					null,
					1_000_000,
					{
						content: [
							{
								text: "The editor's tab disconnected while read_size ran: it may have run or not. Once the tab is back, take a screenshot to see.",
								type: 'text'
							}
						],
						isError: true
					}
				]);
			});
		});

		describe('list', () => {
			// the editor's own text for the agent (its art director's, with Annotate on: editor/src/ai/guide.ts), passed on as it
			// came, between the relay's guide and the commands; an editor that sends none, an older one's, gets none
			it("should answer the guide, the editor's text for the agent, then the commands, each after a blank line, and the guide then the commands where the editor sends no text", async () => {
				const { connect, session } = platform();

				await session.open();

				const socket = await connect();

				await session.readMessage({
					socket,
					text: JSON.stringify({
						commands: COMMANDS,
						guide: '## When you annotate',
						type: 'COMMANDS'
					})
				});

				const told = await session.list();

				await session.readMessage({
					socket,
					text: JSON.stringify({
						commands: COMMANDS,
						guide: '',
						type: 'COMMANDS'
					})
				});

				const none = await session.list();

				await session.readMessage({
					socket,
					text: JSON.stringify({
						commands: COMMANDS,
						type: 'COMMANDS'
					})
				});

				const older = await session.list();

				expect([told, none, older]).toEqual([
					{
						content: [
							{
								text: `${AGENT_GUIDE}\n\n## When you annotate\n\n${JSON.stringify(COMMANDS)}`,
								type: 'text'
							}
						],
						isError: false
					},
					{
						content: [
							{
								text: `${AGENT_GUIDE}\n\n${JSON.stringify(COMMANDS)}`,
								type: 'text'
							}
						],
						isError: false
					},
					{
						content: [
							{
								text: `${AGENT_GUIDE}\n\n${JSON.stringify(COMMANDS)}`,
								type: 'text'
							}
						],
						isError: false
					}
				]);
			});

			it('should tell the editor once that an agent connected, however many times the agent lists', async () => {
				const { connect, session } = platform();

				await session.open();

				const socket = await connect();

				await session.readMessage({
					socket,
					text: JSON.stringify({
						commands: COMMANDS,
						type: 'COMMANDS'
					})
				});
				await session.list();
				await session.list();

				expect(socket.heard()).toEqual([{ type: 'AGENT_CONNECTED' }]);
			});
		});

		describe('open', () => {
			it('should save a new link living 2 hours, waiting 2 minutes for its socket, with no command yet', async () => {
				const { saved, scheduled, session } = platform();
				const res = await session.open();

				expect([res, saved(), scheduled()]).toEqual([
					{ expiresAt: 1_000_000 + 2 * 60 * 60_000 },
					{
						commands: '[]',
						connected: false,
						disconnectedAt: 1_000_000,
						endedAt: null,
						endedReason: null,
						expiresAt: 1_000_000 + 2 * 60 * 60_000,
						guide: '',
						socket: null,
						socketAt: null
					},
					1_000_000 + 2 * 60_000
				]);
			});
		});

		describe('readMessage', () => {
			it('should drop a result no call waits for, and take the commands from the open socket alone, as a list, from JSON', async () => {
				const { connect, saved, session } = platform();

				await session.open();

				const first = await connect();
				const second = await connect();
				const frames = [
					{
						socket: second,
						text: JSON.stringify({
							content: [],
							id: 'gone',
							isError: false,
							type: 'RESULT'
						})
					},
					{
						socket: first,
						text: JSON.stringify({
							commands: COMMANDS,
							type: 'COMMANDS'
						})
					},
					{ socket: second, text: 'not json' },
					{
						socket: second,
						text: JSON.stringify({
							commands: 'read_size',
							type: 'COMMANDS'
						})
					}
				];

				for (const frame of frames) {
					await session.readMessage(frame);
				}

				const ignored = _.get(saved(), 'commands');

				await session.readMessage({
					socket: second,
					text: JSON.stringify({
						commands: COMMANDS,
						type: 'COMMANDS'
					})
				});

				expect([ignored, _.get(saved(), 'commands')]).toEqual([
					'[]',
					JSON.stringify(COMMANDS)
				]);
			});

			// an id the editor sends is looked up as itself, never as a property every object has
			it.each(['constructor', '__proto__', 'toString', 7, null])(
				'should drop a result whose id is %s, the call on its way still waiting',
				async id => {
					const { connect, session } = platform();

					await session.open();

					const socket = await connect();
					const ran = session.run({ input: {}, name: 'read_size' });

					await flush();
					await session.readMessage({
						socket,
						text: JSON.stringify({
							content: [{ text: 'Forged.', type: 'text' }],
							id,
							isError: false,
							type: 'RESULT'
						})
					});
					await answer({
						heard: socket,
						session,
						socket,
						text: '{"width":3000}'
					});

					const res = await ran;

					expect(res).toEqual({
						content: [{ text: '{"width":3000}', type: 'text' }],
						isError: false
					});
				}
			);

			// the agent gets a result MCP can carry, or why it got none
			it.each([
				{ case: 'no content', frame: { isError: false } },
				{
					case: 'a content that is no list',
					frame: { content: 'Done.', isError: false }
				},
				{
					case: 'a text piece with no text',
					frame: { content: [{ type: 'text' }], isError: false }
				},
				{
					case: 'an image piece with no type of its own',
					frame: {
						content: [{ data: 'AAAA', type: 'image' }],
						isError: false
					}
				},
				{
					case: 'a piece of no known type',
					frame: {
						content: [{ text: 'Done.', type: 'html' }],
						isError: false
					}
				},
				{
					case: 'an isError that is no boolean',
					frame: {
						content: [{ text: 'Done.', type: 'text' }],
						isError: 'false'
					}
				}
			])(
				"should answer the call as unreadable for a result with $case, the editor's answer never passed on",
				async ({ frame }) => {
					const { connect, session } = platform();

					await session.open();

					const socket = await connect();
					const ran = session.run({ input: {}, name: 'read_size' });

					await flush();

					const call = _.last(socket.heard());

					await session.readMessage({
						socket,
						text: JSON.stringify({
							...frame,
							id: call?.id,
							type: 'RESULT'
						})
					});

					const res = await ran;

					expect(res).toEqual({
						content: [
							{
								text: "The editor's answer to read_size couldn't be read. Take a screenshot to see whether it ran.",
								type: 'text'
							}
						],
						isError: true
					});
				}
			);

			it("should pass on a result's text and image pieces with the fields MCP reads, and nothing the editor added", async () => {
				const { connect, session } = platform();

				await session.open();

				const socket = await connect();
				const ran = session.run({ input: {}, name: 'read_screenshot' });

				await flush();

				const call = _.last(socket.heard());
				const content = [
					{ text: 'A note.', type: 'text', x: 1 },
					{
						data: 'AAAA',
						mimeType: 'image/jpeg',
						type: 'image',
						y: 2
					}
				];

				await session.readMessage({
					socket,
					text: JSON.stringify({
						content,
						id: call?.id,
						isError: false,
						type: 'RESULT'
					})
				});

				const res = await ran;

				expect(res).toEqual({
					content: [
						{ text: 'A note.', type: 'text' },
						{ data: 'AAAA', mimeType: 'image/jpeg', type: 'image' }
					],
					isError: false
				});
			});

			// a name holds what the agent sent: in the log it is one quoted token, never a line of its own
			it("should log a call's name as JSON, a newline in it escaped", async () => {
				const { connect, session } = platform();

				await session.open();

				const socket = await connect();
				const ran = session.run({
					input: {},
					name: 'read_size\n00:00:00.000 [session] forged'
				});

				await flush();
				await answer({ heard: socket, session, socket, text: 'Done.' });
				await ran;

				const logged = vi.mocked(console.log);
				const lines = _.map(logged.mock.calls, ([line]) => {
					return `${line}`;
				});
				const called = _.find(lines, line => {
					return line.includes('[call]');
				});

				expect([
					called?.includes('\n'),
					called?.includes(
						'"read_size\\n00:00:00.000 [session] forged"'
					)
				]).toEqual([false, true]);
			});

			// a Durable Object keeps a value of up to 2 MB, and stores a string two bytes a UTF-16 unit once it holds one
			// character past Latin-1 (the editor's ’, — and …): a list counted so past 1 MiB is no editor's, and the last one stays
			it('should keep the last commands where a list and its text for the agent pass 1 MiB as stored, and take a text that is no string as none', async () => {
				const { connect, saved, session } = platform();

				await session.open();

				const socket = await connect();
				const oversized = [
					{
						description: 'x'.repeat(1024 * 1024),
						inputSchema: { type: 'object' },
						name: 'read_size'
					}
				];
				// 600,000 ASCII characters: 600 KB as UTF-8, 1.2 MB as a two-byte string
				const ascii = [
					{
						description: 'x'.repeat(600_000),
						inputSchema: { type: 'object' },
						name: 'read_size'
					}
				];

				await session.readMessage({
					socket,
					text: JSON.stringify({
						commands: COMMANDS,
						guide: 42,
						type: 'COMMANDS'
					})
				});
				await session.readMessage({
					socket,
					text: JSON.stringify({
						commands: oversized,
						type: 'COMMANDS'
					})
				});
				await session.readMessage({
					socket,
					text: JSON.stringify({
						commands: COMMANDS,
						guide: 'é'.repeat(512 * 1024),
						type: 'COMMANDS'
					})
				});
				await session.readMessage({
					socket,
					text: JSON.stringify({ commands: ascii, type: 'COMMANDS' })
				});

				expect([
					_.get(saved(), 'commands'),
					_.get(saved(), 'guide')
				]).toEqual([JSON.stringify(COMMANDS), '']);
			});
		});

		describe('run', () => {
			it("should say why where the link isn't live, before the agent counts as connected", async () => {
				const never = platform();
				const ended = platform();

				await ended.session.open();
				await ended.session.disconnect({ closed: true });

				const res = await Promise.all([
					never.session.run({ input: {}, name: 'read_size' }),
					ended.session.run({ input: {}, name: 'read_size' })
				]);

				expect([res, _.get(ended.saved(), 'connected')]).toEqual([
					[
						{
							content: [
								{
									text: "This editor link isn't valid. Ask the person to copy it again from their editor.",
									type: 'text'
								}
							],
							isError: true
						},
						{
							content: [
								{
									text: "The editor's tab was closed, so this link ended. Ask the person for a new link from their editor.",
									type: 'text'
								}
							],
							isError: true
						}
					],
					false
				]);
			});

			it('should answer that the tab is away with no socket open, and close a socket silent past 25 s with 4002, the grace started', async () => {
				const { connect, ping, saved, session } = platform();
				const away = {
					content: [
						{
							text: "The editor's tab is not connected right now (it may be in the background, asleep, or offline). Ask the person to bring the tab back, then try again.",
							type: 'text'
						}
					],
					isError: true
				};

				await session.open();

				const unopened = await session.run({
					input: {},
					name: 'read_size'
				});
				const socket = await connect();

				vi.advanceTimersByTime(20_000);
				ping(socket);
				vi.advanceTimersByTime(25_001);

				const silent = await session.run({
					input: {},
					name: 'read_size'
				});

				expect([
					unopened,
					silent,
					socket.closes(),
					_.get(saved(), 'disconnectedAt')
				]).toEqual([
					away,
					away,
					[{ code: 4002, reason: 'SILENT' }],
					1_000_000 + 45_001
				]);
			});

			it("should send the call to the open socket, its input as given, and answer the editor's result unchanged, or why none came within 55 s", async () => {
				const { connect, session } = platform();

				await session.open();

				const socket = await connect();
				const ran = session.run({
					input: { steps: 1 },
					name: 'history_undo'
				});

				await flush();
				await answer({ heard: socket, session, socket, text: 'Done.' });

				const done = await ran;
				const waiting = session.run({
					input: {},
					name: 'read_screenshot'
				});

				await flush();
				await vi.advanceTimersByTimeAsync(55_000);

				const late = await waiting;

				expect([socket.heard(), done, late]).toEqual([
					[
						{ type: 'AGENT_CONNECTED' },
						{
							id: expect.any(String),
							input: { steps: 1 },
							name: 'history_undo',
							type: 'CALL'
						},
						{
							id: expect.any(String),
							input: {},
							name: 'read_screenshot',
							type: 'CALL'
						}
					],
					{
						content: [{ text: 'Done.', type: 'text' }],
						isError: false
					},
					{
						content: [
							{
								text: "The editor didn't answer read_screenshot within 55 s. Take a screenshot to see whether it ran.",
								type: 'text'
							}
						],
						isError: true
					}
				]);
			});
		});
	});
});
