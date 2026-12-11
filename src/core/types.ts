import type { CallResult, EndReason } from './wire.js';
import type linkSession from './link-session.js';

// the editor's socket, as each platform gives it: what the session sends on it and closes it with
type EditorSocket = {
	close: (code: number, reason: string) => void;
	send: (text: string) => void;
};
// one link's session (link-session), on a platform's socket
type LinkSession<Socket extends EditorSocket> = ReturnType<
	typeof linkSession.create<Socket>
>;
// the relay's settings, as you pass them to createRelay, on every platform
type RelaySettings = {
	// what your backend sends as `Authorization: Bearer <secret>` to make a link (openssl rand -hex 32, kept in your own
	// secret store); null, no backend makes one
	agentSessionSecret: string | null;
	// the pages whose editor may make its own link: exact origins (https://shop.example.com), every subdomain of a domain
	// (https://*.shop.example.com, never the domain itself), or '*' for every page; none, no page makes one
	allowedOrigins: string[];
	// the origin the links, the MCP server's instructions and its tools' example link name (https://agent.shop.example.com);
	// null, the one each request came in on. Set it behind a proxy or a TLS terminator
	publicOrigin: string | null;
};
// what a link's session needs of its platform (link-session): its record kept, its one deadline, and its sockets
type SessionHost<Socket extends EditorSocket> = {
	// when the socket last pinged, the platform answering the editor's ping itself; null for one that never did
	pingedAt: (socket: Socket) => number | null;
	// the record deleted, ENDED_KEPT after the session's end
	remove: () => Promise<void>;
	save: (record: SessionRecord) => Promise<void>;
	// the session's one deadline: link-session's alarm runs at `at`, the deadline before it dropped
	schedule: (at: number) => Promise<void>;
	// the session's sockets that still take a message or a close
	sockets: () => Socket[];
	// the tag a socket was kept under, null for one the session never kept
	tag: (socket: Socket) => string | null;
};
// one link's record, named by its token's hash: the token itself is kept nowhere
type SessionRecord = {
	// the commands the editor offers, as JSON: the relay never reads them, and a Durable Object's RPC types a JSON Schema no
	// deeper than a string
	commands: string;
	// an agent has called with this link: the editor shows it connected from then on
	connected: boolean;
	// since when no editor's socket is open; null while one is
	disconnectedAt: number | null;
	endedAt: number | null;
	endedReason: EndReason | null;
	expiresAt: number;
	// what the editor tells the agent with its commands, as it came: its rules for them, and the art director's text where
	// Annotate's are among them; '' where an older editor sends none
	guide: string;
	// the open socket's tag, and when it opened (a socket silent since then never pinged): a socket replaced by a newer one
	// closes without ending anything
	socket: string | null;
	socketAt: number | null;
};
// how the routes reach a link's session on each platform, by its token's hash: in the process's memory on Node, a
// Durable Object on Cloudflare
type Sessions = {
	end: (input: { closed: boolean; hash: string }) => Promise<void>;
	list: (hash: string) => Promise<CallResult>;
	open: (hash: string) => Promise<{ expiresAt: number }>;
	run: (input: {
		hash: string;
		input: unknown;
		name: string;
	}) => Promise<CallResult>;
	// the editor's socket, the request's upgrade answered as the platform does it
	socket: (input: { hash: string; req: Request }) => Promise<Response>;
};

export type {
	EditorSocket,
	LinkSession,
	RelaySettings,
	SessionHost,
	SessionRecord,
	Sessions
};
