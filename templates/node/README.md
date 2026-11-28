# Embed Editor relay on Node

A ready server for the relay of [Embed Editor](https://embededitor.com)'s agent link, from [`@embededitor/relay`](https://www.npmjs.com/package/@embededitor/relay): your users' AI agent edits the photo open in your editor, through your own address. It runs on Node 20 or later, on any host that runs a Node app with WebSockets.

**Docs:** [Your Own Relay](https://docs.embededitor.com/agent-link/relay) · [Protocol](https://docs.embededitor.com/agent-link/protocol)

## Deploy

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/embededitor/relay)

It needs `@embededitor/relay` on npm. The button reads `render.yaml` at the root of the [public repository](https://github.com/embededitor/relay). Or set it up by hand:

## Set it up

1. In `index.js`, set `allowedOrigins` to your editor's origin, as the address bar shows it (`https://shop.example.com`), and `publicOrigin` to the relay's public HTTPS address (`https://agent.shop.example.com`). The other setting is in the [README of the package](https://www.npmjs.com/package/@embededitor/relay#settings).
2. Try it on your machine:

   ```bash
   npm install
   npm start        # the relay at http://localhost:8788
   ```

3. Deploy it as a Node app:
   - **Render:** `render.yaml`, at the public repository's root, is the blueprint: a web service in this folder that runs `npm install`, then `npm start`.
   - **Railway:** a plain Node app; it runs `npm start`.
   - **Anywhere else:** `npm install` and `npm start`, behind your reverse proxy, which must pass WebSockets on.

   Both hosts give the app its port in `PORT`, which `index.js` listens on. Run one instance: every link lives in the process's memory.
4. Give your editor the relay's address with the agent link on: `<EmbedEditor agentRelay='https://agent.shop.example.com' enableAgent />`, and connect your agent to `https://agent.shop.example.com/mcp`.

## What's in it

| File | What it does |
|---|---|
| `index.js` | The relay, `createRelay` with its settings in code, listening on the host's port. |
| `package.json` | `@embededitor/relay`, and `npm start`. |
