/**
 * A submitted source snapshot, kept in the agent's storage from the moment its build is accepted
 * until the build no longer needs it (#2951).
 *
 * A waited-for build holds the snapshot in the request it answers, and writes it to the build's
 * sandbox before it queues. An accepted build has answered its caller before it starts, and a
 * reset can lose its start and its sandbox, so the snapshot has to outlive both: it is kept here
 * before the build is acknowledged, every start stages it again from here, and it is dropped only
 * once the build has built (its release is kept from then on, kept-release.ts), has failed, or was
 * given up (accepted-builds.ts).
 *
 * What is kept is the snapshot's JSON, the exact file stage-source.ts reads, as string chunks
 * small enough for one storage value. The index is written after the last chunk, so a part-written
 * snapshot is no snapshot. Staging writes the chunks to the sandbox in parts and joins them there,
 * so the agent never holds more than one part of a tree that can be tens of MB.
 */
import type { SandboxLike } from '@substrat-run/builder-workspace/edge';
import { SOURCE_BYTES_MAX, type SourceSnapshot } from '@substrat-run/contracts';
import { SourceBuildError } from './problem.js';
import { checkedExec, shellQuote } from './repositories.js';

export const KEPT_SOURCE_PREFIX = 'accepted-source:';
/**
 * Characters per stored chunk. A string with any character outside Latin-1 is stored at two bytes
 * a character, so this stays under a SQLite-backed object's limit on one value either way.
 */
export const KEPT_SOURCE_CHUNK_CHARS = 512 * 1024;
/**
 * The longest snapshot JSON kept. The contract caps the files' base64 at `SOURCE_BYTES_MAX`, and
 * the paths and framing around them are a fraction of that, so a snapshot the contract admits
 * fits; the bound is what lets a drop name every key without listing storage.
 */
export const KEPT_SOURCE_CHARS_MAX = 2 * SOURCE_BYTES_MAX;
export const KEPT_SOURCE_CHUNKS_MAX = Math.ceil(KEPT_SOURCE_CHARS_MAX / KEPT_SOURCE_CHUNK_CHARS) + 1;
/** Characters per file written to the sandbox, as `writeSandboxFile` writes a waited-for build's. */
export const STAGE_PART_CHARS = 8 * 1024 * 1024;
/** Keys one storage call takes. */
const KEYS_PER_CALL = 128;

/** A snapshot too large to keep: refused before the build is accepted, with this reviewed sentence. */
export class SourceNotKept extends SourceBuildError {}

export interface KeptSourceIndex {
	chars: number;
	chunks: number;
}

/** The slice of Durable Object storage this needs. */
export interface KeptSourceStorage {
	get<T>(key: string): Promise<T | undefined>;
	put(key: string, value: unknown): Promise<void>;
	delete(keys: string[]): Promise<number>;
}

const indexKey = (buildId: string): string => `${KEPT_SOURCE_PREFIX}${buildId}`;
const chunkKey = (buildId: string, chunk: number): string => `${KEPT_SOURCE_PREFIX}${buildId}:${chunk}`;

/** Keeps `snapshot` for `buildId`, replacing any earlier copy. Throws `SourceNotKept` past the bound. */
export async function keepSource(storage: KeptSourceStorage, buildId: string, snapshot: SourceSnapshot, chunkChars = KEPT_SOURCE_CHUNK_CHARS): Promise<KeptSourceIndex> {
	const json = JSON.stringify(snapshot);
	if (json.length > KEPT_SOURCE_CHARS_MAX) throw new SourceNotKept(`the submitted source is ${json.length} characters as JSON, more than the ${KEPT_SOURCE_CHARS_MAX} an accepted build keeps`);
	await dropSource(storage, buildId);
	let chunks = 0;
	for (let start = 0; start < json.length; chunks++) {
		let end = Math.min(start + chunkChars, json.length);
		// A chunk ending on a high surrogate would split the pair across two files in the sandbox.
		if (end < json.length && /[\uD800-\uDBFF]/.test(json[end - 1]!)) end--;
		await storage.put(chunkKey(buildId, chunks), json.slice(start, end));
		start = end;
	}
	const index: KeptSourceIndex = { chars: json.length, chunks };
	await storage.put(indexKey(buildId), index);
	return index;
}

/** Whether a whole snapshot is kept for `buildId`. */
export async function hasKeptSource(storage: KeptSourceStorage, buildId: string): Promise<boolean> {
	return (await storage.get<KeptSourceIndex>(indexKey(buildId))) !== undefined;
}

/**
 * Writes the kept snapshot to `path` in the sandbox, in parts of at most `partChars` joined there.
 * False when no whole snapshot is kept: nothing is written to `path` then.
 */
export async function stageKeptSource(storage: KeptSourceStorage, buildId: string, sb: SandboxLike, path: string, partChars = STAGE_PART_CHARS): Promise<boolean> {
	const index = await storage.get<KeptSourceIndex>(indexKey(buildId));
	if (!index) return false;
	const parts: string[] = [];
	let pending: string[] = [];
	let pendingChars = 0;
	let staged = 0;
	const flush = async (): Promise<void> => {
		if (pending.length === 0) return;
		const part = `${path}.part${parts.length}`;
		await sb.writeFile(part, pending.join(''));
		parts.push(shellQuote(part));
		pending = [];
		pendingChars = 0;
	};
	for (let i = 0; i < index.chunks; i++) {
		const chunk = await storage.get<string>(chunkKey(buildId, i));
		if (typeof chunk !== 'string') {
			if (parts.length) await checkedExec(sb, `rm -f ${parts.join(' ')}`);
			return false;
		}
		if (pendingChars > 0 && pendingChars + chunk.length > partChars) await flush();
		pending.push(chunk);
		pendingChars += chunk.length;
		staged += chunk.length;
	}
	await flush();
	if (staged !== index.chars) {
		if (parts.length) await checkedExec(sb, `rm -f ${parts.join(' ')}`);
		return false;
	}
	await checkedExec(sb, `cat ${parts.join(' ')} > ${shellQuote(path)} && rm -f ${parts.join(' ')}`);
	return true;
}

/** Deletes the kept snapshot, and any chunks a part-written one left, without reading them. */
export async function dropSource(storage: KeptSourceStorage, buildId: string): Promise<void> {
	const keys = [indexKey(buildId), ...Array.from({ length: KEPT_SOURCE_CHUNKS_MAX }, (_, i) => chunkKey(buildId, i))];
	for (let i = 0; i < keys.length; i += KEYS_PER_CALL) await storage.delete(keys.slice(i, i + KEYS_PER_CALL));
}
