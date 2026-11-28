import type { CallResult } from './wire.js';

// An agent's call answered where it can't run, the same for the link's session (link-session) and the MCP server (mcp)

// a call's answer where it can't run: a plain sentence the agent can tell the person
const failed = (text: string): CallResult => {
	return { content: [{ text, type: 'text' }], isError: true };
};

export default { failed };
