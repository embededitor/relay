import _ from 'lodash';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AGENT_GUIDE } from '../core/constants.js';
import cloudflare, { EditorSession } from './relay.js';

// The Worker and its Durable Object on a stand-in of the runtime: the object's storage and alarm kept in memory, its
// objects made by name as the namespace makes them. The editor's socket (a 101 with a WebSocketPair) is the runtime's
// alone, tried against `wrangler dev`

const SETTINGS = {
	agentSessionSecret: null,
	allowedOrigins: ['https://shop.example.com'],
	publicOrigin: null
};

// an MCP tools/call to the Worker, its result
const callTool = async ({
	args,
	env,
	name
}: {
	args: Record<string, unknown>;
	env: { EDITOR_SESSION: DurableObjectNamespace<EditorSession> };
	name: string;
}) => {
	const relay = cloudflare.createRelay(SETTINGS);
	const req = new Request('https://agent.example.com/mcp', {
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
	const res = await relay.fetch(req, env);
	const { result }: { result: unknown } = await res.json();

	return result;
};

// the namespace EDITOR_SESSION, each object named by its hash on a state kept per name, and made again from that state
// for every call (the runtime letting an object go between events, and making it again before the next)
const durableNamespace = () => {
	const states = new Map<string, ReturnType<typeof durableState>>();

	// the object's RPC, each call on the object made again
	const stub = (name: string) => {
		return {
			disconnect: async (input: { closed: boolean }) => {
				const object = await wake(name);

				return object.disconnect(input);
			},
			list: async () => {
				const object = await wake(name);

				return object.list();
			},
			open: async () => {
				const object = await wake(name);

				return object.open();
			},
			run: async (input: { input: unknown; name: string }) => {
				const object = await wake(name);

				return object.run(input);
			}
		};
	};

	const wake = async (name: string) => {
		const state = states.get(name) ?? durableState();
		const object = new EditorSession(
			state.ctx as unknown as DurableObjectState,
			{}
		);

		states.set(name, state);
		await state.ready();

		return object;
	};

	const namespace = {
		get: (id: { name: string }) => {
			return stub(id.name);
		},
		idFromName: (name: string) => {
			return { name };
		}
	};

	return {
		env: {
			EDITOR_SESSION:
				namespace as unknown as DurableObjectNamespace<EditorSession>
		},
		names: () => {
			return Array.from(states.keys());
		},
		state: (name: string) => {
			return states.get(name);
		},
		wake
	};
};

// one object's state as the runtime keeps it: its storage and its alarm, and the wait its constructor blocks events on
const durableState = () => {
	const stored = new Map<string, unknown>();
	let alarm: number | null = null;
	let blocked: Promise<unknown> = Promise.resolve();

	const ctx = {
		acceptWebSocket: vi.fn(),
		blockConcurrencyWhile: (load: () => Promise<unknown>) => {
			blocked = load();

			return blocked;
		},
		getTags: () => {
			return [];
		},
		getWebSocketAutoResponseTimestamp: () => {
			return null;
		},
		getWebSockets: () => {
			return [];
		},
		setWebSocketAutoResponse: vi.fn(),
		storage: {
			deleteAll: async () => {
				stored.clear();
			},
			get: async (key: string) => {
				return stored.get(key);
			},
			put: async (key: string, value: unknown) => {
				stored.set(key, value);
			},
			setAlarm: async (at: number) => {
				alarm = at;
			}
		}
	};

	return {
		alarm: () => {
			return alarm;
		},
		ctx,
		ready: () => {
			return blocked;
		},
		stored
	};
};

describe('src/cloudflare/relay', () => {
	beforeEach(() => {
		vi.spyOn(console, 'log').mockImplementation(vi.fn());
		vi.stubGlobal(
			'WebSocketRequestResponsePair',
			class {
				request: string;
				response: string;

				constructor(request: string, response: string) {
					this.request = request;
					this.response = response;
				}
			}
		);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	describe('createRelay', () => {
		// the Worker reaches each link's object by its token's hash; the object, let go of between events, answers from the
		// record it saved
		it("should open a link on the object its token's hash names, and answer every later call from the record it stored", async () => {
			const { env, names, state } = durableNamespace();
			const relay = cloudflare.createRelay(SETTINGS);
			const made = await relay.fetch(
				new Request('https://agent.example.com/sessions', {
					headers: { origin: 'https://shop.example.com' },
					method: 'POST'
				}),
				env
			);
			const { link, token }: { link: string; token: string } =
				await made.json();
			const listed = await callTool({
				args: { link },
				env,
				name: 'list_commands'
			});
			const ran = await callTool({
				args: { input: {}, link, name: 'read_size' },
				env,
				name: 'run_command'
			});
			const ended = await relay.fetch(
				new Request('https://agent.example.com/sessions/end', {
					body: JSON.stringify({ token }),
					method: 'POST'
				}),
				env
			);
			const later = await callTool({
				args: { link },
				env,
				name: 'list_commands'
			});
			const [name] = names();
			const kept = state(name);
			const record = kept?.stored.get('session');

			expect([
				_.size(names()),
				listed,
				ran,
				ended.status,
				later,
				record
			]).toEqual([
				1,
				{
					content: [{ text: `${AGENT_GUIDE}\n\n[]`, type: 'text' }],
					isError: false
				},
				{
					content: [
						{
							text: "The editor's tab is not connected right now (it may be in the background, asleep, or offline). Ask the person to bring the tab back, then try again.",
							type: 'text'
						}
					],
					isError: true
				},
				204,
				{
					content: [
						{
							text: 'The person disconnected you from their editor. Ask them for a new link if they want you to keep editing.',
							type: 'text'
						}
					],
					isError: true
				},
				{
					commands: '[]',
					connected: true,
					disconnectedAt: expect.any(Number),
					endedAt: expect.any(Number),
					endedReason: 'DISCONNECTED',
					expiresAt: expect.any(Number),
					guide: '',
					socket: null,
					socketAt: null
				}
			]);
		});
	});

	describe('EditorSession', () => {
		it('should set its alarm for each deadline, end the link at the grace, and clear its storage an hour after the end', async () => {
			vi.useFakeTimers({ now: 1_000_000 });

			const objects = durableNamespace();
			const session = await objects.wake('a'.repeat(64));
			const state = objects.state('a'.repeat(64));

			await session.open();

			const opening = state?.alarm();

			vi.setSystemTime(1_000_000 + 2 * 60_000);
			await session.alarm();

			const ended = [
				state?.alarm(),
				_.get(state?.stored.get('session'), 'endedReason')
			];

			vi.setSystemTime(1_000_000 + 2 * 60_000 + 60 * 60_000);
			await session.alarm();

			expect([opening, ended, state?.stored.size]).toEqual([
				1_000_000 + 2 * 60_000,
				[1_000_000 + 2 * 60_000 + 60 * 60_000, 'TAB_CLOSED'],
				0
			]);
		});
	});
});
