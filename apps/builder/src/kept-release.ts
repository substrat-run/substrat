/**
 * An accepted build's release, kept in the agent's storage between the build and the control
 * plane taking it (#2951). A waited-for build hands its release back in the answer to the request
 * that asked for it; an accepted build has no such request, and a hand-over the control plane did
 * not answer must be tried again without building again (accepted-builds.ts).
 *
 * What is kept is the multipart body the hand-over sends, with its content type (the boundary),
 * so a retry sends the same bytes and nothing is parsed back into a form. A release is up to
 * `RELEASE_BYTES_MAX`, more than one storage value holds, so the body is kept as chunks, and the
 * index is written after the last of them: a reset part-way leaves no index, and the build is then
 * still in its first stage and builds again, overwriting what it left.
 */
import { RELEASE_BYTES_MAX } from './release-files.js';

export const KEPT_RELEASE_PREFIX = 'accepted-release:';
/** Bytes per stored chunk: well under a SQLite-backed object's limit on one key-value pair. */
export const KEPT_CHUNK_BYTES = 1024 * 1024;
/**
 * Chunks a release can need: the parts' bytes plus the multipart framing around them. Every key up
 * to it is deleted when a release goes, so nothing has to list storage to find a part-written one.
 */
export const KEPT_CHUNKS_MAX = Math.ceil(RELEASE_BYTES_MAX / KEPT_CHUNK_BYTES) + 1;

export interface KeptReleaseIndex {
	contentType: string;
	bytes: number;
	chunks: number;
}

/** The slice of Durable Object storage this needs. */
export interface KeptReleaseStorage {
	get<T>(key: string): Promise<T | undefined>;
	put(key: string, value: unknown): Promise<void>;
	delete(keys: string[]): Promise<number>;
}

const indexKey = (buildId: string): string => `${KEPT_RELEASE_PREFIX}${buildId}`;
const chunkKey = (buildId: string, chunk: number): string => `${KEPT_RELEASE_PREFIX}${buildId}:${chunk}`;

/** Keeps `release` (a built release's multipart response) for `buildId`, replacing any earlier copy. */
export async function keepRelease(storage: KeptReleaseStorage, buildId: string, release: Response, chunkBytes = KEPT_CHUNK_BYTES): Promise<KeptReleaseIndex> {
	const contentType = release.headers.get('content-type');
	if (!contentType?.startsWith('multipart/form-data')) throw new Error('a release is kept as the multipart body it is handed over as');
	await dropRelease(storage, buildId);
	const body = new Uint8Array(await release.arrayBuffer());
	const chunks = Math.ceil(body.byteLength / chunkBytes);
	if (chunks > KEPT_CHUNKS_MAX) throw new Error(`a release of ${body.byteLength} bytes exceeds what is kept`);
	for (let i = 0; i < chunks; i++) await storage.put(chunkKey(buildId, i), body.slice(i * chunkBytes, (i + 1) * chunkBytes));
	const index: KeptReleaseIndex = { contentType, bytes: body.byteLength, chunks };
	await storage.put(indexKey(buildId), index);
	return index;
}

/** The kept release as the body and content type of a hand-over, or null when none is kept whole. */
export async function keptRelease(storage: KeptReleaseStorage, buildId: string): Promise<{ contentType: string; body: Uint8Array } | null> {
	const index = await storage.get<KeptReleaseIndex>(indexKey(buildId));
	if (!index) return null;
	const body = new Uint8Array(index.bytes);
	let offset = 0;
	for (let i = 0; i < index.chunks; i++) {
		const chunk = await storage.get<Uint8Array>(chunkKey(buildId, i));
		if (!chunk) return null;
		body.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return offset === index.bytes ? { contentType: index.contentType, body } : null;
}

/** Deletes the kept release, and any chunks a part-written one left. */
export async function dropRelease(storage: KeptReleaseStorage, buildId: string): Promise<void> {
	await storage.delete([indexKey(buildId), ...Array.from({ length: KEPT_CHUNKS_MAX }, (_, i) => chunkKey(buildId, i))]);
}
