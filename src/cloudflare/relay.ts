import _ from 'lodash';
import { DurableObject } from 'cloudflare:workers';

import { PING, PONG, SOCKET_PROTOCOL } from '../core/constants.js';
import linkSession from '../core/link-session.js';
import relayRoutes from '../core/routes.js';
import type { CallResult } from '../core/wire.js';
import type {
	LinkSession,
	RelaySettings,
	SessionHost,
	SessionRecord,
	Sessions
} from '../core/types.js';

// The relay on Cloudflare Workers: the core's routes and sessions (../core), each link a Durable Object, EditorSession,
// named by its token's hash (idFromName), wherever a request lands. What is Cloudflare's alone is here: the Worker's
// `fetch` reaching each link's object through the binding EDITOR_SESSION, and the object's storage (the record), its
// alarm (the one deadline), its hibernatable sockets (tagged, the editor's ping answered by the runtime without waking it)

// the record's key in the object's storage
const RECORD_KEY = 'session';

// the relay on `settings`, for a Worker: its `fetch`, and `access`, whether a request may make a link
const createRelay = (settings: RelaySettings) => {
	const routes = relayRoutes.create(settings);

	// a request to the Worker, each link reached through the Worker's binding EDITOR_SESSION, its Durable Object's namespace
	const fetch = (
		req: Request,
		env: { EDITOR_SESSION: DurableObjectNamespace<EditorSession> }
	): Promise<Response> => {
		const sessions = durableSessions(env.EDITOR_SESSION);

		return routes.fetch(req, sessions);
	};

	return { access: routes.access, fetch };
};

// link-session's host on a Durable Object: its storage, its alarm, and its sockets with their tags and their last ping
// (the runtime's auto-response's time)
const durableHost = (ctx: DurableObjectState): SessionHost<WebSocket> => {
	return {
		pingedAt: socket => {
			const timestamp = ctx.getWebSocketAutoResponseTimestamp(socket);

			return timestamp?.getTime() ?? null;
		},
		remove: () => {
			return ctx.storage.deleteAll();
		},
		save: record => {
			return ctx.storage.put(RECORD_KEY, record);
		},
		schedule: at => {
			return ctx.storage.setAlarm(at);
		},
		sockets: () => {
			const sockets = ctx.getWebSockets();

			return _.filter(sockets, live);
		},
		tag: socket => {
			const tags = ctx.getTags(socket);

			return _.first(tags) ?? null;
		}
	};
};

// the sessions the routes reach, each the Durable Object its hash names
const durableSessions = (
	namespace: DurableObjectNamespace<EditorSession>
): Sessions => {
	const stub = (hash: string) => {
		const id = namespace.idFromName(hash);

		return namespace.get(id);
	};

	return {
		end: ({ closed, hash }) => {
			const session = stub(hash);

			return session.disconnect({ closed });
		},
		list: hash => {
			const session = stub(hash);

			return session.list();
		},
		open: hash => {
			const session = stub(hash);

			return session.open();
		},
		run: ({ hash, input, name }) => {
			const session = stub(hash);

			return session.run({ input, name });
		},
		socket: ({ hash, req }) => {
			const session = stub(hash);

			return session.fetch(req);
		}
	};
};

// whether a socket still takes a message or a close: one the session closed (a silent tab's, 4002; one a newer replaced,
// 4001) stays listed while its peer hasn't answered the close (a phone's tab asleep), and the runtime throws on a send()
// or close() to it
const live = (socket: WebSocket): boolean => {
	return socket.readyState === WebSocket.OPEN;
};

// One agent link: its session (link-session) on the object's storage, created again from its record each time the object
// wakes, before any event reaches it
class EditorSession extends DurableObject<unknown> {
	#session!: LinkSession<WebSocket>;

	constructor(ctx: DurableObjectState, env: unknown) {
		super(ctx, env);

		const host = durableHost(ctx);

		// the editor's heartbeat, answered without waking the session
		ctx.setWebSocketAutoResponse(
			new WebSocketRequestResponsePair(PING, PONG)
		);
		void ctx.blockConcurrencyWhile(async () => {
			const stored = await ctx.storage.get<SessionRecord>(RECORD_KEY);

			this.#session = linkSession.create({
				host,
				stored: stored ?? null
			});
		});
	}

	async alarm() {
		await this.#session.alarm();
	}

	async disconnect({ closed }: { closed: boolean }) {
		await this.#session.disconnect({ closed });
	}

	// the editor's socket (the Worker checked its upgrade and token), accepted as hibernatable under its tag, or closed at
	// once on an ended link; the browser takes it only with the subprotocol it asked for echoed back
	async fetch(): Promise<Response> {
		const pair = new WebSocketPair();
		const [client, server] = _.values(pair);

		await this.#session.acceptSocket({
			close: (code, reason) => {
				server.accept();
				server.close(code, reason);
			},
			keep: tag => {
				this.ctx.acceptWebSocket(server, [tag]);

				return server;
			}
		});

		return new Response(null, {
			headers: { 'Sec-WebSocket-Protocol': SOCKET_PROTOCOL },
			status: 101,
			webSocket: client
		});
	}

	list(): Promise<CallResult> {
		return this.#session.list();
	}

	open() {
		return this.#session.open();
	}

	run({
		input,
		name
	}: {
		input: unknown;
		name: string;
	}): Promise<CallResult> {
		return this.#session.run({ input, name });
	}

	async webSocketClose(ws: WebSocket, code: number) {
		await this.#session.dropSocket({ code, socket: ws });
	}

	async webSocketMessage(ws: WebSocket, data: ArrayBuffer | string) {
		await this.#session.readMessage({ socket: ws, text: `${data}` });
	}
}

export { EditorSession };
export default { createRelay };
