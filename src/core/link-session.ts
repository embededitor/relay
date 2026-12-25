import _ from 'lodash';

import callResult from './call-result.js';
import json from './json.js';
import type { EditorSocket, SessionHost, SessionRecord } from './types.js';
import {
	AGENT_GUIDE,
	CALL_TIMEOUT,
	ENDED_KEPT,
	LINK_LIFETIME,
	MAX_COMMANDS,
	RECONNECT_GRACE,
	SOCKET_STALE
} from './constants.js';
import type {
	CallResult,
	EndReason,
	SessionMessage,
	ToolContent
} from './wire.js';

// One agent link's session, the same on every platform: the editor's socket (one at a time), the commands it offers,
// whether an agent called with it, the calls on their way, and its end: the person's Disconnect, the link's lifetime, or
// the tab gone past RECONNECT_GRACE. No MCP session holds the link: every call carries it, so any agent with the link
// drives the editor. Its record lives in memory and is saved through the platform's host (SessionHost) at each change,
// so a step never reads a record another step changed under it; a platform that lets the session go between events
// (Cloudflare's hibernation) creates it again from the record it saved

// what a call answers where the editor's tab is away, or silent past SOCKET_STALE
const AWAY_TEXT =
	"The editor's tab is not connected right now (it may be in the background, asleep, or offline). Ask the person to bring the tab back, then try again.";
const CLOSE_ENDED = 4000;
const CLOSE_REPLACED = 4001;
const CLOSE_SILENT = 4002;
// what an agent's call answers when its link ended: a plain sentence it can tell the person
const ENDED_TEXT: Record<EndReason, string> = {
	DISCONNECTED:
		'The person disconnected you from their editor. Ask them for a new link if they want you to keep editing.',
	EXPIRED:
		'This editor link expired. Ask the person for a new link from their editor.',
	TAB_CLOSED:
		"The editor's tab was closed, so this link ended. Ask the person for a new link from their editor."
};
// what a call with a link no session was opened for answers (or one deleted ENDED_KEPT after its end)
const INVALID_TEXT =
	"This editor link isn't valid. Ask the person to copy it again from their editor.";

