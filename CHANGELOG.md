# Changelog

Every change to `@embededitor/relay`, newest first.

## [0.4.0] - 2026-12-27

### Changed

- The setting is `mcpSessionSecret`, and `MCP_SESSION_SECRET` in the templates' environment, where it was `agentSessionSecret` and `AGENT_SESSION_SECRET`. Rename yours when you update.
- The editor's socket goes by `ee-mcp`, where it was `ee-agent`: this version pairs with Embed Editor 5.1.3 and later, and 0.3.1 with the ones before it.
- The page a link opens in a browser calls it an Embed Editor MCP link.

## [0.3.1] - 2026-12-25

### Changed

- The package asks for lodash 4.18.1 or later (`^4.18.1`, where it asked `^4.17.21`) and ws 8.22.0 or later (`^8.22.0`, where it asked `^8.21.0`).
- The Cloudflare template runs and deploys with the Cloudflare CLI, `cf`: `cloudflare.config.ts` takes the place of `wrangler.jsonc`, and the Worker hands the relay its `EditorSession` from its own exports (`ctx.exports`), so it needs no binding and keeps working under whatever name it's deployed. `npm run dev` and `npm run deploy` are `cf dev` and `cf deploy`. The READMEs and the docs show the same setup.
- The READMEs name the props as Embed Editor 5 does: `enableMcp`, `mcpRelay` and `onMcpLink`, where they named `enableAgent`, `agentRelay` and `onAgentLink`. The relay itself works with both.

## [0.3.0] - 2026-12-02

### Changed

- The package's homepage and READMEs link to the docs' MCP pages, at `docs.embededitor.com/mcp/`, and name the feature MCP.
- The relay reads the editor's messages as `COMMANDS` and `RESULT`, in capitals like its own: it pairs with the Embed Editor release that sends them.

## [0.2.0] - 2026-11-27

### Added

- The relay on Cloudflare Workers, `@embededitor/relay/cloudflare`, with the same settings as on Node: `createRelay` gives the Worker's `fetch`, and each link is a Durable Object, the `EditorSession` class the Worker exports, under the binding `EDITOR_SESSION`.
- `relay.access(request)`, on Node and on Cloudflare: whether the relay makes a link for a request, and the CORS headers its answer carries, for a check of your own in front of `POST /sessions`. And `originAllowed`, which reads a list of origins as `allowedOrigins` does.
- `list_commands` passes on the text the editor sends with its commands for the agent, between the relay's own guide and the commands (`guide` in the editor's `commands` message; the editor's Full and Trial send the art director's text its own AI composes with while Annotate is on). The relay never reads it; an editor that sends none gets the answer as before. The relay's guide now ends saying the commands are the list at the end.
- `readJson({ max, req })`, on Node and on Cloudflare: a request's body as JSON, read up to `max` bytes, chunked or not, for a check of your own in front of `POST /sessions`; `null` past them, for no body, for a stream that fails midway and for one that isn't JSON. The relay reads the end of a link through it.
- Two ready projects in the package's `templates` folder: a Cloudflare Worker, and a Node server with Render's blueprint, and deploy buttons for Cloudflare and Render, in the READMEs and the docs, that start from the public repository `embededitor/relay`.

### Changed

- The link's page, which a browser or an agent opening the link reads, says the agent can't use the link until the MCP server is added to it once, and names the server's address in its HTML. A script used to write the address, and an agent that fetches the link, running no script, read it blank.
- The log names a link's events too (its socket opened or closed, an agent connected, its end), and each call's name, as JSON, its time and its size in KB, every line with its time.
- A text answer's type is `text/plain;charset=UTF-8`, and the link's page's `text/html; charset=utf-8`, the same on Node and Cloudflare.
- The editor's command list and its text for the agent are kept up to 1 MiB together, counted as a Durable Object stores them, two bytes a character (the Full's are about 82,000 characters, so about 170 KB): a larger list is dropped, and the agent keeps the last one.
- A link's token is 40 to 128 characters, and a command's name in `run_command` at most 128: anything longer is answered as no link, or as no command's name.

### Fixed

- Two relays made in one process each keep their own links: they shared them.
- The Node template listens on 8788 when `PORT` is set but empty, where it listened on a port of the system's choosing.
- An answer from the editor is read field by field: a result whose `content` isn't a list of text and image pieces, or whose `isError` isn't a boolean, answers its call as one the relay couldn't read, and the agent is told to take a screenshot; a result naming no call waiting, `constructor` or `__proto__` included, is dropped. A result's pieces reach the agent with the fields MCP reads alone. Such a result used to reach the agent as it came, or to throw.

## [0.1.0] - 2026-11-11

### Added

- The relay of Embed Editor's agent link, for one process on your own server: `createRelay` takes its settings as plain values (`allowedOrigins`, `agentSessionSecret`, `publicOrigin`) and gives the relay served on its own (`listen`), or its Hono app and the editor's socket server to serve yourself.
