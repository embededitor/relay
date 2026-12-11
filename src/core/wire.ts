// What the editor and the relay say to each other over the editor's socket, as JSON. The editor's copy of these types is
// editor/src/agent/wire.ts: the two never import each other (the relay is a package of its own). The editor's own
// messages, its commands and a call's result, are read field by field as they come (link-session's readMessage): a frame
// from a peer is never trusted as typed

// what a command's call gave back, as MCP's tools/call result has it
type CallResult = { content: ToolContent[]; isError: boolean };
// why a session ended: the person's Disconnect, the link's lifetime, or the tab gone past the grace
type EndReason = 'DISCONNECTED' | 'EXPIRED' | 'TAB_CLOSED';
// the relay's messages: an agent connected (the first list_commands or run_command with the link, of any agent), a command
// to run (a run_command), the session's end
type SessionMessage =
	| { type: 'AGENT_CONNECTED' }
	| { id: string; input: unknown; name: string; type: 'CALL' }
	| { reason: EndReason; type: 'ENDED' };
// one piece of a call's result, as MCP writes a tool's
type ToolContent =
	| { data: string; mimeType: string; type: 'image' }
	| { text: string; type: 'text' };

export type { CallResult, EndReason, SessionMessage, ToolContent };
