import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { COMMITTED, history, SAVED, world } from './preparation-world.js';

// #4693: the process preparing a chat's branch can stop at any step while the sandbox's disk
// survives. Whatever the step, the next process must finish the switch: a chat's unsaved edits
// are never discarded, and opening a chat gives the same tree as an uninterrupted preparation.

vi.mock('cloudflare:workers', () => ({
	DurableObject: class { constructor(readonly ctx: unknown, readonly env: unknown) {} },
	RpcTarget: class {}, WorkerEntrypoint: class {}, env: {},
}));
// The sandbox the current process of preparation-world.ts runs its commands in.
vi.mock('@cloudflare/sandbox', () => ({ getSandbox: () => (globalThis as { studioSandbox?: unknown }).studioSandbox, Sandbox: class {} }));
vi.mock('../src/providers-worker.js', () => ({ resolveModelHosted: () => ({}) }));
vi.mock('../src/record.js', () => ({ TurnRecord: { open: async () => null } }));

const scenarios = {
	// On chat a with unsaved edits (one edit, one new file, one deletion), open a new chat b over
	// an empty base. `park-failed` is a parking write that fails while the process lives on.
	'dirty switch': ['park', 'park-failed', 'reset', 'lookup', 'orphan', 'clean'],
	// On chat b, open chat a, whose unsaved work is parked in its snapshot.
	reopen: ['lookup', 'fetch', 'checkout', 'restore', 'deletion'],
	// The same, on a sandbox whose disk went away.
	'fresh sandbox': ['clone', 'lookup', 'fetch', 'checkout', 'restore', 'deletion'],
	// On the base, which no chat owns, with a new file: open chat a, which carries it over.
	carried: ['lookup', 'fetch', 'checkout', 'restore', 'deletion'],
} as const;
type Scenario = keyof typeof scenarios;
const cases = Object.entries(scenarios).flatMap(([name, steps]) => steps.map((step) => ({ name: name as Scenario, step })));

it.each(cases)('a process stopped at $step of $name leaves a preparation the next one completes', async ({ name, step }) => {
	const w = world(name);
	const first = w.process(step);
	expect(await first.open(name === 'dirty switch' ? 'b' : 'a')).not.toBe(200);
	expect(first.reached()).toBe(true);

	// The next process, on the same disk and storage, opens a, then b, then a again.
	const next = w.process();
	const a = { branch: 'builder/a', files: name === 'carried' ? { ...SAVED, notes: 'mine' } : SAVED, staged: '' };
	const b = { branch: 'builder/b', files: name === 'dirty switch' ? {} : { b: 'original', deleted: 'original' }, staged: '' };
	expect(await next.open('a')).toBe(200);
	expect(w.tree()).toEqual(a);
	expect(await next.open('b')).toBe(200);
	expect(w.tree()).toEqual(b);
	expect(await next.open('a')).toBe(200);
	expect(w.tree()).toEqual(a);
}, 15_000);


it('keeps a chat’s unpushed local commit, and its older mid-turn work off it, when the chat is opened again', async () => {
	const w = world('unpushed');
	const local = w.git('-C', w.root, 'rev-parse', 'HEAD').trim();
	const p = w.process();
	expect(await p.open('b')).toBe(200);
	expect(await p.open('a')).toBe(200);
	expect(w.git('-C', w.root, 'rev-parse', 'HEAD').trim()).toBe(local);
	expect(w.tree()).toEqual({ branch: 'builder/a', files: COMMITTED, staged: '' });
	expect(await p.open('a')).toBe(200);
	expect(w.tree()).toEqual({ branch: 'builder/a', files: COMMITTED, staged: '' });
}, 15_000);