// the session on `host`, from its record as stored (null for none: a link never made, or about to be by open)
const create = <Socket extends EditorSocket>({
	host,
	stored
}: {
	host: SessionHost<Socket>;
	stored: SessionRecord | null;
}) => {
	// the calls sent to the editor and not answered yet, by their id: in memory, as the request awaiting each keeps the
	// session alive (on Cloudflare, the RPC keeps the object awake). A Map: the id a result names is looked up as itself,
	// never as a property every object has (constructor, __proto__)
	const calls = new Map<
		string,
		{
			name: string;
			resolve: (res: CallResult) => void;
			startedAt: number;
			timer: ReturnType<typeof setTimeout>;
		}
	>();
	let record = stored;

	// the editor's socket as it opens: on a link that ended, or none, closed at once with 4000 and why, which the editor
	// shows (a browser reads no status of a refused upgrade); else it replaces the open one (4001, whose calls keep
	// waiting), and an agent already connected is told to it at once. Taken before the first wait, so the frames the
	// socket brings right after it opened find it the session's
	const acceptSocket = async (opening: {
		close: (code: number, reason: string) => void;
		keep: (tag: string) => Socket;
	}) => {
		if (!record || record.endedReason) {
			opening.close(CLOSE_ENDED, record?.endedReason ?? 'EXPIRED');

			return;
		}

		const { connected } = record;
		const tag = crypto.randomUUID();

		_.forEach(host.sockets(), socket => {
			socket.close(CLOSE_REPLACED, 'REPLACED');
		});

		const socket = opening.keep(tag);

		record = {
			...record,
			disconnectedAt: null,
			socket: tag,
			socketAt: Date.now()
		};
		await host.save(record);
		log('[session] editor socket opened');

		if (connected) {
			tell(socket, { type: 'AGENT_CONNECTED' });
		}
	};

	// the session's end at its next deadline: its lifetime, the grace of a tab away, or the record's removal once ended
	const alarm = async () => {
		if (!record) {
			return;
		}

		const now = Date.now();

		if (record.endedAt !== null) {
			if (now >= record.endedAt + ENDED_KEPT) {
				record = null;
				await host.remove();
			}

			return;
		}

		if (now >= record.expiresAt) {
			await end('EXPIRED');

			return;
		}

		if (
			record.disconnectedAt !== null &&
			now >= record.disconnectedAt + RECONNECT_GRACE
		) {
			await end('TAB_CLOSED');

			return;
		}

		await schedule();
	};

	// the person's Disconnect, or the tab closing (`closed`): the session ends now, its socket down or not
	const disconnect = async ({ closed }: { closed: boolean }) => {
		if (record && !record.endedReason) {
			await end(closed ? 'TAB_CLOSED' : 'DISCONNECTED');
		}
	};

	// an editor's socket closed: the session's open one is lost (lose); one a newer replaced ends nothing
	const dropSocket = async ({
		code,
		socket
	}: {
		code: number;
		socket: Socket;
	}) => {
		const tag = host.tag(socket);

		if (!record || !tag || record.socket !== tag) {
			return;
		}

		log(`[session] editor socket closed (${code})`);
		await lose();
	};

	// the session ended for `reason`: the end saved first, with the record's removal ENDED_KEPT on (it stays that long to
	// answer the calls after), so no socket can keep a session alive or its record stored; then the editor is told and its
	// socket closed, and every call on its way answers why
	const end = async (reason: EndReason) => {
		if (!record) {
			return;
		}

		const endedAt = Date.now();

		record = {
			...record,
			endedAt,
			endedReason: reason,
			socket: null,
			socketAt: null
		};
		await host.save(record);
		await host.schedule(endedAt + ENDED_KEPT);
		send({ reason, type: 'ENDED' });
		_.forEach(host.sockets(), socket => {
			socket.close(CLOSE_ENDED, reason);
		});
		settleCalls(() => {
			return ENDED_TEXT[reason];
		});
		log(`[session] ended: ${reason}`);
	};

	// a call sent to the editor's socket, answered with the editor's result; a plain sentence where the tab is away or
	// silent, or the editor didn't answer in CALL_TIMEOUT. The name goes to the editor unchecked: it runs only a command it
	// offered
	const forward = async ({
		input,
		name
	}: {
		input: unknown;
		name: string;
	}): Promise<CallResult> => {
		const socket = openSocket();

		if (!record || !socket) {
			return callResult.failed(AWAY_TEXT);
		}

		// a tab gone silent with its socket still open (a phone's tab asleep, a network lost without a close): let go of now,
		// as a closed one. Silent since its last ping, or since it opened where it never pinged
		const pinged = host.pingedAt(socket) ?? record.socketAt ?? Date.now();

		if (Date.now() - pinged > SOCKET_STALE) {
			socket.close(CLOSE_SILENT, 'SILENT');
			await lose();

			return callResult.failed(AWAY_TEXT);
		}

		const id = crypto.randomUUID();

		return new Promise<CallResult>(resolve => {
			const timer = setTimeout(() => {
				const res = callResult.failed(
					`The editor didn't answer ${name} within ${CALL_TIMEOUT / 1000} s. Take a screenshot to see whether it ran.`
				);

				settle(id);
				resolve(res);
			}, CALL_TIMEOUT);

			calls.set(id, { name, resolve, startedAt: Date.now(), timer });
			tell(socket, { id, input, name, type: 'CALL' });
		});
	};

	// the guide, the editor's own text for the agent where it sent one (as it came: the relay never reads it), then the
	// editor's latest commands as JSON, each after a blank line, for an agent with the link (list_commands), which is
	// connected from now on; a plain sentence where the link isn't live. The stored list, even while the tab is away
	const list = async (): Promise<CallResult> => {
		const { error, session } = readSession();

		if (error) {
			return error;
		}

		await markConnected();

		// a record saved before the relay kept the editor's text has none
		const text = _.compact([
			AGENT_GUIDE,
			session.guide,
			session.commands
		]).join('\n\n');

		return { content: [{ text, type: 'text' }], isError: false };
	};

	// the editor's socket lost (closed, or silent past SOCKET_STALE): the calls on their way fail (what ran stays), and the
	// grace starts
	const lose = async () => {
		settleCalls(name => {
			return `The editor's tab disconnected while ${name} ran: it may have run or not. Once the tab is back, take a screenshot to see.`;
		});

		if (!record) {
			return;
		}

		record = {
			...record,
			disconnectedAt: Date.now(),
			socket: null,
			socketAt: null
		};
		await host.save(record);
		await schedule();
	};

	// an agent called with the link: on its first call the session is connected and the editor hears of it (the panel shows
	// Agent connected)
	const markConnected = async () => {
		if (!record || record.connected) {
			return;
		}

		record = { ...record, connected: true };
		await host.save(record);
		log('[session] agent connected');
		send({ type: 'AGENT_CONNECTED' });
	};

	// a new link's session, living LINK_LIFETIME, waiting RECONNECT_GRACE for its editor's socket
	const open = async () => {
		const now = Date.now();
		const expiresAt = now + LINK_LIFETIME;

		record = {
			commands: '[]',
			connected: false,
			disconnectedAt: now,
			endedAt: null,
			endedReason: null,
			expiresAt,
			guide: '',
			socket: null,
			socketAt: null
		};
		await host.save(record);
		await schedule();

		return { expiresAt };
	};

	// the editor's open socket, by the record's tag
	const openSocket = (): Socket | null => {
		const tag = record?.socket ?? null;

		if (!tag) {
			return null;
		}

		const socket = _.find(host.sockets(), kept => {
			return host.tag(kept) === tag;
		});

		return socket ?? null;
	};

	// one frame from the editor (its ping answered by the platform, never here), each field read as it came: a call's
	// result, counted from whichever of the session's sockets brings it, as a call belongs to the session, and answered as
	// unreadable where it isn't one MCP can carry (readResult); or its command list, from the open socket alone, with what
	// the agent is told with it (`guide`: the editor's rules for them, with the art director's text where Annotate's are among
	// them; '' where an older editor sends none), as it opens and again when they change, kept up to MAX_COMMANDS. Anything
	// else, a frame that isn't JSON included, is dropped. The person's Disconnect is a request of its own (POST
	// /sessions/end), so it ends a session whose socket is down too
	const readMessage = async ({
		socket,
		text
	}: {
		socket: Socket;
		text: string;
	}) => {
		const message: unknown = json.parse(text);
		const type: unknown = _.get(message, 'type');

		if (type === 'RESULT') {
			const id: unknown = _.get(message, 'id');

			if (!_.isString(id)) {
				return;
			}

			const pending = calls.get(id);

			if (!pending) {
				return;
			}

			const res = readResult(message);
			const ms = Date.now() - pending.startedAt;

			settle(id);

			// the name in the log as JSON, one token whatever the agent put in it (a newline would forge a line)
			const named = JSON.stringify(pending.name);

			if (!res) {
				const unreadable = callResult.failed(
					`The editor's answer to ${pending.name} couldn't be read. Take a screenshot to see whether it ran.`
				);

				log(`[call] ${named}: ${ms} ms, unreadable`);
				pending.resolve(unreadable);

				return;
			}

			const chars = _.sumBy(res.content, piece => {
				return (
					_.size(_.get(piece, 'data')) + _.size(_.get(piece, 'text'))
				);
			});
			const kb = _.round(chars / 1024, 1);

			log(
				`[call] ${named}: ${ms} ms, ${kb} KB${res.isError ? ', failed' : ''}`
			);
			pending.resolve(res);

			return;
		}

		const tag = host.tag(socket);
		const listed: unknown = _.get(message, 'commands');
		const told: unknown = _.get(message, 'guide');

		if (
			!record ||
			!tag ||
			record.socket !== tag ||
			type !== 'COMMANDS' ||
			!_.isArray(listed)
		) {
			return;
		}

		const commands = JSON.stringify(listed);
		const guide = _.isString(told) ? told : '';
		// their size as a Durable Object stores them: V8 keeps a string two bytes a UTF-16 unit as soon as it holds one
		// character past Latin-1 (the editor's ’, — and …), so twice its length is the most it takes
		const size = 2 * (_.size(commands) + _.size(guide));

		if (size > MAX_COMMANDS) {
			const kb = _.round(size / 1024);

			log(
				`[session] commands dropped: ${kb} KB, past ${MAX_COMMANDS / 1024} KB`
			);

			return;
		}

		record = { ...record, commands, guide };
		await host.save(record);
	};

	// the live session a call's link names, or why there is none: never made (or deleted ENDED_KEPT after its end), or ended
	const readSession = ():
		| { error: CallResult; session: null }
		| { error: null; session: SessionRecord } => {
		if (!record) {
			return { error: callResult.failed(INVALID_TEXT), session: null };
		}

		if (record.endedReason) {
			return {
				error: callResult.failed(ENDED_TEXT[record.endedReason]),
				session: null
			};
		}

		return { error: null, session: record };
	};

	// one of the editor's commands, run for an agent with the link (run_command), which is connected from now on, and
	// answered with its result; a plain sentence where it can't run (the link ended, the tab is away)
	const run = async ({
		input,
		name
	}: {
		input: unknown;
		name: string;
	}): Promise<CallResult> => {
		const { error } = readSession();

		if (error) {
			return error;
		}

		await markConnected();

		return forward({ input, name });
	};

	// the next deadline of a live session: its lifetime, or the grace of a tab away where sooner
	const schedule = async () => {
		if (!record) {
			return;
		}

		const grace =
			record.disconnectedAt === null
				? Infinity
				: record.disconnectedAt + RECONNECT_GRACE;

		await host.schedule(Math.min(record.expiresAt, grace));
	};

	// a message to every socket of the session that still takes one
	const send = (message: SessionMessage) => {
		_.forEach(host.sockets(), socket => {
			tell(socket, message);
		});
	};

	// a call answered (or given up on): its timer stopped and its entry gone
	const settle = (id: string) => {
		const pending = calls.get(id);

		if (pending) {
			clearTimeout(pending.timer);
		}

		calls.delete(id);
	};

	// every call on its way answered as failed, by the sentence `textFor` gives for its command
	const settleCalls = (textFor: (name: string) => string) => {
		const waiting = Array.from(calls.entries());

		_.forEach(waiting, ([id, pending]) => {
			const text = textFor(pending.name);
			const res = callResult.failed(text);

			settle(id);
			pending.resolve(res);
		});
	};

	// a message to one socket, as JSON (pong, the one plain word, is the platform's)
	const tell = (socket: Socket, message: SessionMessage) => {
		const text = JSON.stringify(message);

		socket.send(text);
	};

	return {
		acceptSocket,
		alarm,
		disconnect,
		dropSocket,
		list,
		open,
		readMessage,
		run
	};
};

