// @embededitor/relay on Cloudflare Workers: Embed Editor's agent link relay, each link a Durable Object (README.md,
// https://docs.embededitor.com/agent-link/relay). On Node, @embededitor/relay
import access from '../core/access.js';
import cloudflare, { EditorSession } from './relay.js';
import requestBody from '../core/request-body.js';

const { createRelay } = cloudflare;
const { originAllowed } = access;
const { readJson } = requestBody;

export type { RelaySettings } from '../core/types.js';
export { createRelay, EditorSession, originAllowed, readJson };
