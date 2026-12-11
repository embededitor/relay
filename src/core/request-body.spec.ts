import _ from 'lodash';
import { describe, expect, it } from 'vitest';

import requestBody from './request-body.js';

// a POST whose body is `chunks` pieces of 1 KiB, each pulled only when read (chunked: no content-length, unless
// `headers` gives one), counting what was pulled and whether the reader let go of the rest
const chunkedBody = ({
	chunks,
	headers
}: {
	chunks: number;
	headers: Record<string, string>;
}) => {
	const encoder = new TextEncoder();
	let canceled = false;
	let pulled = 0;

	const stream = new ReadableStream<Uint8Array>(
		{
			cancel: () => {
				canceled = true;
			},
			pull: controller => {
				if (pulled >= chunks * 1024) {
					controller.close();

					return;
				}

				pulled += 1024;
				controller.enqueue(encoder.encode('x'.repeat(1024)));
			}
		},
		// nothing pulled before a read asks
		{ highWaterMark: 0 }
	);
	const init: RequestInit & { duplex: 'half' } = {
		body: stream,
		duplex: 'half',
		headers,
		method: 'POST'
	};

	return {
		canceled: () => {
			return canceled;
		},
		pulled: () => {
			return pulled;
		},
		req: new Request('http://localhost:8787/sessions', init)
	};
};

describe('src/core/request-body', () => {
	describe('readJson', () => {
		it('should read a body within the bound as JSON, and give null for none and for one that is no JSON', async () => {
			const bodies = [
				JSON.stringify({ publicKey: 'ee_pk_key' }),
				null,
				'not json'
			];
			const res = await Promise.all(
				_.map(bodies, body => {
					const req = new Request('http://localhost:8787/sessions', {
						body,
						method: 'POST'
					});

					return requestBody.readJson({ max: 4096, req });
				})
			);

			expect(res).toEqual([{ publicKey: 'ee_pk_key' }, null, null]);
		});

		it('should give null for a content-length past the bound, reading no byte', async () => {
			const { pulled, req } = chunkedBody({
				chunks: 8,
				headers: { 'content-length': '4097' }
			});
			const res = await requestBody.readJson({ max: 4096, req });

			expect([res, pulled()]).toEqual([null, 0]);
		});

		// a chunked body has no content-length: the read stops at the bound, whatever follows
		it('should give null for a chunked body past the bound, its read stopped there and the rest let go', async () => {
			const { canceled, pulled, req } = chunkedBody({
				chunks: 1024,
				headers: {}
			});
			const res = await requestBody.readJson({ max: 4096, req });

			expect([res, pulled() <= 4096 + 1024, canceled()]).toEqual([
				null,
				true,
				true
			]);
		});

		it('should read a chunked body of exactly the bound, and give null for one whose stream fails midway', async () => {
			const encoder = new TextEncoder();
			const whole = `{"pad":"${'x'.repeat(4096 - 10)}"}`;
			const exact = new ReadableStream<Uint8Array>({
				start: controller => {
					controller.enqueue(encoder.encode(whole.slice(0, 2048)));
					controller.enqueue(encoder.encode(whole.slice(2048)));
					controller.close();
				}
			});
			const failing = new ReadableStream<Uint8Array>({
				start: controller => {
					controller.enqueue(encoder.encode('{"publicKey":'));
					controller.error(new Error('the upload was cut'));
				}
			});
			const res = await Promise.all(
				_.map([exact, failing], body => {
					const init: RequestInit & { duplex: 'half' } = {
						body,
						duplex: 'half',
						method: 'POST'
					};
					const req = new Request(
						'http://localhost:8787/sessions',
						init
					);

					return requestBody.readJson({ max: 4096, req });
				})
			);

			expect([_.size(whole), res]).toEqual([
				4096,
				[{ pad: 'x'.repeat(4086) }, null]
			]);
		});

		// a check in front of POST /sessions reads a copy, so the relay gets the request whole: the copy's cancel settles only
		// once the request lets go too, which it never does. The copy pulls one piece ahead of the read
		it("should give null for a clone's chunked body past the bound, the request itself still read whole", async () => {
			const { pulled, req } = chunkedBody({ chunks: 16, headers: {} });
			const copy = req.clone();
			const res = await requestBody.readJson({ max: 4096, req: copy });
			const read = pulled();
			const text = await req.text();

			expect([res, read <= 4096 + 2 * 1024, _.size(text)]).toEqual([
				null,
				true,
				16 * 1024
			]);
		});
	});
});