// a line of the relay's log, with its time (the gaps between an agent's calls are its own thinking): never a token, never
// what a call carried
const log = (line: string) => {
	const time = new Date().toISOString().slice(11, 23);

	console.log(`${time} ${line}`);
};

// one piece of a result as MCP writes a tool's (ToolContent), with only the fields MCP reads, each a string; null for
// anything else
const readPiece = (piece: unknown): ToolContent | null => {
	const data: unknown = _.get(piece, 'data');
	const mimeType: unknown = _.get(piece, 'mimeType');
	const text: unknown = _.get(piece, 'text');
	const type: unknown = _.get(piece, 'type');

	if (type === 'text' && _.isString(text)) {
		return { text, type: 'text' };
	}

	if (type === 'image' && _.isString(data) && _.isString(mimeType)) {
		return { data, mimeType, type: 'image' };
	}

	return null;
};

// a result frame's answer as MCP's tools/call result has it: `content` a list of text and image pieces (readPiece), and
// `isError` a boolean; null for anything else, a single piece MCP can't carry included
const readResult = (message: unknown): CallResult | null => {
	const content: unknown = _.get(message, 'content');
	const isError: unknown = _.get(message, 'isError');

	if (!_.isArray(content) || !_.isBoolean(isError)) {
		return null;
	}

	const read = _.map(content, readPiece);
	const pieces = _.compact(read);

	return _.size(pieces) === _.size(content)
		? { content: pieces, isError }
		: null;
};

export default { create };
