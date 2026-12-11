import json from './json.js';

// A request's body read up to a bound, so a body far larger than any a route takes is never read whole, chunked or not:
// the end of a link (routes), and a check of your own in front of POST /sessions (the hosted relay's public key)

// the request's body as JSON, read up to `max` bytes; null past them, for none, for one whose stream fails (an upload
// cut midway), and for one that isn't JSON
const readJson = async ({
	max,
	req
}: {
	max: number;
	req: Request;
}): Promise<unknown> => {
	const text = await readText({ max, req });

	return text === null ? null : json.parse(text);
};

// the request's body as text, read up to `max` bytes: null past them, by its content-length before a byte is read or by
// the bytes read, the rest never read; null too for a stream that fails as it is read
const readText = async ({
	max,
	req
}: {
	max: number;
	req: Request;
}): Promise<string | null> => {
	const contentLength = req.headers.get('content-length');
	const length = Number(contentLength ?? 0);

	if (length > max) {
		return null;
	}

	if (!req.body) {
		return '';
	}

	const decoder = new TextDecoder();
	const reader = req.body.getReader();
	let size = 0;
	let text = '';

	// the rest let go unawaited: the cancel of a request.clone()'s body settles only once the request itself lets go too,
	// which the request a relay goes on to serve never does
	const letGo = () => {
		(async () => {
			try {
				await reader.cancel();
			} catch {
				// nothing more is read either way
			}
		})();
	};

	try {
		for (;;) {
			const { done, value } = await reader.read();

			if (done) {
				return `${text}${decoder.decode()}`;
			}

			size += value.byteLength;

			if (size > max) {
				letGo();

				return null;
			}

			text = `${text}${decoder.decode(value, { stream: true })}`;
		}
	} catch {
		letGo();

		return null;
	}
};

export default { readJson };
