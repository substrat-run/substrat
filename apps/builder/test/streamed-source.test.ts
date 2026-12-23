/** A snapshot the control plane streams to be accepted: whole, or refused, and never parsed here. */
import { SOURCE_STREAM_END } from '@substrat-run/contracts';
import { describe, expect, it } from 'vitest';
import { readStreamedSource } from '../src/streamed-source.js';

const scalars = { version: '1.0.0', allowFork: false, allowUnservedUi: false, allowUnsweptSchedules: false, requireDataLossCheck: false };
const head = `${JSON.stringify({ slug: 'acme/demo', scalars })}\n`;
const snapshot = JSON.stringify({ files: [{ path: 'src/𝔣.ts', base64: 'e30=' }], directory: '.' }, null, 2);
const end = String.fromCharCode(SOURCE_STREAM_END);

/** `text` as a body in chunks of `size` bytes, so a chunk can end anywhere, inside a character too. */
function body(text: string, size = 7): ReadableStream<Uint8Array> {
	const bytes = new TextEncoder().encode(text);
	let at = 0;
	return new ReadableStream({
		pull(controller) {
			if (at >= bytes.length) return controller.close();
			controller.enqueue(bytes.slice(at, (at += size)));
		},
	});
}

async function read(stream: ReadableStream<Uint8Array>) {
	const source = await readStreamedSource(stream);
	let text = '';
	for await (const piece of source.snapshot) text += piece;
	return { ...source, snapshot: text };
}

describe('a streamed snapshot', () => {
	it.each([1, 7, 100_000])('is read byte for byte in chunks of %i', async (size) => {
		expect(await read(body(head + snapshot + end, size))).toEqual({ slug: 'acme/demo', scalars, snapshot });
	});

	it('names the login a build for one scope was pushed by (#4443)', async () => {
		const login = { issuer: 'https://login.acme.test', sub: 'owner-1', verifiedEmail: null };
		expect(await read(body(`${JSON.stringify({ slug: 'acme/demo', scalars, login })}\n${snapshot}${end}`))).toEqual({ slug: 'acme/demo', scalars, login, snapshot });
	});

	it.each([
		['names a login that is not one', `${JSON.stringify({ slug: 'acme/demo', scalars, login: { sub: 'owner-1' } })}\n${snapshot}${end}`, /does not name its build/],
		['was cut short', head + snapshot.slice(0, -5), /ended before it was whole/],
		['was cut short after a whole object', head + snapshot, /ended before it was whole/],
		['goes on after its end', `${head}${snapshot}${end}{}`, /something after its end/],
		['never names its build', snapshot.replaceAll('\n', ''), /before it named its build/],
		['names no build', `{}\n${snapshot}${end}`, /does not name its build/],
		['pins a revision too', `${JSON.stringify({ slug: 'acme/demo', scalars: { ...scalars, revision: 'a'.repeat(40) } })}\n${snapshot}${end}`, /does not name its build/],
	])('is refused when it %s', async (_what, text, sentence) => {
		await expect(read(body(text))).rejects.toThrow(sentence);
	});
});
