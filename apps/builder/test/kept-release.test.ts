/** An accepted build's release, kept between its build and the control plane taking it (#2951). */
import { describe, expect, it } from 'vitest';
import { dropRelease, keepRelease, keptRelease, KEPT_RELEASE_PREFIX, type KeptReleaseStorage } from '../src/kept-release.js';

function memory(): KeptReleaseStorage & { data: Map<string, unknown> } {
	const data = new Map<string, unknown>();
	return {
		data,
		get: async <T>(key: string) => structuredClone(data.get(key)) as T | undefined,
		put: async (key, value) => { data.set(key, structuredClone(value)); },
		delete: async (keys) => keys.filter((k) => data.delete(k)).length,
	};
}

function release(): Response {
	const form = new FormData();
	form.set('manifest', JSON.stringify({ version: '1.0.0', build: { id: 'b1' } }));
	form.set('worker.js', new Blob([new Uint8Array(5000).fill(7)], { type: 'application/javascript+module' }), 'worker.js');
	return new Response(form);
}

describe('a kept release', () => {
	it('is handed over as the same multipart body it was built as, kept in chunks', async () => {
		const storage = memory();
		const index = await keepRelease(storage, 'b1', release(), 1024);
		expect(index.chunks).toBeGreaterThan(4);
		const kept = await keptRelease(storage, 'b1');
		const form = await new Response(kept!.body, { headers: { 'content-type': kept!.contentType } }).formData();
		expect(JSON.parse(form.get('manifest') as string)).toEqual({ version: '1.0.0', build: { id: 'b1' } });
		expect(new Uint8Array(await (form.get('worker.js') as File).arrayBuffer())).toEqual(new Uint8Array(5000).fill(7));
	});

	it('is nothing until its index is written, and leaves no chunk behind when dropped', async () => {
		const storage = memory();
		await keepRelease(storage, 'b1', release(), 1024);
		// A reset part-way: the chunks are there, the index is not.
		storage.data.delete(`${KEPT_RELEASE_PREFIX}b1`);
		expect(await keptRelease(storage, 'b1')).toBeNull();
		await dropRelease(storage, 'b1');
		expect([...storage.data.keys()]).toEqual([]);
	});
});
