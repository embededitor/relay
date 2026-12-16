# Embed Editor relay on Cloudflare Workers

A ready Worker for the relay of [Embed Editor](https://embededitor.com)'s MCP, from [`@embededitor/relay`](https://www.npmjs.com/package/@embededitor/relay): your users' AI agent edits the photo open in your editor, through your own address. Each link is a Durable Object, so it runs on any number of Cloudflare's machines with nothing else to set up.

**Docs:** [Your Own Relay](https://docs.embededitor.com/mcp/relay) · [Protocol](https://docs.embededitor.com/mcp/protocol)

## Deploy

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/embededitor/relay/tree/main/templates/cloudflare)

It needs `@embededitor/relay` on npm. Or set it up by hand:

## Set it up

1. In `src/index.ts`, set `allowedOrigins` to your editor's origin, as the address bar shows it (`https://shop.example.com`). The other two settings are in the [README of the package](https://www.npmjs.com/package/@embededitor/relay#settings).
2. Try it on your machine:

   ```bash
   npm install
   npm run dev      # the relay at http://localhost:8787
   ```

3. Deploy it, then give it a Custom Domain of its own (`agent.shop.example.com`) in the Worker's settings:

   ```bash
   npm run deploy
   ```

4. Give your editor the relay's address with MCP on: `<EmbedEditor agentRelay='https://agent.shop.example.com' enableAgent />`, and connect your agent to `https://agent.shop.example.com/mcp`.

## What's in it

| File | What it does |
|---|---|
| `src/index.ts` | The relay, `createRelay` with its settings in code: the Worker's `fetch`, and the Durable Object class `EditorSession` it exports, which the relay reaches through the Worker's own exports (`ctx.exports`). |
| `cloudflare.config.ts` | The Worker, for the [Cloudflare CLI](https://developers.cloudflare.com/cf/) (`cf`): its name, and `EditorSession` as a Durable Object with SQLite storage. |
| `tsconfig.json` | TypeScript's view of the Worker, with the types `cf` writes to `.cloudflare/types` when it runs. |
| `package.json` | `@embededitor/relay`, and `cf` (with Wrangler, which bundles the Worker for it) to run and deploy it. |

Keep the class name as it is: a deployed Worker's Durable Objects are found by it.
