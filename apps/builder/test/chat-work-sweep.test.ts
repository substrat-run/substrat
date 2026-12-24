import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { world } from './preparation-world.js';

vi.mock('cloudflare:workers', () => ({
	DurableObject: class { constructor(readonly ctx: unknown, readonly env: unknown) {} },
	RpcTarget: class {}, WorkerEntrypoint: class {}, env: {},
}));
// The sandbox the current process of preparation-world.ts runs its commands in.
vi.mock('@cloudflare/sandbox', () => ({ getSandbox: () => (globalThis as { studioSandbox?: unknown }).studioSandbox, Sandbox: class {} }));
vi.mock('../src/providers-worker.js', () => ({ resolveModelHosted: () => ({}) }));
vi.mock('../src/record.js', () => ({ TurnRecord: { open: async () => null } }));

// Every order of the four things that move a chat's work, two ways the remote can move. After
// each step, every edit made so far is in the chat's tree or in a commit some branch holds: never
// only in a stored snapshot the next save writes over.
const EVENTS = ['commit kept', 'edits parked', 'remote moved', 'away and back'] as const;
const orders = (left: readonly string[]): string[][] => left.length ? left.flatMap((e) => orders(left.filter((x) => x !== e)).map((rest) => [e, ...rest])) : [[]];
const sweep = (['same file', 'apart'] as const).flatMap((remote) => orders(EVENTS).map((order) => ({ remote, order: order.join(' → ') })));
it.each(sweep)('loses no edit, $remote: $order', async ({ remote, order }) => {
	const w = world('clean');
	const p = w.process();
	const made: string[] = [];
	const reachable = () => {
		const files = readdirSync(w.root).filter((f) => f !== '.git').map((f) => readFileSync(join(w.root, f), 'utf8')).join('\n');
		const history = w.git('-C', w.root, 'log', '--all', '-p') + w.git('--git-dir', w.remote, 'log', '--all', '-p');
		return made.filter((token) => !files.includes(token) && !history.includes(token));
	};
	for (const event of order.split(' → ')) {
		if (event === 'commit kept') {
			// A turn's commit whose push was refused or never made, with the snapshot saved before it.
			writeFileSync(join(w.root, 'a'), 'token-commit');
			w.git('-C', w.root, 'add', '-A');
			w.git('-C', w.root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'turn');
			const files = Object.fromEntries(readdirSync(w.root).filter((f) => f !== '.git').map((f) => [f, readFileSync(join(w.root, f), 'utf8')]));
			w.kept.set('snapshot:a', JSON.stringify({ work: true, head: w.git('-C', w.root, 'rev-parse', 'HEAD').trim(), files }));
			made.push('token-commit');
		} else if (event === 'edits parked') {
			writeFileSync(join(w.root, 'unsaved'), 'token-edit');
			made.push('token-edit');
		} else if (event === 'remote moved') {
			w.commit(join(w.dir, 'a'), remote === 'same file' ? 'a' : 'other', 'token-remote');
			w.git('-C', join(w.dir, 'a'), 'push', '-q', w.remote, 'HEAD');
			made.push('token-remote');
		} else {
			expect(await p.open('b')).toBe(200);
			expect(await p.open('a')).toBe(200);
		}
		expect(reachable(), `after ${event}`).toEqual([]);
	}
	expect(await p.open('a')).toBe(200);
	expect(reachable()).toEqual([]);
	// Then the sandbox goes, after the edits are parked and the chat opened again: everything made
	// is on the remote or back in the tree of a fresh checkout.
	expect(await p.open('b')).toBe(200);
	expect(await p.open('a')).toBe(200);
	rmSync(w.root, { recursive: true, force: true });
	expect(await w.process().open('a')).toBe(200);
	expect(reachable(), 'after the sandbox was emptied').toEqual([]);
}, 15_000);
