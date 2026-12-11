import _ from 'lodash';
import { afterEach, describe, expect, it, vi } from 'vitest';

import linkToken from './link-token.js';
import relayRoutes from './routes.js';
import type { Sessions } from './types.js';

const secret = 's'.repeat(64);
const settings = {
	agentSessionSecret: secret,
	allowedOrigins: ['https://shop.example.com'],
	publicOrigin: null
};
const token = 'k'.repeat(43);

// the sessions a request reaches, each answer as a spec gives it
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

describe('src/core/routes', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('create', () => {
		describe('access', () => {
			// the hosted relay's public-key check reads it in front of POST /sessions
			it("should read who may make a link from the request's Origin and Authorization, with the page's CORS", async () => {
				const routes = relayRoutes.create(settings);
				const requests = [
					new Request('https://agent.example.com/sessions', {
						headers: { origin: 'https://shop.example.com' },
						method: 'POST'
					}),
					new Request('https://agent.example.com/sessions', {
						headers: { authorization: `Bearer ${secret}` },
						method: 'POST'
					}),
					new Request('https://agent.example.com/sessions', {
						headers: { origin: 'https://evil.example.com' },
						method: 'POST'
					})
				];
				const res = await Promise.all(_.map(requests, routes.access));

				expect(res).toEqual([
					{
						allowed: true,
						headers: {
							'access-control-allow-headers': 'content-type',
							'access-control-allow-methods': 'POST, OPTIONS',
							'access-control-allow-origin':
								'https://shop.example.com',
							vary: 'origin'
						}
					},
					{ allowed: true, headers: { vary: 'origin' } },
					{ allowed: false, headers: { vary: 'origin' } }
				]);
			});
		});

		describe('fetch', () => {
			// behind a proxy the request's origin isn't the one the person reaches
			it('should make a link naming publicOrigin where set, else the address the request came in on, its session opened by the hash of the token it gives', async () => {
				const open = vi.fn().mockResolvedValue({ expiresAt: 7 });
				const sessions = fakeSessions({ open });
				let links: string[] = [];
				let hashes: string[] = [];

				for (const publicOrigin of [
					null,
					'https://agent.shop.example.com'
				]) {
					const routes = relayRoutes.create({
						...settings,
						publicOrigin
					});
					const req = new Request('http://10.0.0.5:8788/sessions', {
						headers: { authorization: `Bearer ${secret}` },
						method: 'POST'
					});
					const res = await routes.fetch(req, sessions);
					const text = await res.text();
					const body: {
						expiresAt: number;
						link: string;
						token: string;
					} = JSON.parse(text);
					const hash = await linkToken.hash(body.token);

					links = [
						...links,
						body.link.replace(body.token, '<token>')
					];
					hashes = [...hashes, hash];
				}

				expect([links, open.mock.calls]).toEqual([
					[
						'http://10.0.0.5:8788/link#<token>',
						'https://agent.shop.example.com/link#<token>'
					],
					_.map(hashes, hash => {
						return [hash];
					})
				]);
			});

			// a token and a flag are a few dozen bytes: a body far larger is no end request, and is never read whole
			it('should end the session a body names, and refuse a body over 4 KB with 400, by its content-length or by the bytes read, every answer open to any page', async () => {
				const end = vi.fn();
				const routes = relayRoutes.create(settings);
				const body = JSON.stringify({ closed: true, token });
				const padded = JSON.stringify({
					closed: true,
					pad: 'é'.repeat(2048),
					token
				});
				const requests = [
					new Request('http://localhost:8787/sessions/end', {
						body,
						method: 'POST'
					}),
					new Request('http://localhost:8787/sessions/end', {
						body,
						headers: { 'content-length': '4097' },
						method: 'POST'
					}),
					new Request('http://localhost:8787/sessions/end', {
						body: padded,
						method: 'POST'
					}),
					new Request('http://localhost:8787/sessions/end', {
						method: 'GET'
					})
				];
				let answers: {
					allowOrigin: string | null;
					status: number;
					text: string;
				}[] = [];

				for (const req of requests) {
					const res = await routes.fetch(req, fakeSessions({ end }));
					const text = await res.text();

					answers = [
						...answers,
						{
							allowOrigin: res.headers.get(
								'access-control-allow-origin'
							),
							status: res.status,
							text
						}
					];
				}

				const hash = await linkToken.hash(token);

				expect(answers).toEqual([
					{ allowOrigin: '*', status: 204, text: '' },
					{ allowOrigin: '*', status: 400, text: 'Expected a token' },
					{ allowOrigin: '*', status: 400, text: 'Expected a token' },
					{ allowOrigin: '*', status: 400, text: 'Expected a token' }
				]);
				expect(end.mock.calls).toEqual([[{ closed: true, hash }]]);
			});

			// RFC 6455's Upgrade token is case-insensitive: a client may send WebSocket
			it("should hand the platform the editor's socket whatever the case of its Upgrade header, and refuse what isn't the upgrade with the token as it stands", async () => {
				const socket = vi.fn().mockImplementation(async () => {
					return new Response('socket');
				});
				const routes = relayRoutes.create(settings);
				const cases = [
					{ protocols: `ee-agent, ${token}`, upgrade: 'websocket' },
					{ protocols: `ee-agent,${token}`, upgrade: 'WebSocket' },
					{ protocols: `ee-agent, ${token}`, upgrade: 'h2c' },
					{ protocols: `ee-agent, x#${token}`, upgrade: 'websocket' },
					{ protocols: `chat, ${token}`, upgrade: 'websocket' }
				];
				let answers: { status: number; text: string }[] = [];

				for (const { protocols, upgrade } of cases) {
					const req = new Request('http://localhost:8787/socket', {
						headers: {
							'sec-websocket-protocol': protocols,
							upgrade
						}
					});
					const res = await routes.fetch(
						req,
						fakeSessions({ socket })
					);
					const text = await res.text();

					answers = [...answers, { status: res.status, text }];
				}

				const hash = await linkToken.hash(token);

				expect(answers).toEqual([
					{ status: 200, text: 'socket' },
					{ status: 200, text: 'socket' },
					{ status: 400, text: 'Expected the editor socket' },
					{ status: 400, text: 'Expected the editor socket' },
					{ status: 400, text: 'Expected the editor socket' }
				]);
				expect(
					_.map(socket.mock.calls, ([input]) => {
						return input.hash;
					})
				).toEqual([hash, hash]);
			});

			it("should answer the link's page at the root and /link, for any method, and 404 anywhere else", async () => {
				const routes = relayRoutes.create(settings);
				const requests = [
					new Request('http://localhost:8787/'),
					new Request('http://localhost:8787/link', {
						method: 'POST'
					}),
					new Request('http://localhost:8787/sessions/')
				];
				let answers: {
					status: number;
					title: boolean;
					type: string | null;
				}[] = [];

				for (const req of requests) {
					const res = await routes.fetch(req, fakeSessions({}));
					const text = await res.text();

					answers = [
						...answers,
						{
							status: res.status,
							title: text.includes(
								'<title>Embed Editor agent link</title>'
							),
							type: res.headers.get('content-type')
						}
					];
				}

				expect(answers).toEqual([
					{
						status: 200,
						title: true,
						type: 'text/html; charset=utf-8'
					},
					{
						status: 200,
						title: true,
						type: 'text/html; charset=utf-8'
					},
					{
						status: 404,
						title: false,
						type: 'text/plain;charset=UTF-8'
					}
				]);
			});

			// an agent without the MCP server that fetches the link reads the page and runs no script: the address is in its
			// HTML, publicOrigin's behind a proxy, else the one the request came in on
			it("should name the MCP server's address in the link's page itself, with no script", async () => {
				let pages: { address: boolean; script: boolean }[] = [];

				for (const { address, publicOrigin } of [
					{ address: 'http://10.0.0.5:8788/mcp', publicOrigin: null },
					{
						address: 'https://agent.shop.example.com/mcp',
						publicOrigin: 'https://agent.shop.example.com'
					}
				]) {
					const routes = relayRoutes.create({
						...settings,
						publicOrigin
					});
					const req = new Request('http://10.0.0.5:8788/link');
					const res = await routes.fetch(req, fakeSessions({}));
					const text = await res.text();

					pages = [
						...pages,
						{
							address: text.includes(
								`add the MCP server <code>${address}</code> to it once`
							),
							script: text.includes('<script')
						}
					];
				}

				expect(pages).toEqual([
					{ address: true, script: false },
					{ address: true, script: false }
				]);
			});

			it('should answer 500 where a session fails, the error logged', async () => {
				const error = vi
					.spyOn(console, 'error')
					.mockImplementation(vi.fn());
				const failure = new Error('storage down');
				const open = vi.fn().mockRejectedValue(failure);
				const routes = relayRoutes.create(settings);
				const req = new Request('http://localhost:8787/sessions', {
					headers: { origin: 'https://shop.example.com' },
					method: 'POST'
				});
				const res = await routes.fetch(req, fakeSessions({ open }));
				const text = await res.text();

				expect([res.status, text, error.mock.calls]).toEqual([
					500,
					'Internal error',
					[[failure]]
				]);
			});
		});
	});
});
