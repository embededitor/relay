import _ from 'lodash';

import { SOCKET_PROTOCOL } from './constants.js';
import access from './access.js';
import linkToken from './link-token.js';
import mcp from './mcp.js';
import requestBody from './request-body.js';
import type { RelaySettings, Sessions } from './types.js';

// The relay's routes, the same on every platform: the MCP server (/mcp, two tools, the link in every call), a new link
// for an editor (POST /sessions, from a page the relay allows or the integrator's server: access), its end
// (POST /sessions/end), the editor's socket (/socket, its token in the subprotocol, upgraded by the platform), and the
// page a link opens in a browser or an agent fetches (/link, and the root: its token after the #, which never reaches the
// server). Each platform gives the routes its sessions (Sessions) with every request

// whether a request may make a link, and the CORS headers its answer carries (access.read, on the relay's settings)
type ReadAccess = (
	req: Request
) => Promise<{ allowed: boolean; headers: Record<string, string> }>;

// the end of a link may come from any page: its token is the proof (the person's Disconnect, the tab's beacon)
const END_CORS_HEADERS = {
	'access-control-allow-headers': 'content-type',
	'access-control-allow-methods': 'POST, OPTIONS',
	'access-control-allow-origin': '*'
};
// what a request that may not make a link is told
const FORBIDDEN_TEXT =
	"A link is made by the editor on a page this relay allows (allowedOrigins), or by your server with the relay's secret (Authorization: Bearer <agentSessionSecret>).";
// the body of POST /sessions/end is a token and a flag: anything far larger is not one, and is not read
const MAX_END_BODY = 4096;
// a text answer's type, the one the Fetch standard gives a string body, written out: Node's server (@hono/node-server's
// Response, in place of the global one) gives a body with headers of its own none
const TEXT_TYPE = 'text/plain;charset=UTF-8';

// the routes on the relay's settings: `fetch` answers a request on the sessions the platform gives, and `access` says
// whether a request may make a link, with the CORS headers its answer carries (for a check of a relay's own in front of
// POST /sessions, as the hosted relay's public keys)
const create = ({
	agentSessionSecret,
	allowedOrigins,
	publicOrigin
}: RelaySettings) => {
	const readAccess: ReadAccess = req => {
		const authorization = req.headers.get('authorization');
		const origin = req.headers.get('origin');

		return access.read({
			agentSessionSecret,
			allowedOrigins,
			authorization,
			origin
		});
	};

	// a request to the relay, its failure logged and answered 500
	const fetch = async (
		req: Request,
		sessions: Sessions
	): Promise<Response> => {
		try {
			return await route({ publicOrigin, readAccess, req, sessions });
		} catch (err) {
			console.error(err);

			return textResponse({
				headers: {},
				status: 500,
				text: 'Internal error'
			});
		}
	};

	return { access: readAccess, fetch };
};

// a new link (POST /sessions), for a page in allowedOrigins or a backend with the secret: its token made here, its
// session opened, and its link naming the relay at `relay`
const createLink = async ({
	readAccess,
	relay,
	req,
	sessions
}: {
	readAccess: ReadAccess;
	relay: string;
	req: Request;
	sessions: Sessions;
}): Promise<Response> => {
	const { allowed, headers } = await readAccess(req);

	if (req.method === 'OPTIONS') {
		return new Response(null, { headers, status: 204 });
	}

	if (req.method !== 'POST') {
		return textResponse({
			headers,
			status: 405,
			text: 'Method not allowed'
		});
	}

	if (!allowed) {
		return Response.json(
			{ error: 'FORBIDDEN', message: FORBIDDEN_TEXT },
			{ headers, status: 403 }
		);
	}

	const token = linkToken.create();
	const hash = await linkToken.hash(token);
	const { expiresAt } = await sessions.open(hash);

	return Response.json(
		{ expiresAt, link: `${relay}/link#${token}`, token },
		{ headers }
	);
};

// what a request to end a session holds as JSON: its token and whether the tab is closing (`closed`, the beacon's); null for
// anything else, a body past MAX_END_BODY included
const endBody = async (
	req: Request
): Promise<{ closed: boolean; token: string } | null> => {
	const body = await requestBody.readJson({ max: MAX_END_BODY, req });
	const given = _.get(body, 'token');
	const token = linkToken.read(given);

	return token ? { closed: _.get(body, 'closed') === true, token } : null;
};

