/** A submitted snapshot, kept from an accepted build's acceptance until it no longer needs it (#2951). */
import type { SandboxLike } from '@substrat-run/builder-workspace/edge';
import { describe, expect, it } from 'vitest';
import { dropSource, dropUnfinished, keepSource, KEPT_SOURCE_PREFIX, KEPT_SOURCE_SYNC_CHUNKS, stagedDirectory, stageKeptSource, type KeptSourceStorage } from '../src/kept-source.js';

function memory(): KeptSourceStorage & { data: Map<string, unknown>; unsynced: { now: number; most: number } } {
	const data = new Map<string, unknown>();
	/** Characters put since the last sync, and the most there ever were: what one transaction holds. */
	const unsynced = { now: 0, most: 0 };
	return {
		data, unsynced,
		get: async <T>(key: string) => structuredClone(data.get(key)) as T | undefined,
		put: async (key, value) => {
			data.set(key, structuredClone(value));
			if (typeof value === 'string') unsynced.most = Math.max(unsynced.most, (unsynced.now += value.length));
		},
		list: async <T>({ prefix }: { prefix: string }) => new Map([...data].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, v as T])),
		sync: async () => { unsynced.now = 0; },
		delete: async (keys) => {
			// A Durable Object's storage takes at most 128 keys a call.
			if (keys.length > 128) throw new Error('too many keys');
			return keys.filter((k) => data.delete(k)).length;
		},
	};
}

/** A sandbox's disk, and the two commands staging runs on it. */
function sandbox(): SandboxLike & { files: Map<string, string>; writes: number[] } {
	const files = new Map<string, string>();
	const writes: number[] = [];
	const args = (s: string) => [...s.matchAll(/'([^']*)'/g)].map((m) => m[1]!);
	return {
		files, writes,
		writeFile: async (path, content) => { writes.push(content.length); files.set(path, content); },
		exec: async (cmd) => {
			const joined = /^cat (.+) > '([^']+)' && rm -f (.+)$/.exec(cmd);
			if (joined) {
				files.set(joined[2]!, args(joined[1]!).map((p) => files.get(p) ?? '').join(''));
				for (const p of args(joined[3]!)) files.delete(p);
			} else if (cmd.startsWith('rm -f ')) {
				for (const p of args(cmd)) files.delete(p);
			} else throw new Error(`unexpected command: ${cmd}`);
			return { stdout: '', stderr: '', exitCode: 0 };
		},
		readFile: async () => '', mkdir: async () => undefined, listFiles: async () => [], exposePort: async () => ({ url: '' }),
	};
}

// A path outside the basic plane, so a chunk boundary can fall inside a surrogate pair.
const snapshot = {
	files: Array.from({ length: 40 }, (_, i) => ({ path: `src/𝔣${i}.ts`, base64: btoa(`export const v${i} = ${i};`), executable: false })),
	directory: '.',
};

describe('a kept snapshot', () => {
	it('is staged into the sandbox as the exact JSON a waited-for build writes, in bounded parts', async () => {
		const storage = memory();
		const index = await keepSource(storage, 'b1', snapshot, 97);
		expect(index.chunks).toBeGreaterThan(20);
		const sb = sandbox();
		expect(await stageKeptSource(storage, 'b1', sb, '/build/snapshot.json', 500)).toBe(true);
		expect(sb.files.get('/build/snapshot.json')).toBe(JSON.stringify(snapshot));
		// Written in parts no longer than asked, and no part is left behind.
		expect(sb.writes.length).toBeGreaterThan(4);
		expect(Math.max(...sb.writes)).toBeLessThanOrEqual(500);
		expect([...sb.files.keys()]).toEqual(['/build/snapshot.json']);
		// Staging reads; it does not use the snapshot up, so a restart stages it again.
		expect(await stageKeptSource(storage, 'b1', sandbox(), '/build/snapshot.json', 500)).toBe(true);
	});

	it('is nothing until its index is written, or with a chunk missing, and leaves no key behind when dropped', async () => {
		const storage = memory();
		await keepSource(storage, 'b1', snapshot, 97);
		storage.data.delete(`${KEPT_SOURCE_PREFIX}b1:3`);
		const sb = sandbox();
		expect(await stageKeptSource(storage, 'b1', sb, '/build/snapshot.json', 500)).toBe(false);
		expect([...sb.files.keys()]).toEqual([]);

		// A reset part-way through keeping: the chunks are there, the index is not.
		storage.data.delete(`${KEPT_SOURCE_PREFIX}b1`);
		expect(await stageKeptSource(storage, 'b1', sandbox(), '/build/snapshot.json')).toBe(false);
		await dropSource(storage, 'b1');
		expect([...storage.data.keys()]).toEqual([]);
	});

	it('is kept from the pieces it streams in as, with no more than a few chunks outside a finished write', async () => {
		const storage = memory();
		const json = JSON.stringify(snapshot);
		// Pieces of every size against a chunk of 97, one inside the next chunk and one spanning several.
		async function* pieces() {
			for (let at = 0, size = 1; at < json.length; at += size, size = (size * 7) % 401 || 1) yield json.slice(at, at + size);
		}
		const index = await keepSource(storage, 'b1', pieces(), 97);
		expect(index.chars).toBe(json.length);
		expect(storage.unsynced.most).toBeLessThanOrEqual(KEPT_SOURCE_SYNC_CHUNKS * 97);
		expect(json.length).toBeGreaterThan(2 * KEPT_SOURCE_SYNC_CHUNKS * 97);
		const sb = sandbox();
		expect(await stageKeptSource(storage, 'b1', sb, '/build/snapshot.json', 500)).toBe(true);
		expect(sb.files.get('/build/snapshot.json')).toBe(json);
	});

	it('cut short by a reset is dropped by the next keep, and one still arriving is left alone', async () => {
		const storage = memory();
		async function* cut() {
			yield JSON.stringify(snapshot);
			throw new Error('the isolate was reset');
		}
		await expect(keepSource(storage, 'lost', cut(), 97)).rejects.toThrow(/reset/);
		await expect(keepSource(storage, 'arriving', cut(), 97)).rejects.toThrow(/reset/);
		await keepSource(storage, 'whole', snapshot, 97);
		await dropUnfinished(storage, new Set(['arriving']));
		const left = new Set([...storage.data.keys()].map((k) => k.split(':')[1]));
		expect(left).toEqual(new Set(['arriving', 'whole']));
	});

	it('names the directory it builds from, read where it is staged, and only one inside it', async () => {
		const answering = (stdout: string, exitCode = 0) => ({ ...sandbox(), exec: async () => ({ stdout, stderr: '', exitCode }) });
		expect(await stagedDirectory(answering('"demos/todo"'), '/build/snapshot.json')).toBe('demos/todo');
		await expect(stagedDirectory(answering('"../outside"'), '/build/snapshot.json')).rejects.toThrow(/not one inside it/);
		await expect(stagedDirectory(answering('null'), '/build/snapshot.json')).rejects.toThrow(/not a snapshot/);
		// The container's own failure is not told as the source's.
		await expect(stagedDirectory(answering('', 1), '/build/snapshot.json')).rejects.not.toThrow(/submitted source/);
	});
});
