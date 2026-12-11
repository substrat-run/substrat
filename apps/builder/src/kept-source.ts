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
 * snapshot is no snapshot. A snapshot that streams in (streamed-source.ts) is kept as it arrives and
 * never held: every `KEPT_SOURCE_SYNC_CHUNKS` chunks the write waits until they are on disk, so
 * neither the agent's memory nor one storage transaction grows with the tree. A 32.6 MB tree kept
 * whole in one transaction reset the agent before it answered, twice. A mark is written before the
 * first chunk and removed with the index, which is how the chunks of a tree a reset cut short are
 * found and dropped (`dropUnfinished`). Staging writes the chunks to the sandbox in parts and joins them there,
 * so the agent never holds more than one part of a tree that can be tens of MB.
 */
import type { SandboxLike } from '@substrat-run/builder-workspace/edge';
import { SOURCE_BYTES_MAX, sourceSnapshot, type SourceSnapshot } from '@substrat-run/contracts';
import { SourceBuildError } from './problem.js';
import { checkedExec, shellQuote } from './repositories.js';

export const KEPT_SOURCE_PREFIX = 'accepted-source:';
/** Marks a snapshot being kept, under its build's id, until its index is written or it is dropped. */
export const UNFINISHED_SOURCE_PREFIX = 'unfinished-source:';
/** Chunks written before the keep waits for them to be on disk: 4 Mi characters. */
export const KEPT_SOURCE_SYNC_CHUNKS = 8;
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
/**
 * Characters per file written to the sandbox. A sandbox write is one Workers RPC, and workerd refuses
 * an RPC argument over 32 MiB serialised: 8 Mi characters stay under it even as a two-byte string.
 */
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
	list<T>(options: { prefix: string }): Promise<Map<string, T>>;
	/** Resolves once every write so far is on disk. */
	sync(): Promise<void>;
}

const indexKey = (buildId: string): string => `${KEPT_SOURCE_PREFIX}${buildId}`;
const unfinishedKey = (buildId: string): string => `${UNFINISHED_SOURCE_PREFIX}${buildId}`;
const chunkKey = (buildId: string, chunk: number): string => `${KEPT_SOURCE_PREFIX}${buildId}:${chunk}`;

/**
 * Keeps `source` for `buildId`, replacing any earlier copy: a parsed snapshot, or its JSON in the
 * pieces it streams in as. Throws `SourceNotKept` past the bound, and whatever `source` throws. What
 * was written by then is the caller's to drop, as after any failed keep.
 */
export async function keepSource(storage: KeptSourceStorage, buildId: string, source: SourceSnapshot | AsyncIterable<string>, chunkChars = KEPT_SOURCE_CHUNK_CHARS): Promise<KeptSourceIndex> {
	await dropSource(storage, buildId);
	await storage.put(unfinishedKey(buildId), true);
	await storage.sync();
	let chunks = 0;
	let chars = 0;
	let pending = '';
	const write = async (text: string): Promise<void> => {
		await storage.put(chunkKey(buildId, chunks), text);
		if (++chunks % KEPT_SOURCE_SYNC_CHUNKS === 0) await storage.sync();
	};
	for await (const piece of Symbol.asyncIterator in source ? source : [JSON.stringify(source)]) {
		chars += piece.length;
		if (chars > KEPT_SOURCE_CHARS_MAX) throw new SourceNotKept(`the submitted source is over ${KEPT_SOURCE_CHARS_MAX} characters as JSON, the most an accepted build keeps`);
		pending += piece;
		let start = 0;
		while (pending.length - start > chunkChars) {
			let end = start + chunkChars;
			// A chunk ending on a high surrogate would split the pair across two files in the sandbox.
			if (/[\uD800-\uDBFF]/.test(pending[end - 1]!)) end--;
			await write(pending.slice(start, end));
			start = end;
		}
		pending = pending.slice(start);
	}
	if (pending) await write(pending);
	await storage.sync();
	const index: KeptSourceIndex = { chars, chunks };
	await storage.put(indexKey(buildId), index);
	await storage.delete([unfinishedKey(buildId)]);
	return index;
}

/**
 * Drops every snapshot whose keep never finished and is not running now (`keeping`, the builds this
 * isolate is keeping one for): a reset cut it short, and no build was stored that would drop it.
 */
export async function dropUnfinished(storage: KeptSourceStorage, keeping: ReadonlySet<string>): Promise<void> {
	const marked = [...(await storage.list({ prefix: UNFINISHED_SOURCE_PREFIX })).keys()].map((key) => key.slice(UNFINISHED_SOURCE_PREFIX.length));
	// Judged once, as the list is read: a keep that finishes during the drops below is a stored build's.
	for (const buildId of marked.filter((id) => !keeping.has(id))) await dropSource(storage, buildId);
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

/**
 * The directory the snapshot staged at `path` builds from, read in the sandbox so the agent never
 * holds the tree. The rest of the snapshot is judged by stage-source.ts, with the whole contract.
 */
export async function stagedDirectory(sb: SandboxLike, path: string): Promise<string> {
	// Only what the file says is the source's fault: a command that could not run throws as itself.
	const script = `const t=require('fs').readFileSync(process.argv[1],'utf8');let d=null;try{d=JSON.parse(t).directory??'.'}catch{}process.stdout.write(JSON.stringify(d))`;
	const directory = JSON.parse(await checkedExec(sb, `node -e ${shellQuote(script)} ${shellQuote(path)}`)) as unknown;
	if (directory === null) throw new SourceBuildError('the submitted source is not a snapshot the platform can read');
	const parsed = sourceSnapshot.shape.directory.safeParse(directory);
	if (!parsed.success) throw new SourceBuildError('the submitted source names a directory to build that is not one inside it');
	return parsed.data;
}

/** Deletes the kept snapshot, and any chunks a part-written one left, without reading them. */
export async function dropSource(storage: KeptSourceStorage, buildId: string): Promise<void> {
	const keys = [indexKey(buildId), unfinishedKey(buildId), ...Array.from({ length: KEPT_SOURCE_CHUNKS_MAX }, (_, i) => chunkKey(buildId, i))];
	for (let i = 0; i < keys.length; i += KEYS_PER_CALL) await storage.delete(keys.slice(i, i + KEYS_PER_CALL));
}
