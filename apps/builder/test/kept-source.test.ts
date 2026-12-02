/** A submitted snapshot, kept from an accepted build's acceptance until it no longer needs it (#2951). */
import type { SandboxLike } from '@substrat-run/builder-workspace/edge';
import { describe, expect, it } from 'vitest';
import { dropSource, hasKeptSource, keepSource, KEPT_SOURCE_PREFIX, stageKeptSource, type KeptSourceStorage } from '../src/kept-source.js';

function memory(): KeptSourceStorage & { data: Map<string, unknown> } {
	const data = new Map<string, unknown>();
	return {
		data,
		get: async <T>(key: string) => structuredClone(data.get(key)) as T | undefined,
		put: async (key, value) => { data.set(key, structuredClone(value)); },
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
		expect(await hasKeptSource(storage, 'b1')).toBe(false);
		expect(await stageKeptSource(storage, 'b1', sandbox(), '/build/snapshot.json')).toBe(false);
		await dropSource(storage, 'b1');
		expect([...storage.data.keys()]).toEqual([]);
	});
});