// the person's Disconnect, or the tab closing (a beacon, `closed`): the token in the body, never in the URL. A token
// naming no session, or one that ended, changes nothing
const endLink = async ({
	req,
	sessions
}: {
	req: Request;
	sessions: Sessions;
}): Promise<Response> => {
	if (req.method === 'OPTIONS') {
		return new Response(null, { headers: END_CORS_HEADERS, status: 204 });
	}

	const body = req.method === 'POST' ? await endBody(req) : null;

	if (!body) {
		return textResponse({
			headers: END_CORS_HEADERS,
			status: 400,
			text: 'Expected a token'
		});
	}

	const hash = await linkToken.hash(body.token);

	await sessions.end({ closed: body.closed, hash });

	return new Response(null, { headers: END_CORS_HEADERS, status: 204 });
};

// the page a person sees opening the link in a browser, and an agent without the MCP server reads fetching it: what to
// add to the agent, the MCP server's `address` written in its HTML (an agent runs no script); the token after the #
// never reaches the relay
const linkPage = (address: string): string => {
	const code = _.escape(address);

	return [
		'<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
		'<title>Embed Editor agent link</title>',
		'<body style="background:#111;color:#eee;font:16px/1.5 system-ui,sans-serif;margin:0;padding:32px;max-width:640px">',
		'<h1 style="font-size:20px">This is an Embed Editor agent link</h1>',
		`<p>Your agent can't use it yet: add the MCP server <code>${code}</code> to it once, then paste this link again with your request.</p>`,
		"<p>The agent then edits the photo open in your editor's tab, and you watch it happen there.</p>",
		'</body></html>'
	].join('');
};

// the editor's socket: 400 for anything but its upgrade, which the platform answers whatever its session's state
const openSocket = async ({
	req,
	sessions
}: {
	req: Request;
	sessions: Sessions;
}): Promise<Response> => {
	const token = socketToken(req.headers);

	if (!token) {
		return textResponse({
			headers: {},
			status: 400,
			text: 'Expected the editor socket'
		});
	}

	const hash = await linkToken.hash(token);

	return sessions.socket({ hash, req });
};

// a request answered by its path; any other path, 404
const route = async ({
	publicOrigin,
	readAccess,
	req,
	sessions
}: {
	publicOrigin: string | null;
	readAccess: ReadAccess;
	req: Request;
	sessions: Sessions;
}): Promise<Response> => {
	const { origin, pathname } = new URL(req.url);
	// the origin the links and the MCP server's words name: publicOrigin, else the request's own
	const relay = publicOrigin ?? origin;

	if (pathname === '/mcp') {
		return mcp.handle({ origin: relay, req, sessions });
	}

	if (pathname === '/sessions') {
		return createLink({ readAccess, relay, req, sessions });
	}

	if (pathname === '/sessions/end') {
		return endLink({ req, sessions });
	}

	if (pathname === '/socket') {
		return openSocket({ req, sessions });
	}

	if (pathname === '/' || pathname === '/link') {
		const page = linkPage(`${relay}/mcp`);

		return new Response(page, {
			headers: { 'content-type': 'text/html; charset=utf-8' }
		});
	}

	return textResponse({ headers: {}, status: 404, text: 'Not found' });
};

// the token of the editor's socket: an upgrade (RFC 6455's Upgrade token in any case), with the subprotocols ee-agent and
// the token, in that order; null for anything else
const socketToken = (headers: Headers): string | null => {
	const offered = headers.get('sec-websocket-protocol') ?? '';
	const upgrade = headers.get('upgrade') ?? '';
	const protocols = _.map(offered.split(','), protocol => {
		return protocol.trim();
	});
	const [protocol, token = ''] = protocols;

	return upgrade.toLowerCase() === 'websocket' &&
		protocol === SOCKET_PROTOCOL &&
		linkToken.valid(token)
		? token
		: null;
};

// a text answer, its type written out (TEXT_TYPE)
const textResponse = ({
	headers,
	status,
	text
}: {
	headers: Record<string, string>;
	status: number;
	text: string;
}): Response => {
	return new Response(text, {
		headers: { ...headers, 'content-type': TEXT_TYPE },
		status
	});
};

export default { create };
