import { defineConfig, exports } from 'cf/config';

import * as entrypoint from './src/index' with { type: 'cf-worker' };

// The relay's Worker. Each link is a Durable Object, the class src/index.ts exports, EditorSession: keep its name once
// deployed, since the Worker's Durable Objects are found by it
export default defineConfig({
	worker: {
		compatibilityDate: '2026-10-12',
		entrypoint,
		exports: {
			EditorSession: exports.durableObject({ storage: 'sqlite' })
		},
		name: 'embed-editor-relay'
	}
});
