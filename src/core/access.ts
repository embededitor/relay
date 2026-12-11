import _ from 'lodash';

import linkToken from './link-token.js';

// Who may make a link (POST /sessions): the editor on a page allowedOrigins names, which makes its own, or the
// integrator's server with agentSessionSecret as its bearer token, which hands the link to its page. Anything else is
// refused. An Origin is the browser's word: it keeps another site's page from making links from its visitors' browsers,
// while only the secret proves a server. `*` names every page: a relay open to any site's editor, unless a check of its
// own stands in front of POST /sessions (the hosted one at agent.embededitor.com takes `*`, then the license's public key)

// an Authorization header of the Bearer scheme, its token captured
const BEARER = /^Bearer\s+(\S+)$/i;
// the allowedOrigins entry that names every page, whatever its origin
const EVERY_PAGE = '*';
// the subdomain a pattern's `*` stands for: one or more labels, nothing a port, a path or credentials could hide in
const LABELS = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/i;
// an allowedOrigins entry for every subdomain of a domain, `scheme://*.domain[:port]`: its scheme and its domain captured
const SUBDOMAINS = /^([a-z][a-z0-9+.-]*):\/\/\*\.(.+)$/i;

// whether an allowedOrigins entry names a page's origin: `*` every one, else that origin exactly, or, for
// `scheme://*.domain[:port]`, an origin of that scheme on a subdomain of that domain, at that port (never the domain
// itself: a pattern names the pages under it)
const covers = ({
	entry,
	origin
}: {
	entry: string;
	origin: string;
}): boolean => {
	if (entry === EVERY_PAGE) {
		return true;
	}

	const [, scheme = '', domain = ''] = SUBDOMAINS.exec(entry) ?? [];

	if (!scheme) {
		return entry === origin;
	}

	const prefix = `${scheme}://`;
	const suffix = `.${domain}`;

	if (!origin.startsWith(prefix) || !origin.endsWith(suffix)) {
		return false;
	}

	const subdomain = origin.slice(
		_.size(prefix),
		_.size(origin) - _.size(suffix)
	);

	return LABELS.test(subdomain);
};

// the bearer is the secret: both hashed with SHA-256 and the digests compared byte by byte with no early exit, so the
// answer's time says nothing of how much of them matched. No secret never matches
const matches = async ({
	bearer,
	secret
}: {
	bearer: string;
	secret: string | null;
}): Promise<boolean> => {
	if (!secret || !bearer) {
		return false;
	}

	const [given, expected] = await Promise.all([
		linkToken.digest(bearer),
		linkToken.digest(secret)
	]);
	let diff = 0;

	for (let i = 0; i < given.length; i += 1) {
		diff |= given[i] ^ expected[i];
	}

	return diff === 0;
};

// whether one of `entries` names a page's origin, each read as an allowedOrigins entry (covers): an exact origin, a
// subdomain pattern or `*`. A request with no Origin is no page's, named by none, `*` included
const originAllowed = ({
	entries,
	origin
}: {
	entries: string[];
	origin: string | null;
}): boolean => {
	return (
		!!origin &&
		_.some(entries, entry => {
			return covers({ entry, origin });
		})
	);
};

// whether a request may make a link, on the relay's settings, and the CORS headers its answer carries: the page's own
// origin where allowedOrigins names it, nothing that lets any other page read the answer; with no agentSessionSecret no
// backend makes a link
const read = async ({
	agentSessionSecret,
	allowedOrigins,
	authorization,
	origin
}: {
	agentSessionSecret: string | null;
	allowedOrigins: string[];
	authorization: string | null;
	origin: string | null;
}): Promise<{ allowed: boolean; headers: Record<string, string> }> => {
	const pageAllowed = originAllowed({ entries: allowedOrigins, origin });
	const [, bearer = ''] = BEARER.exec(authorization ?? '') ?? [];
	const serverAllowed = await matches({ bearer, secret: agentSessionSecret });
	const headers: Record<string, string> = { vary: 'origin' };

	if (pageAllowed && origin) {
		headers['access-control-allow-headers'] = 'content-type';
		headers['access-control-allow-methods'] = 'POST, OPTIONS';
		headers['access-control-allow-origin'] = origin;
	}

	return { allowed: pageAllowed || serverAllowed, headers };
};

export default { originAllowed, read };
