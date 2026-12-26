/** What the studio shows for a failed call: the problem's `detail`, `internal error` for a 500 that names none, else the status. */
import { describe, expect, it } from 'vitest';
import { refusalSentence } from '../src/api.js';

const at = (status: number) => new Response(null, { status });

describe('refusalSentence', () => {
	it.each([
		[403, { detail: 'only an owner may do this' }, 'only an owner may do this'],
		[500, { code: 'internal' }, 'internal error'],
		[500, null, 'internal error'],
		[409, { error: 'only the deprecated twin' }, 'HTTP 409'],
		[502, {}, 'HTTP 502'],
	])('a %i with %j reads %j', (status, body, said) => {
		expect(refusalSentence(at(status), body)).toBe(said);
	});
});
