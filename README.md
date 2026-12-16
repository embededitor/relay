# @embededitor/relay

The relay of [Embed Editor](https://embededitor.com)'s MCP, to run on your own server: on Node, or on Cloudflare Workers.

With MCP, your users' own AI agent (Claude, ChatGPT, Codex, Cursor) edits the photo open in your editor. They copy a link from the editor, paste it into their agent with a request ("blur the faces"), and watch each change land. The relay is the small server in between: the editor connects to it, the agent calls it over MCP, and it passes each call to the editor and the answer back. It keeps no photo and no call.

You don't need it to use MCP: every editor links through Embed Editor's relay, at `https://agent.embededitor.com`. Run your own when:

- the link and How to Connect must show your own address (a white-label editor);
- only your signed-in users may make a link;
- the agent's calls must pass only through your own servers.

**Docs:** [Your Own Relay](https://docs.embededitor.com/mcp/relay), step by step · [MCP](https://docs.embededitor.com/mcp/overview) · [Protocol](https://docs.embededitor.com/mcp/protocol)

## Install

```bash
npm install @embededitor/relay
```

The relay is one implementation with two entries, each with the same settings:

- `@embededitor/relay`, on Node 20 or later: one process, every link in its memory.
- `@embededitor/relay/cloudflare`, on Cloudflare Workers: each link a Durable Object, on any number of machines.

The Node entry's dependencies (Hono, its Node server, `ws` and its types, which the Node entry's types name) install with the package on either platform; a Worker's bundle takes only what the Cloudflare entry imports.

## On Node

```js
import { createRelay } from '@embededitor/relay';

const relay = createRelay({
	agentSessionSecret: null,
	allowedOrigins: ['https://shop.example.com'],
	publicOrigin: 'https://agent.shop.example.com'
});

relay.listen(8788);
```

Then:

1. Put the relay at a public HTTPS address of its own, like `https://agent.shop.example.com`, behind your reverse proxy or hosting platform. It needs WebSockets.
2. Give your editor that address, with MCP on: `<EmbedEditor agentRelay='https://agent.shop.example.com' enableAgent />`.
3. Connect your agent to `https://agent.shop.example.com/mcp`. In Claude Code: `claude mcp add --transport http photo-editor https://agent.shop.example.com/mcp`. The editor's **How to Connect** shows your users the same steps.

## On Cloudflare Workers

```ts
import { createRelay, EditorSession } from '@embededitor/relay/cloudflare';

const relay = createRelay({
	agentSessionSecret: null,
	allowedOrigins: ['https://shop.example.com'],
	publicOrigin: null
});

export { EditorSession };
export default {
	fetch: (req: Request, _env: Env, ctx: ExecutionContext) => {
		return relay.fetch(req, { EDITOR_SESSION: ctx.exports.EditorSession });
	}
};
```

The Worker exports the Durable Object class, `EditorSession`, one per link, and hands it to the relay as `EDITOR_SESSION`, from its own exports (`ctx.exports`). In `cloudflare.config.ts`, for the [Cloudflare CLI](https://developers.cloudflare.com/cf/) (`cf`):

```ts
import { defineConfig, exports } from 'cf/config';

import * as entrypoint from './src/index' with { type: 'cf-worker' };

export default defineConfig({
	worker: {
		compatibilityDate: '2026-10-12',
		entrypoint,
		exports: { EditorSession: exports.durableObject({ storage: 'sqlite' }) },
		name: 'shop-agent-relay'
	}
});
```

Then `npx cf deploy`, and give the Worker a Custom Domain of its own (`agent.shop.example.com`): the links name the address each request came in on, so `publicOrigin` can stay `null`.

## Templates

Two ready projects ship in the package's `templates` folder, each a folder to copy whole and deploy (`node_modules/@embededitor/relay/templates/…` once installed): `templates/cloudflare`, a Worker with its `cloudflare.config.ts` and Durable Object, and `templates/node`, a server (Render's blueprint is `render.yaml` at the repository's root; Railway runs it as a plain Node app). Each has a README that says what to set.

## Deploy

The buttons start from the templates in the public repository, [`embededitor/relay`](https://github.com/embededitor/relay), a copy of this folder. They need `@embededitor/relay` published on npm, as the templates install it from there.

- **Cloudflare:** [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/embededitor/relay/tree/main/templates/cloudflare) It deploys the Worker and its Durable Object from `cloudflare.config.ts`, with `cf`.
- **Render:** [![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/embededitor/relay) It reads `render.yaml` at the repository's root, which points at `templates/node`.
- **Railway:** a new project from the GitHub repository, with the root directory `templates/node`. There is no button: it needs a template published on Railway's dashboard.

## Settings

`createRelay` takes plain values. Write them in the code, or read them from wherever you keep your configuration.

| Setting | What it does |
|---|---|
| `allowedOrigins` | The pages whose editor makes its own link: an exact origin (`'https://shop.example.com'`), every subdomain of a domain (`'https://*.shop.example.com'`, not the domain itself), or `'*'` for every page. `[]`: no page makes one. |
| `agentSessionSecret` | A secret your backend sends as `Authorization: Bearer <secret>` to make a link for a signed-in user, so no page makes one on its own. A value from `openssl rand -hex 32`, kept in your secret store, never in git or a page. `null`: no backend makes one. |
| `publicOrigin` | The address the links name, the one your users' browsers and agents reach. `null`: the address each request came in on. Set it behind a proxy, or when your backend calls the relay on an internal address. |

With no page in `allowedOrigins` and no `agentSessionSecret`, the relay makes no link. With `'*'`, any site's editor makes one through your relay, and each link holds a Durable Object on Cloudflare, or memory on Node, until it ends. The relay counts no requests: if you open it to every page, put a check of your own in front of `POST /sessions` (`relay.access` and `readJson` are for that), or a rate limit at your proxy or host.

For links made by your backend, for signed-in users only, with the editor's `onAgentLink`, see [Only Signed-In Users](https://docs.embededitor.com/mcp/relay#only-signed-in-users).

## In Your Own Server

On Node, `createRelay` also gives the relay's [Hono](https://hono.dev) app and the editor's socket server, to serve them yourself:

```js
import { createRelay } from '@embededitor/relay';
import { serve } from '@hono/node-server';

const { app, websocket } = createRelay({ agentSessionSecret: null, allowedOrigins: ['https://shop.example.com'], publicOrigin: null });

serve({ fetch: app.fetch, port: 8788, websocket });
```

The relay answers at the root of its address, so give it a host of its own. Every link lives in the process's memory: run one process per relay.

## API

| Export | What it is |
|---|---|
| `createRelay(settings)` | The relay. On Node: `listen(port)`, `app` and `websocket`, and `access`. On Cloudflare: `fetch(request, env)` and `access`. |
| `relay.access(request)` | Whether the relay makes a link for a `POST /sessions` (a page `allowedOrigins` names, or the secret), and the CORS headers its answer carries: `{ allowed, headers }`. For a check of your own in front of the relay's, answered with those headers. |
| `originAllowed({ entries, origin })` | Whether one of `entries`, read as `allowedOrigins` reads its own (an exact origin, a subdomain pattern or `'*'`), names `origin`. `false` for a request with no `Origin`. |
| `readJson({ max, req })` | A request's body as JSON, read up to `max` bytes: `null` past them (by its `content-length`, or by the bytes read, chunked or not, the rest never read), for no body, for a stream that fails midway (an upload cut), and for one that isn't JSON. For a check of your own that reads the body of `POST /sessions`: read it from `request.clone()`, so the relay gets the request whole. |
| `EditorSession` | On Cloudflare: the Durable Object class the Worker exports. |
| `RelaySettings` | The settings' type. |

## Limits

| Limit | Value |
|---|---|
| A link's lifetime | 2 hours |
| A tab away before its link ends | 2 minutes |
| A call's wait for the editor | 55 s |
| An ended link's record, so a late call hears why | 1 hour |
| A message from the editor (a whole-photo screenshot is about 113 KB) | 8 MiB on Node, 32 MiB on Cloudflare |
| The editor's commands and its text for the agent, counted as a Durable Object stores them, two bytes a character (the Full's are about 82,000 characters, so about 170 KB): a larger list is dropped, and the agent keeps the last one | 1 MiB |

<!-- the Full's commands and text, 81,653 characters (the list's 70,969 and the text's 10,684), 163,306 bytes so counted, on 2026-11-26 at ai-mcp's 08ecdaaa, rounded up to two significant digits: editor-docs/mcp/protocol.mdx's list_commands -->

The relay keeps only each link token's SHA-256. Its log names each command (as JSON, so a name is one token on its line), its time and its size, never the token or what a call carried.

## License

MIT, © Rohde Softwares.
