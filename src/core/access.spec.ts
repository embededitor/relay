import { describe, expect, it } from 'vitest';

import access from './access.js';

describe('src/core/access', () => {
	describe('read', () => {
		const settings = {
			allowedOrigins: ['http://localhost:5173', 'http://localhost:5290'],
			mcpSessionSecret: '3f'.repeat(32)
		};

		it('should let the editor on a page the list names, exactly, under a subdomain pattern or under `*`, create a link, its answer naming that page alone', async () => {
			const cases = [
				{
					allowedOrigins: settings.allowedOrigins,
					origin: 'http://localhost:5290'
				},
				{
					allowedOrigins: settings.allowedOrigins,
					origin: 'http://localhost:5173'
				},
				{
					allowedOrigins: ['https://shop.example.com'],
					origin: 'https://shop.example.com'
				},
				{
					allowedOrigins: ['https://*.preview.example.com'],
					origin: 'https://ai.preview.example.com'
				},
				{
					allowedOrigins: ['https://*.preview.example.com'],
					origin: 'https://ai-expand.v2.preview.example.com'
				},
				{
					allowedOrigins: [
						'http://localhost:5173',
						'http://*.localhost:5173'
					],
					origin: 'http://shop.localhost:5173'
				},
				{ allowedOrigins: ['*'], origin: 'https://shop.example.com' }
			];

			for (const { allowedOrigins, origin } of cases) {
				const res = await access.read({
					...settings,
					allowedOrigins,
					authorization: null,
					origin
				});

				expect(res).toEqual({
					allowed: true,
					headers: {
						'access-control-allow-headers': 'content-type',
						'access-control-allow-methods': 'POST, OPTIONS',
						'access-control-allow-origin': origin,
						vary: 'origin'
					}
				});
			}
		});

		it('should refuse a page the list does not name, a subdomain pattern naming neither its domain itself nor another scheme, port or domain, a `*` that is not the whole entry, a request with no page even under `*`, and every page under an empty list, its answer allowing no origin', async () => {
			const cases = [
				{
					allowedOrigins: settings.allowedOrigins,
					origin: 'https://evil.example'
				},
				{
					allowedOrigins: settings.allowedOrigins,
					origin: 'http://localhost:52900'
				},
				{
					allowedOrigins: settings.allowedOrigins,
					origin: 'https://localhost:5290'
				},
				{ allowedOrigins: settings.allowedOrigins, origin: null },
				{
					allowedOrigins: ['https://example.com'],
					origin: 'https://shop.example.com'
				},
				{
					allowedOrigins: ['https://*.preview.example.com'],
					origin: 'https://preview.example.com'
				},
				{
					allowedOrigins: ['https://*.preview.example.com'],
					origin: 'http://ai.preview.example.com'
				},
				{
					allowedOrigins: ['https://*.preview.example.com'],
					origin: 'https://ai.preview.example.com:8443'
				},
				{
					allowedOrigins: ['https://*.preview.example.com'],
					origin: 'https://aipreview.example.com'
				},
				{
					allowedOrigins: ['https://*.preview.example.com'],
					origin: 'https://ai.preview.example.com.evil.example'
				},
				{
					allowedOrigins: ['https://*.preview.example.com'],
					origin: 'https://.preview.example.com'
				},
				{
					allowedOrigins: ['https://*.preview.example.com'],
					origin: 'https://user@ai.preview.example.com'
				},
				{
					allowedOrigins: ['http://*.localhost:5173'],
					origin: 'http://shop.localhost:51730'
				},
				{
					allowedOrigins: ['https://*'],
					origin: 'https://shop.example.com'
				},
				{
					allowedOrigins: ['*.example.com'],
					origin: 'https://shop.example.com'
				},
				{ allowedOrigins: ['*'], origin: null },
				{ allowedOrigins: [], origin: 'http://localhost:5290' }
			];

			for (const { allowedOrigins, origin } of cases) {
				const res = await access.read({
					...settings,
					allowedOrigins,
					authorization: null,
					origin
				});

				expect(res).toEqual({
					allowed: false,
					headers: { vary: 'origin' }
				});
			}
		});

		it("should let the integrator's server with mcpSessionSecret as its bearer create a link, its answer allowing no origin", async () => {
			const authorizations = [
				`Bearer ${settings.mcpSessionSecret}`,
				`bearer ${settings.mcpSessionSecret}`
			];

			for (const authorization of authorizations) {
				const res = await access.read({
					...settings,
					authorization,
					origin: null
				});

				expect(res).toEqual({
					allowed: true,
					headers: { vary: 'origin' }
				});
			}
		});

		it('should refuse a wrong bearer, and every bearer with no mcpSessionSecret', async () => {
			const cases = [
				{
					authorization: 'Bearer wrong',
					mcpSessionSecret: settings.mcpSessionSecret
				},
				{
					authorization: `Bearer ${settings.mcpSessionSecret}0`,
					mcpSessionSecret: settings.mcpSessionSecret
				},
				{
					authorization: `Bearer ${settings.mcpSessionSecret.slice(0, -1)}`,
					mcpSessionSecret: settings.mcpSessionSecret
				},
				{
					authorization: settings.mcpSessionSecret,
					mcpSessionSecret: settings.mcpSessionSecret
				},
				{
					authorization: `Basic ${settings.mcpSessionSecret}`,
					mcpSessionSecret: settings.mcpSessionSecret
				},
				{ authorization: 'Bearer', mcpSessionSecret: null },
				{ authorization: 'Bearer anything', mcpSessionSecret: null }
			];

			for (const { authorization, mcpSessionSecret } of cases) {
				const res = await access.read({
					...settings,
					authorization,
					mcpSessionSecret,
					origin: null
				});

				expect(res).toEqual({
					allowed: false,
					headers: { vary: 'origin' }
				});
			}
		});

		it('should let the right bearer through from a page the list does not name, its answer still allowing no origin', async () => {
			const res = await access.read({
				...settings,
				authorization: `Bearer ${settings.mcpSessionSecret}`,
				origin: 'https://evil.example'
			});

			expect(res).toEqual({ allowed: true, headers: { vary: 'origin' } });
		});
	});
});
