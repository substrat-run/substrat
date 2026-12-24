import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { SAVED, world } from './preparation-world.js';

vi.mock('cloudflare:workers', () => ({
	DurableObject: class { constructor(readonly ctx: unknown, readonly env: unknown) {} },
	RpcTarget: class {}, WorkerEntrypoint: class {}, env: {},
}));
// The sandbox the current process of preparation-world.ts runs its commands in.
vi.mock('@cloudflare/sandbox', () => ({ getSandbox: () => (globalThis as { studioSandbox?: unknown }).studioSandbox, Sandbox: class {} }));
vi.mock('../src/providers-worker.js', () => ({ resolveModelHosted: () => ({}) }));
vi.mock('../src/record.js', () => ({ TurnRecord: { open: async () => null } }));

type W = ReturnType<typeof world>;
const files = (w: W) => readdirSync(w.root).filter((f) => f !== '.git').map((f) => readFileSync(join(w.root, f), 'utf8')).join('\n');
const said = (w: W, id: string) => ((w.kept.get(`state:${id}`) as { history: { text: string }[] } | undefined)?.history ?? []).map((t) => t.text);

// Both chats hold unsaved edits, and a's local commit was left behind by a remote that moved on
// the same file (set aside) or apart (merged). A process stops at each step of opening a; then
// the person opens b, and a again, and the sandbox is emptied. A preparation stopped for a is
// never finished as b's: no edit of one chat lands in the other or is dropped, and a's notice is
// a's alone.
const STOPS = ['lookup', 'fetch', 'reset', 'checkout', 'merge', 'publish', 'set-aside', 'notice', 'park'];
const cases = (['same file', 'apart'] as const).flatMap((remote) => STOPS
	.filter((stop) => stop !== (remote === 'same file' ? 'publish' : 'set-aside'))
	.map((stop) => ({ remote, stop })));
it.each(cases)('keeps two chats’ work apart, $remote, stopped at $stop', async ({ remote, stop }) => {
	const w = world('clean');
	const p = w.process();
	expect(await p.open('b')).toBe(200);
	writeFileSync(join(w.root, 'bnote'), 'token-b');
	expect(await p.open('a')).toBe(200);
	// a's turn committed and its push was refused; then the person edited a again.
	writeFileSync(join(w.root, 'a'), 'token-commit');
	w.git('-C', w.root, 'add', '-A');
	w.git('-C', w.root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'turn');
	writeFileSync(join(w.root, 'anote'), 'token-a');
	w.commit(join(w.dir, 'a'), remote === 'same file' ? 'a' : 'other', 'token-remote');
	w.git('-C', join(w.dir, 'a'), 'push', '-q', w.remote, 'HEAD');
	expect(await p.open('b')).toBe(200);

	const stopped = w.process(stop);
	expect(await stopped.open('a')).not.toBe(200);
	expect(stopped.reached()).toBe(true);
	const q = w.process();
	expect(await q.open('b')).toBe(200);
	expect(files(w)).toContain('token-b');
	expect(files(w)).not.toMatch(/token-a|token-commit/);
	expect(await q.open('a')).toBe(200);
	expect(files(w)).not.toContain('token-b');

	expect(await q.open('b')).toBe(200);
	rmSync(w.root, { recursive: true, force: true });
	const fresh = w.process();
	expect(await fresh.open('a')).toBe(200);
	const history = w.git('--git-dir', w.remote, 'log', '--all', '-p');
	const inA = files(w);
	for (const token of ['token-a', 'token-commit', 'token-remote']) expect(inA + history, token).toContain(token);
	expect(inA).not.toContain('token-b');
	expect(await fresh.open('b')).toBe(200);
	expect(files(w)).toContain('token-b');
	expect(files(w)).not.toMatch(/token-a|token-commit/);
	expect(said(w, 'a').filter((t) => t.includes('elsewhere'))).toHaveLength(1);
	expect(said(w, 'b')).toEqual([]);
}, 15_000);

it('carries edits from a tree no chat owns into the chat they were carried to, though another opens first', async () => {
	const w = world('carried');
	// Opening a carries the edits on the base into it, and stops while a's own work goes back on.
	const stopped = w.process('restore');
	expect(await stopped.open('a')).not.toBe(200);
	expect(stopped.reached()).toBe(true);
	const p = w.process();
	expect(await p.open('b')).toBe(200);
	expect(files(w)).not.toMatch(/mine|saved|local/);
	expect(await p.open('a')).toBe(200);
	expect(w.tree().files).toMatchObject({ notes: 'mine', ...SAVED });
}, 15_000);
