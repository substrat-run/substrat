import { SOURCE_REQUEST_BYTES_MAX, SOURCE_STREAM_END, sourceBuildScalars, studioBuilderLogin, type SourceBuildScalars, type StudioBuilderLogin } from '@substrat-run/contracts';
import { SourceBuildError } from './problem.js';

/**
 * A snapshot the control plane streams to be accepted (`SourceBuildService.acceptStream`): a line
 * naming the build, the snapshot's JSON as its client sent it, and the byte that says it came whole.
 * Read here chunk by chunk and never parsed, so a tree of tens of MB costs the agent one chunk at a
 * time. The build parses it with the contract, in its container (stage-source.ts).
 */

/** The most bytes before the first line ends: the control plane holds the scalars to 64 KiB. */
export const SOURCE_HEAD_BYTES_MAX = 128 * 1024;
const NEWLINE = 0x0a;

/** A streamed body that is not one, or did not come whole: refused, and nothing is accepted. */
export class StreamedSourceRefused extends SourceBuildError {}

export interface StreamedSource {
	slug: string;
	scalars: SourceBuildScalars;
	/** Whose push it is, for a build of one scope (#4443). */
	login?: StudioBuilderLogin;
	/** The snapshot's JSON in pieces. It throws `StreamedSourceRefused` at its end when the body was cut short. */
	snapshot: AsyncIterable<string>;
}

export async function readStreamedSource(body: ReadableStream<Uint8Array> | null): Promise<StreamedSource> {
	if (!body) throw new StreamedSourceRefused('the submitted source has no body');
	const reader = body.getReader();
	let head = new Uint8Array(0);
	let at = -1;
	while (at < 0) {
		const { done, value } = await reader.read();
		if (done) throw new StreamedSourceRefused('the submitted source ended before it named its build');
		const from = head.length;
		const joined = new Uint8Array(from + value.length);
		joined.set(head);
		joined.set(value, from);
		head = joined;
		at = head.indexOf(NEWLINE, from);
		if (at > SOURCE_HEAD_BYTES_MAX || (at < 0 && head.length > SOURCE_HEAD_BYTES_MAX)) {
			await reader.cancel().catch(() => undefined);
			throw new StreamedSourceRefused('the submitted source does not name its build in its first line');
		}
	}
	const named = (() => {
		try {
			return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(head.subarray(0, at))) as { slug?: unknown; scalars?: unknown; login?: unknown } | null;
		} catch {
			return null; // refused below
		}
	})();
	const scalars = sourceBuildScalars.safeParse(named?.scalars);
	const login = studioBuilderLogin.optional().safeParse(named?.login);
	if (typeof named?.slug !== 'string' || !named.slug || !scalars.success || !login.success || scalars.data.revision !== undefined) {
		await reader.cancel().catch(() => undefined);
		throw new StreamedSourceRefused('the submitted source does not name its build in its first line');
	}
	return { slug: named.slug, scalars: scalars.data, ...(login.data ? { login: login.data } : {}), snapshot: snapshotText(reader, head.subarray(at + 1)) };
}

async function* snapshotText(reader: ReadableStreamDefaultReader<Uint8Array>, first: Uint8Array): AsyncGenerator<string> {
	const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
	const text = (chunk?: Uint8Array): string => {
		try {
			return chunk ? decoder.decode(chunk, { stream: true }) : decoder.decode();
		} catch {
			throw new StreamedSourceRefused('the submitted source is not UTF-8');
		}
	};
	let bytes = 0;
	let whole = false;
	try {
		for (let chunk: Uint8Array | undefined = first; ;) {
			if (chunk.length > 0) {
				if (whole) throw new StreamedSourceRefused('the submitted source has something after its end');
				const end = chunk.indexOf(SOURCE_STREAM_END);
				if (end >= 0) {
					if (end !== chunk.length - 1) throw new StreamedSourceRefused('the submitted source has something after its end');
					whole = true;
					chunk = chunk.subarray(0, end);
				}
				bytes += chunk.length;
				if (bytes > SOURCE_REQUEST_BYTES_MAX) throw new StreamedSourceRefused(`the submitted source is over ${SOURCE_REQUEST_BYTES_MAX} bytes`);
				const piece = text(chunk);
				if (piece) yield piece;
			}
			const { done, value } = await reader.read();
			if (done) break;
			chunk = value;
		}
		const rest = text();
		if (rest) yield rest;
		if (!whole) throw new StreamedSourceRefused('the submitted source ended before it was whole');
	} finally {
		// Left early, by a refusal or by whoever reads it: the sender is told, and stops.
		await reader.cancel().catch(() => undefined);
	}
}
