import { describe, expect, it } from 'vitest';
import { openAddress } from '../src/open-address.js';

const HOSTED = { hosted: true, origin: 'https://builder.example' };
const LOCAL = { hosted: false, origin: 'http://localhost:5279' };

describe('the preview’s "open a URL yourself" field', () => {
	it.each([
		['https://app.example/x?y=1#z', 'https://app.example/x?y=1#z'],
		['  https://app.example ', 'https://app.example/'],
		['HTTPS://App.Example', 'https://app.example/'],
	])('hosted opens %j', (typed, url) => {
		expect(openAddress(typed, HOSTED)).toEqual({ url });
	});

	it.each([
		['http://localhost:5273', /start with https:\/\/.*your own computer/],
		['localhost:5273', /start with https:\/\//],
		['javascript:alert(1)', /start with https:\/\//],
		[' java\nscript:alert(1)', /start with https:\/\//],
		['data:text/html,hi', /start with https:\/\//],
		['blob:https://app.example/1', /start with https:\/\//],
		['example.com', /whole address/],
		['//app.example', /whole address/],
		['/acme', /whole address/],
		['https://builder.example/acme', /cannot open itself/],
		['https://BUILDER.example:443/', /cannot open itself/],
		['https://builder.example./', /cannot open itself/],
		['https:\\\\builder.example', /cannot open itself/],
		// The studio's name before the @ is a user name, and the host another.
		['https://builder.example@app.example/', /before the @/],
		['blob:https://builder.example/1', /cannot open itself/],
	])('hosted refuses %j in words', (typed, why) => {
		expect(openAddress(typed, HOSTED)).toEqual({ refused: expect.stringMatching(why) });
	});

	it('local also opens http, and still neither itself nor a script', () => {
		expect(openAddress('http://localhost:5273', LOCAL)).toEqual({ url: 'http://localhost:5273/' });
		for (const own of ['http://LOCALHOST:5279/', 'http://127.0.0.1:5279', 'http://[::1]:5279']) {
			expect(openAddress(own, LOCAL)).toEqual({ refused: expect.stringMatching(/cannot open itself/) });
		}
		expect(openAddress('http://127.0.0.1:5273', LOCAL)).toEqual({ url: 'http://127.0.0.1:5273/' });
		expect(openAddress('javascript:alert(1)', LOCAL)).toEqual({ refused: expect.stringMatching(/http:\/\/ or https:\/\//) });
	});
});
