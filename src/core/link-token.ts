import _ from 'lodash';

import { TOKEN_BYTES } from './constants.js';

// The link's token: made here, kept nowhere but in the editor and the link. The relay names a session by its hash alone.
// digest is the relay's one SHA-256: access compares the secret with it too

// a token as it stands: base64url, long enough to be one of the relay's (43 characters; or another relay's, as long and
// random), and no longer than one could be
const TOKEN = /^[A-Za-z0-9_-]{40,128}$/;

const encoder = new TextEncoder();

// a fresh token: TOKEN_BYTES random bytes as base64url
const create = (): string => {
	const bytes = crypto.getRandomValues(new Uint8Array(TOKEN_BYTES));
	const binary = String.fromCharCode(...bytes);
	const base64 = btoa(binary);

	return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

// a text's SHA-256, as bytes
const digest = async (text: string): Promise<Uint8Array> => {
	const bytes = encoder.encode(text);
	const buffer = await crypto.subtle.digest('SHA-256', bytes);

	return new Uint8Array(buffer);
};

// the token's SHA-256 as 64 lowercase hex characters: the name of its session
const hash = async (token: string): Promise<string> => {
	const bytes = await digest(token);

	return _.map(bytes, byte => {
		return byte.toString(16).padStart(2, '0');
	}).join('');
};

// the token in a link: what follows its last # (or the whole text, for a token pasted alone), trimmed; null for anything
// else, a link that is no string included
const read = (link: unknown): string | null => {
	if (!_.isString(link)) {
		return null;
	}

	const start = link.lastIndexOf('#') + 1;
	const token = link.slice(start).trim();

	return valid(token) ? token : null;
};

// whether a text is a token as it stands, with nothing around it (the editor's socket's subprotocol)
const valid = (text: string): boolean => {
	return TOKEN.test(text);
};

export default { create, digest, hash, read, valid };