// A local commit whose push was refused because the chat's remote branch moved: merged when it
// can be, otherwise kept on a pushed branch of its own, the person told where, and the chat goes on
// from the remote's. Either way every later request on the chat still opens it.
const diverged = [
	...(['rejected push', 'pushed apart'] as const).flatMap((name) => (['switch', 'same chat'] as const).map((route) => ({ name, route, stop: 'none', step: undefined as string | undefined }))),
	...[['rejected push', 'merge'], ['rejected push', 'set-aside'], ['rejected push', 'checkout'], ['rejected push', 'notice'], ['pushed apart', 'publish'], ['pushed apart', 'notice']]
		.map(([n, step]) => ({ name: n as 'rejected push' | 'pushed apart', route: 'same chat' as const, stop: step!, step })),
];
it.each(diverged)('settles a $name local commit opened from $route (stopped at: $stop)', async ({ name, route, step }) => {
	const w = world(name);
	const local = w.git('-C', w.root, 'rev-parse', 'HEAD').trim();
	const remoteTip = () => w.git('--git-dir', w.remote, 'rev-parse', 'builder/a').trim();
	const elsewhere = remoteTip();
	if (route === 'switch') expect(await w.process().open('b')).toBe(200);
	if (step) {
		const first = w.process(step);
		expect(await first.open('a')).not.toBe(200);
		expect(first.reached()).toBe(true);
	}
	const p = w.process();
	for (let i = 0; i < 2; i++) {
		expect(await p.open('a')).toBe(200);
		const head = w.git('-C', w.root, 'rev-parse', 'HEAD').trim();
		if (name === 'pushed apart') {
			expect(w.git('-C', w.root, 'rev-parse', 'HEAD^1', 'HEAD^2').trim().split('\n')).toEqual([local, elsewhere]);
			expect(w.tree()).toEqual({ branch: 'builder/a', files: { ...COMMITTED, other: 'pushed elsewhere' }, staged: '' });
			expect(history(w).filter((t) => t.text.includes('were combined'))).toHaveLength(1);
			// Published to the chat's own branch: a fast forward of the other writer's commit.
			expect(remoteTip()).toBe(head);
			continue;
		}
		const kept = `builder/a-kept-${local.slice(0, 12)}`;
		expect(head).toBe(elsewhere);
		expect(w.git('--git-dir', w.remote, 'rev-parse', kept).trim()).toBe(local);
		expect(w.tree()).toEqual({ branch: 'builder/a', files: { a: 'pushed elsewhere', deleted: 'original' }, staged: '' });
		expect(history(w).filter((t) => t.text.includes(kept))).toEqual([{ role: 'assistant', text: expect.stringContaining('Nothing was deleted') }]);
		expect(remoteTip()).toBe(elsewhere);
	}
}, 15_000);

it('keeps a chat that cannot set its commit aside open as it is, and tells the person', async () => {
	const w = world('rejected push');
	const local = w.git('-C', w.root, 'rev-parse', 'HEAD').trim();
	// The kept branch's push is refused every time (no write access, say).
	const refusing = w.process('set-aside:refused');
	for (let i = 0; i < 2; i++) {
		expect(await refusing.open('a')).toBe(200);
		expect(w.git('-C', w.root, 'rev-parse', 'HEAD').trim()).toBe(local);
		expect(w.tree()).toEqual({ branch: 'builder/a', files: COMMITTED, staged: '' });
	}
	expect(refusing.reached()).toBe(true);
	expect(history(w)).toEqual([{ role: 'assistant', text: expect.stringContaining('could not be put on a branch of its own yet') }]);
	// Once the push goes through, the commit is set aside as usual.
	expect(await w.process().open('a')).toBe(200);
	expect(w.git('--git-dir', w.remote, 'rev-parse', `builder/a-kept-${local.slice(0, 12)}`).trim()).toBe(local);
}, 15_000);

it('puts a commit that went with a lost container back as work, from the snapshot saved before its push', async () => {
	const w = world('unpushed');
	const commit = w.git('-C', w.root, 'rev-parse', 'HEAD').trim();
	w.kept.set('snapshot:a', JSON.stringify({ work: true, head: commit, files: COMMITTED }));
	rmSync(w.root, { recursive: true, force: true });
	expect(await w.process().open('a')).toBe(200);
	expect(w.git('-C', w.root, 'rev-parse', 'HEAD').trim()).toBe(w.git('--git-dir', w.remote, 'rev-parse', 'builder/a').trim());
	expect(w.tree()).toEqual({ branch: 'builder/a', files: COMMITTED, staged: '' });
}, 15_000);

