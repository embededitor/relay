import { createRelay, EditorSession } from '@embededitor/relay/cloudflare';

// Embed Editor's MCP relay on Cloudflare Workers. Set its three settings (README.md), then deploy
const relay = createRelay({
	// what your backend sends as `Authorization: Bearer <secret>` to make a link; null, no backend makes one
	agentSessionSecret: null,
	// the pages whose editor makes its own link: your editor's origin, as the address bar shows it
	allowedOrigins: ['https://shop.example.com'],
	// the address the links name; null, the one each request came in on: your Worker's own
	publicOrigin: null
});

export { EditorSession };
export default {
	// each link is an EditorSession, reached through the Worker's own exports
	fetch: (req: Request, _env: Env, ctx: ExecutionContext) => {
		return relay.fetch(req, { EDITOR_SESSION: ctx.exports.EditorSession });
	}
};
