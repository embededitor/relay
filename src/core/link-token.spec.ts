import _ from 'lodash';
import { describe, expect, it } from 'vitest';

import linkToken from './link-token.js';

describe('src/core/link-token', () => {
	describe('create', () => {
		it('should make a base64url token of 32 random bytes, a new one each time', () => {
			const tokens = _.times(20, linkToken.create);

			expect(
				_.every(tokens, token => {
					return /^[A-Za-z0-9_-]{43}$/.test(token);
				})
			).toEqual(true);
			expect(_.size(_.uniq(tokens))).toEqual(20);
		});
	});

	describe('hash', () => {
		it("should name a session by the token's SHA-256 in hex, the same for the same token", async () => {
			const token = 'k'.repeat(43);
			const first = await linkToken.hash(token);
			const second = await linkToken.hash(token);
			const other = await linkToken.hash('j'.repeat(43));

			expect(first).toEqual(second);
			expect(first).toMatch(/^[0-9a-f]{64}$/);
			expect(first).not.toEqual(other);
		});
	});

	describe('read', () => {
		// what follows the last #, trimmed: a space after the # or around the link is the paste's
		it("should read the token after a link's last #, trimmed, or the token pasted alone, and nothing else", () => {
			const token = linkToken.create();
			const links = [
				`http://localhost:8787/link#${token}`,
				`  ${token}\n`,
				`http://localhost:8787/link# ${token} `,
				`http://localhost:8787/link#old#${token}`,
				'http://localhost:8787/link#nope',
				'http://localhost:8787/link',
				'',
				42
			];

			expect(_.map(links, linkToken.read)).toEqual([
				token,
				token,
				token,
				token,
				null,
				null,
				null,
				null
			]);
		});
	});

	describe('valid', () => {
		// 40 to 128 characters: ours are 43, and a text far longer is no relay's token
		it('should take a token as it stands, with nothing before or around it, 40 to 128 characters long', () => {
			const token = linkToken.create();
			const texts = [
				token,
				`x#${token}`,
				` ${token}`,
				'k'.repeat(39),
				'k'.repeat(40),
				'k'.repeat(128),
				'k'.repeat(129)
			];

			expect(_.map(texts, linkToken.valid)).toEqual([
				true,
				false,
				false,
				false,
				true,
				true,
				false
			]);
		});
	});
});
