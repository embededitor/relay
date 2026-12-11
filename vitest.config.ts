import { defineConfig } from 'vitest/config';
import path from 'node:path';

// the relay in Node: the core's routes, sessions and MCP server, the Node relay as an integrator's server runs it (its
// routes, the editor's socket and the MCP calls through it), and the Cloudflare relay's Worker and Durable Object on a
// stand-in of the runtime's module; the runtime itself is tried against `wrangler dev`
export default defineConfig({
	resolve: {
		alias: {
			'cloudflare:workers': path.resolve(
				import.meta.dirname,
				'../test-tools/cloudflare-workers.ts'
			)
		}
	},
	test: { environment: 'node', include: ['src/**/*.spec.ts'] }
});
