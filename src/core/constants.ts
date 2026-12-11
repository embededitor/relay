// The relay's numbers and words, the protocol's (editor-docs/mcp/protocol.mdx), the same on every platform

// what list_commands answers before the editor's commands: how to work on the person's photo with them, and how to run them
const AGENT_GUIDE = [
	"You are connected to the person's Embed Editor, open in their browser tab. They watch every change you make as you make it.",
	'How to work:',
	"1. Call read_size for the image's size, then read_screenshot to see the photo. Every coordinate a command takes is in image px, as read_size gives them; each screenshot comes with a note saying how its px map to image px.",
	'2. After you place something, look again (read_screenshot, with `area` to zoom on the spot) and correct it with the update command of what you placed.',
	"3. Every edit is one undo step: history_undo takes back the last one, yours or the person's.",
	'4. Save (output_save) only when the person asks for it.',
	'Each command in the list at the end runs with run_command: its name, and its input as its inputSchema says.'
].join('\n');
// how long the relay waits for the editor to answer a tool call: under the MCP client's own 60 s (Claude Code's), so the
// agent hears why, and over every AI command measured on the ai branch (at most 44 s, a fill with a reference image)
const CALL_TIMEOUT = 55_000;
// how long an ended session keeps its record, so a call after the end says why it ended
const ENDED_KEPT = 60 * 60_000;
// how long a link lives from the moment it is made, whatever happens
const LINK_LIFETIME = 2 * 60 * 60_000;
// the most the editor's commands and its text for the agent take, in bytes as a Durable Object stores them (two a UTF-16
// unit at most), under the 2 MB a value holds: the Full's 46 commands and its text are about 82,000 characters
// (editor-docs/mcp/protocol.mdx, list_commands, measured on 2026-11-26 at ai-mcp's 08ecdaaa: the list's 70,969 and the
// text's 10,684), so about 170 KB counted so
const MAX_COMMANDS = 1024 * 1024;
// what a call answers when its link isn't an editor's link at all
const NOT_A_LINK_TEXT =
	"That isn't an Embed Editor link. Ask the person to copy the link the editor shows, and pass it whole.";
// the editor's heartbeat on its socket, answered by the platform without reaching the session (on Cloudflare,
// setWebSocketAutoResponse, without waking it)
const PING = 'ping';
const PONG = 'pong';
// how long a session waits for the editor's tab to come back once its socket closed (a phone's tab in the background, a
// network change) before it ends
const RECONNECT_GRACE = 2 * 60_000;
// what an MCP client is told the server is for, before any call; `{link}` is a link of the relay's own, its address as each
// request reaches it (mcp's relayText)
const SERVER_INSTRUCTIONS = [
	"This server drives a person's Embed Editor (an image editor open in their browser tab) through the editor's own commands.",
	'The person gives you a link from the editor, like {link} — call list_commands with it first, then run_command for each command, the link in every call.',
	'The commands annotate the photo (arrows, texts, boxes), blur or pixelate areas, adjust, filter, crop, frame, undo and save.'
].join('\n');
// the editor's socket's subprotocol, the session's token after it: a token in a URL would be in every request log
const SOCKET_PROTOCOL = 'ee-agent';
// a socket whose last ping is older than this is a tab gone silent (a phone's tab asleep, a network gone without a close):
// the editor pings every 10 s
const SOCKET_STALE = 25_000;
// the link's token, in bytes before base64url: 256 bits nobody guesses
const TOKEN_BYTES = 32;

export {
	AGENT_GUIDE,
	CALL_TIMEOUT,
	ENDED_KEPT,
	LINK_LIFETIME,
	MAX_COMMANDS,
	NOT_A_LINK_TEXT,
	PING,
	PONG,
	RECONNECT_GRACE,
	SERVER_INSTRUCTIONS,
	SOCKET_PROTOCOL,
	SOCKET_STALE,
	TOKEN_BYTES
};
