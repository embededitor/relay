import _ from 'lodash';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
	CallToolRequestSchema,
	ListToolsRequestSchema
} from '@modelcontextprotocol/sdk/types.js';

import { NOT_A_LINK_TEXT, SERVER_INSTRUCTIONS } from './constants.js';
import callResult from './call-result.js';
import linkToken from './link-token.js';
import type { CallResult } from './wire.js';
import type { Sessions } from './types.js';

// The relay's MCP server (/mcp), stateless: two tools, list_commands giving the editor's commands as text and run_command
// running one, and the link in every call, so the server keeps nothing between calls (no MCP session). Each call reaches
// the link's session by the hash of its token. The server is made for each request (the MCP SDK's web-standard transport,
// its answer as JSON), so its instructions and the link each tool takes name the relay's address as the request reached it

// the link, as every call of the two takes it; `{link}` is a link of the relay's own (relayText)
const LINK_DESCRIPTION =
	'The link the person copied from the editor, as they pasted it (like {link}).';
const LIST_COMMANDS = 'list_commands';
// the longest command name run_command takes: the name goes into the editor's CALL and the relay's log, and the editor's
// are a few words in snake case
const NAME_MAX = 128;
// what an MCP client hears for anything but a POST: a GET would open a stream nothing writes to, and there is no session
// to DELETE
const ONLY_POST = {
	error: {
		code: -32000,
		message: 'Method not allowed: this server takes a POST for each call.'
	},
	id: null,
	jsonrpc: '2.0'
};
const RUN_COMMAND = 'run_command';

// a call of the two tools, checked in the protocol's order: the link first, whatever the tool, then the tool, then
// run_command's name; the link's session, found by its hash, answers the rest
const call = async ({
	input,
	name,
	sessions
}: {
	input: unknown;
	name: string;
	sessions: Sessions;
}): Promise<CallResult> => {
	const link = _.get(input, 'link');
	const token = linkToken.read(link);

	if (!token) {
		return callResult.failed(NOT_A_LINK_TEXT);
	}

	const hash = await linkToken.hash(token);

	if (name === LIST_COMMANDS) {
		return sessions.list(hash);
	}

	if (name === RUN_COMMAND) {
		const command = _.get(input, 'name');

		if (!_.isString(command) || _.size(command) > NAME_MAX) {
			return callResult.failed(
				"run_command takes the command's name, as list_commands gives it."
			);
		}

		return sessions.run({
			hash,
			input: _.get(input, 'input') ?? {},
			name: command
		});
	}

	return callResult.failed(
		`No tool ${name}: this server has list_commands and run_command.`
	);
};

// one MCP request, answered by a server made for it alone (stateless: no session id, the answer as JSON), its words naming
// the relay at `origin`. Only a POST carries a call
const handle = async ({
	origin,
	req,
	sessions
}: {
	origin: string;
	req: Request;
	sessions: Sessions;
}): Promise<Response> => {
	if (req.method !== 'POST') {
		return Response.json(ONLY_POST, {
			headers: { allow: 'POST' },
			status: 405
		});
	}

	const instructions = relayText({ origin, text: SERVER_INSTRUCTIONS });
	const server = new Server(
		{ name: 'embed-editor', version: '0.0.0' },
		{ capabilities: { tools: {} }, instructions }
	);
	const transport = new WebStandardStreamableHTTPServerTransport({
		enableJsonResponse: true
	});

	server.setRequestHandler(ListToolsRequestSchema, async () => {
		return { tools: tools(origin) };
	});
	server.setRequestHandler(CallToolRequestSchema, async request => {
		const { arguments: input, name } = request.params;

		return call({ input, name, sessions });
	});
	await server.connect(transport);

	return transport.handleRequest(req);
};

// `text` as the relay at `origin` says it: the link it names ({link}) one of this relay's, as the person pastes it
const relayText = ({
	origin,
	text
}: {
	origin: string;
	text: string;
}): string => {
	return text.replaceAll('{link}', `${origin}/link#…`);
};

// the two tools, the link each takes one of the relay's at `origin`
const tools = (origin: string) => {
	const link = {
		description: relayText({ origin, text: LINK_DESCRIPTION }),
		type: 'string'
	};

	return [
		{
			description:
				"Lists the commands of the person's Embed Editor, open in their browser tab, by the link they copied from it: each command's name, what it does, and its input as JSON Schema. Call it first, then run_command for each command.",
			inputSchema: {
				properties: { link },
				required: ['link'],
				type: 'object' as const
			},
			name: LIST_COMMANDS
		},
		{
			description:
				"Runs one of the editor's commands, as list_commands gives them: its name, and its input as the command's inputSchema says.",
			inputSchema: {
				properties: {
					input: {
						description:
							"The command's input, as its inputSchema in list_commands says ({} for a command that takes none).",
						type: 'object'
					},
					link,
					name: {
						description:
							"The command's name, as list_commands gives it (like read_screenshot).",
						type: 'string'
					}
				},
				required: ['link', 'name', 'input'],
				type: 'object' as const
			},
			name: RUN_COMMAND
		}
	];
};

export default { handle };
