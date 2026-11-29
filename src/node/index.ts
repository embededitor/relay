// @embededitor/relay on Node: Embed Editor's MCP relay, to run on your own server (README.md,
// https://docs.embededitor.com/mcp/relay). On Cloudflare Workers, @embededitor/relay/cloudflare
import access from '../core/access.js';
import node from './relay.js';
import requestBody from '../core/request-body.js';

const { createRelay } = node;
const { originAllowed } = access;
const { readJson } = requestBody;

export type { RelaySettings } from '../core/types.js';
export { createRelay, originAllowed, readJson };
