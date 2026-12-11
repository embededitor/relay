import _ from 'lodash';
import { Hono } from 'hono';
import { serve, upgradeWebSocket } from '@hono/node-server';
import { WebSocketServer } from 'ws';
import type { Context } from 'hono';
import type { WSContext } from 'hono/ws';

import { PING, PONG, SOCKET_PROTOCOL } from '../core/constants.js';
import linkSession from '../core/link-session.js';
import relayRoutes from '../core/routes.js';
import type { RelaySettings, SessionHost, Sessions } from '../core/types.js';

// The relay in one Node process, on Hono: the core's routes and sessions (../core), with every link in this process's
// memory, a map from its token's hash to its session, so a process holds one relay. What is Node's alone is here: the
// server (@hono/node-server's serve), the editor's socket (its upgradeWebSocket, ws under it), the editor's ping answered
// on the socket, and each session's deadline as a timer

// one link in this process: its session, and the sockets it kept
type MemoryLink = ReturnType<typeof memoryLink>;

// a 1024 px JPEG in base64, inside JSON, with room to spare
const MAX_MESSAGE = 8 * 1024 * 1024;
// ws's readyState of a socket that still takes a message or a close
const OPEN = 1;

// a socket's close: its link loses it when it was the open one, and forgets it
const closeSocket = async ({
	code,
	link,
	socket
}: {
	code: number;
	link: MemoryLink;
	socket: WSContext;
}) => {
	await link.session.dropSocket({ code, socket });
	link.forget(socket);
};

// the relay on `settings`: served on its own (listen), or its routes on a Hono app and the editor's socket server, for a
// server of yours to serve (serve's `fetch` and `websocket`) or mount; `access`, whether a request may make a link
const createRelay = (settings: RelaySettings) => {
	const app = new Hono();
	const links = memoryLinks();
	const routes = relayRoutes.create(settings);
	// the editor's sockets: the subprotocol ee-agent echoed, as a browser requires, and up to MAX_MESSAGE a message
	const wss = new WebSocketServer({
		handleProtocols: () => {
			return SOCKET_PROTOCOL;
		},
		maxPayload: MAX_MESSAGE,
		noServer: true
	});
	const websocket = { server: wss };

	app.all('*', c => {
		const sessions = links.sessions(c);

		return routes.fetch(c.req.raw, sessions);
	});

	// the relay served on its own on `port`: its routes and the editor's socket, its Node server given back
	const listen = (port: number) => {
		return serve({ fetch: app.fetch, port, websocket });
	};

	return { access: routes.access, app, listen, websocket };
};

// a session's work started by a socket's event or a timer, which await nothing: its failure logged, never left an
// unhandled rejection that would stop the process
const detach = (task: Promise<unknown>) => {
	(async () => {
		try {
			await task;
		} catch (err) {
			console.error(err);
		}
	})();
};

// one link's session in memory, with what it needs of Node (link-session's host): the sockets it kept, each with its tag
// and its last ping, and its one deadline as a timer; `remove`, the link let go of once its record is
const memoryLink = (remove: () => void) => {
	const sockets = new Map<
		WSContext,
		{ pingedAt: number | null; tag: string }
	>();
	let timer: ReturnType<typeof setTimeout> | null = null;

	const host: SessionHost<WSContext> = {
		pingedAt: socket => {
			const kept = sockets.get(socket);

			return kept?.pingedAt ?? null;
		},
		remove: async () => {
			if (timer) {
				clearTimeout(timer);
			}

			remove();
		},
		// the record lives in the session itself, in this process's memory
		save: async () => {},
		schedule: async at => {
			if (timer) {
				clearTimeout(timer);
			}

			timer = setTimeout(() => {
				detach(session.alarm());
			}, at - Date.now());
		},
		sockets: () => {
			const kept = Array.from(sockets.keys());

			return _.filter(kept, socket => {
				return socket.readyState === OPEN;
			});
		},
		tag: socket => {
			const kept = sockets.get(socket);

			return kept?.tag ?? null;
		}
	};
	const session = linkSession.create({ host, stored: null });

	return {
		forget: (socket: WSContext) => {
			sockets.delete(socket);
		},
		keep: ({ socket, tag }: { socket: WSContext; tag: string }) => {
			sockets.set(socket, { pingedAt: null, tag });
		},
		// the editor's ping on a socket the session kept, answered at once (the platform's, as Cloudflare's runtime does)
		ping: (socket: WSContext) => {
			const kept = sockets.get(socket);

			if (kept) {
				sockets.set(socket, { ...kept, pingedAt: Date.now() });
			}

			socket.send(PONG);
		},
		session
	};
};

// the links of this process, by their token's hash, and the sessions the routes reach them through, for one request: a
// hash this process holds no link for answers as a link never made
const memoryLinks = () => {
	const links = new Map<string, MemoryLink>();

	// the link a hash names, or a new one with no record, which answers as one never made, and is kept only once opened
	const find = (hash: string) => {
		const link = links.get(hash);

		return (
			link ??
			memoryLink(() => {
				links.delete(hash);
			})
		);
	};

	const sessions = (c: Context): Sessions => {
		return {
			end: ({ closed, hash }) => {
				const { session } = find(hash);

				return session.disconnect({ closed });
			},
			list: hash => {
				const { session } = find(hash);

				return session.list();
			},
			open: hash => {
				const link = find(hash);

				links.set(hash, link);

				return link.session.open();
			},
			run: ({ hash, input, name }) => {
				const { session } = find(hash);

				return session.run({ input, name });
			},
			socket: async ({ hash }) => {
				const link = find(hash);
				const events = socketEvents(link);

				return upgradeWebSocket(c, events);
			}
		};
	};

	return { sessions };
};

// the socket's events on its link. Only a socket the session kept is heard: one it refused (an ended link's) was closed
// as it opened
const socketEvents = (link: MemoryLink) => {
	let kept = false;

	return {
		onClose: (e: CloseEvent, socket: WSContext) => {
			if (kept) {
				detach(closeSocket({ code: e.code, link, socket }));
			}
		},
		onMessage: (e: MessageEvent, socket: WSContext) => {
			if (!kept) {
				return;
			}

			const text = `${e.data}`;

			if (text === PING) {
				link.ping(socket);

				return;
			}

			detach(link.session.readMessage({ socket, text }));
		},
		onOpen: (e: Event, socket: WSContext) => {
			const opened = link.session.acceptSocket({
				close: (code, reason) => {
					socket.close(code, reason);
				},
				keep: tag => {
					kept = true;
					link.keep({ socket, tag });

					return socket;
				}
			});

			detach(opened);
		}
	};
};

export default { createRelay };