it.each(['rejected push', 'pushed apart'] as const)('carries edits parked on a %s local commit into what it is settled into', async (name) => {
	const w = world(name);
	const local = w.git('-C', w.root, 'rev-parse', 'HEAD').trim();
	writeFileSync(join(w.root, 'unsaved'), 'edit');
	const p = w.process();
	expect(await p.open('b')).toBe(200);
	expect(await p.open('a')).toBe(200);
	// The edits are one commit on top of the local one, in the merge or on the kept branch.
	const carried = name === 'pushed apart' ? 'HEAD^1' : `builder/a-kept-`;
	const at = name === 'pushed apart' ? carried : w.git('--git-dir', w.remote, 'for-each-ref', '--format=%(refname)', 'refs/heads/builder/a-kept-*').trim();
	const repo = name === 'pushed apart' ? ['-C', w.root] : ['--git-dir', w.remote];
	expect(w.git(...repo, 'log', '-1', '--format=%s%n%P', at).trim().split('\n')).toEqual(['Unsaved work in this chat, kept with its change', local]);
	expect(w.git(...repo, 'show', `${at}:unsaved`)).toBe('edit');
	expect(history(w).at(-1)?.text).toContain('Your unsaved edits were saved with it.');
	expect(w.tree().staged).toBe('');
	expect(await p.open('a')).toBe(200);
	// The stored copy is the settled tree, not work, once a remote branch holds the edits: a
	// sandbox that comes back empty still finds them there, and a merged chat has them in its tree again.
	expect(JSON.parse(w.kept.get('snapshot:a') as string)).toMatchObject({ work: false, head: w.git('-C', w.root, 'rev-parse', 'HEAD').trim() });
	rmSync(w.root, { recursive: true, force: true });
	expect(await w.process().open('a')).toBe(200);
	const remoteAt = name === 'pushed apart' ? 'builder/a^1' : at;
	expect(w.git('--git-dir', w.remote, 'show', `${remoteAt}:unsaved`)).toBe('edit');
	if (name === 'pushed apart') expect(w.tree().files).toMatchObject({ unsaved: 'edit' });
}, 15_000);

it.each(['rejected push', 'pushed apart'] as const)('serves the tree a %s local commit is settled into, not the copy stored before its push', async (name) => {
	const w = world(name);
	// The turn's copy, read on its own commit before the push that was refused: no unsaved edits.
	w.kept.set('snapshot:a', JSON.stringify({ work: true, head: w.git('-C', w.root, 'rev-parse', 'HEAD').trim(), files: COMMITTED }));
	const p = w.process();
	expect(await p.open('a')).toBe(200);
	expect(w.tree().files).not.toEqual(COMMITTED);
	expect(await p.snapshot()).toEqual(w.tree().files);
}, 15_000);

it('keeps a chat started from the base whose edits were merged with the moved base a chat with a commit', async () => {
	const w = world('base moved');
	const p = w.process();
	expect(await p.open('a')).toBe(200);
	writeFileSync(join(w.root, 'notes'), 'mine');
	expect(await p.open('b')).toBe(200);
	// Another writer moves the base on, so a's parked edits are merged with it when it is opened.
	w.commit(join(w.dir, 'a'), 'other', 'on the base');
	w.git('-C', join(w.dir, 'a'), 'push', '-q', w.remote, 'HEAD:main');
	expect(await p.open('a')).toBe(200);
	expect(w.git('--git-dir', w.remote, 'show', 'builder/a:notes')).toBe('mine');
	const registry = w.kept.get('source-registry') as { projects: { chats: { id: string; revision?: string; startRevision?: string }[] }[] };
	const chat = registry.projects[0]!.chats.find((c) => c.id === 'a')!;
	expect(chat.revision).toBe(w.git('--git-dir', w.remote, 'rev-parse', 'builder/a').trim());
	expect(chat.startRevision).not.toBe(chat.revision);
}, 15_000);

it.each([
	{ name: 'pushed apart', taken: '2000-01-01T00:00:00Z', told: true },
	{ name: 'unpushed', taken: '2999-01-01T00:00:00Z', told: false },
] as const)('says when work that went with its container is put back over a later change ($name)', async ({ name, taken, told }) => {
	const w = world(name);
	const commit = w.git('-C', w.root, 'rev-parse', 'HEAD').trim();
	w.kept.set('snapshot:a', JSON.stringify({ work: true, head: commit, generatedAt: taken, files: COMMITTED }));
	rmSync(w.root, { recursive: true, force: true });
	expect(await w.process().open('a')).toBe(200);
	expect(w.tree().files).toEqual(COMMITTED);
	expect(history(w)).toEqual(told ? [{ role: 'assistant', text: expect.stringContaining('some of those other changes may look undone') }] : []);
}, 15_000);

it('keeps the merged tree as work when the merge cannot be pushed, so an emptied sandbox has the edits back', async () => {
	const w = world('pushed apart');
	writeFileSync(join(w.root, 'unsaved'), 'edit');
	const p = w.process('publish:refused');
	expect(await p.open('b')).toBe(200);
	expect(await p.open('a')).toBe(200);
	expect(p.reached()).toBe(true);
	expect(JSON.parse(w.kept.get('snapshot:a') as string)).toMatchObject({ work: true, head: w.git('-C', w.root, 'rev-parse', 'HEAD').trim() });
	rmSync(w.root, { recursive: true, force: true });
	expect(await w.process().open('a')).toBe(200);
	expect(w.tree().files).toEqual({ ...COMMITTED, other: 'pushed elsewhere', unsaved: 'edit' });
}, 15_000);
