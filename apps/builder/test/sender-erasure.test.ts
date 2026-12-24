/**
 * Erasing one person's messages from the studio's record (#4379), as staff runs it: a dry run
 * that counts per project and changes nothing, then the erasure, a bounded share at a time.
 * Over the real studio scope (sqlite shim), with the engine's in-scope erasure doing the
 * deleting. The kernel's `shredSubject` is not used: on the studio's production host, which has
 * no control plane, it cannot run.
 */
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MARKUP_SEED } from '@substrat-run/contracts';
import type { AssistantStreamEvent } from '@substrat-run/contracts/assistant-stream';
import { startStudio, stopStudio } from './studio-shim.js';

vi.mock('@substrat-run/adapter-cloudflare', () => import('./studio-shim.js'));

type RecordModule = typeof import('../src/record.js');
type ErasureModule = typeof import('../src/sender-erasure.js');
type StudioModule = typeof import('../src/studio.js');
type MeteringModule = typeof import('../src/metering.js');

const env = { SCOPE: {} } as unknown as import('../src/studio.js').StudioEnv;
const STAFF = '01JZSTAFF00000000000000001';

const turn = (threadId: string | null, turnId: string, projectId: string, actor: string | null, message: string) => ({
	threadId,
	title: 'Our Lists',
	projectId,
	tenantId: projectId === 'P3' ? 'TEAM2' : 'TEAM1',
	turnId,
	message,
	actor,
	model: 'anthropic:claude-opus-5',
});

describe("erasing one person's messages from the studio's record", () => {
	let rec: RecordModule;
	let erasure: ErasureModule;
	let studio: StudioModule;
	let metering: MeteringModule;
	let shim: ReturnType<typeof startStudio>;

	beforeEach(async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		shim = startStudio();
		vi.resetModules();
		rec = await import('../src/record.js');
		erasure = await import('../src/sender-erasure.js');
		studio = await import('../src/studio.js');
		metering = await import('../src/metering.js');
	});

	afterEach(() => {
		stopStudio();
		vi.useRealTimers();
	});

	const finished = async (threadId: string | null, turnId: string, projectId: string, actor: string | null, message: string) => {
		const r = (await rec.TurnRecord.open(env, turn(threadId, turnId, projectId, actor, message)))!;
		r.event({ type: 'assistant-text', text: `Answer to: ${message}` });
		await r.finish({ kind: 'done' });
		return r.threadId;
	};
	const messagesIn = async (threadId: string) =>
		(await rec.readRecord(env, threadId, 0)).events
			.filter((e): e is Extract<AssistantStreamEvent, { t: 'user-message' }> => e.t === 'user-message')
			.map((m) => m.text);
	const outbox = (type: string) => {
		const { tenantId, scopeId } = studio.STUDIO_NODE;
		const db = new DatabaseSync(join(shim.dir, `${tenantId}__${scopeId}.sqlite`), { readOnly: true });
		try {
			return (db.prepare('SELECT payload FROM _substrat_outbox WHERE type = ? ORDER BY id').all(type) as { payload: string }[]).map(
				(r) => JSON.parse(r.payload) as Record<string, unknown>,
			);
		} finally {
			db.close();
		}
	};

	/** Anna in two projects of one team and one of another, Ben beside her, and a message from before senders. */
	const world = async () => {
		const p1 = await finished(null, 'T1', 'P1', 'auth0|anna', 'Anna in P1');
		await finished(p1, 'T2', 'P1', 'auth0|ben', 'Ben in P1');
		await finished(p1, 'T3', 'P1', null, 'Written before senders');
		await finished(p1, 'T4', 'P1', 'auth0|anna', 'Anna again in P1');
		const p2 = await finished(null, 'T5', 'P2', 'auth0|anna', 'Anna in P2');
		const p3 = await finished(null, 'T6', 'P3', 'auth0|anna', 'Anna in P3');
		// A thread no turn row names (its summary was never written): its project is not known.
		const owner = await studio.studioScope(env);
		const orphan = (await owner.invoke<{ id: string }>('assistant/create-thread', { title: 'lost' })).id;
		await owner.invoke('assistant/send-message', {
			threadId: orphan,
			text: 'Anna, unsummarised',
			sender: await erasure.studioSenderOf('auth0|anna'),
		});
		await metering.recordTurnUsage(env, { projectId: 'P1', turnId: 'T1', model: 'anthropic:claude-opus-5', inputTokens: 100, outputTokens: 10 });
		return { p1, p2, p3, orphan };
	};

	it('a dry run counts her messages per project, reports the ones nobody can be named for, and changes nothing', async () => {
		const { p1, p2, p3, orphan } = await world();
		const dry = await erasure.eraseStudioSender(env, { subject: 'auth0|anna', apply: false });
		expect(dry).toEqual({
			dryRun: true,
			runId: null,
			projects: [
				{ projectId: 'P1', tenantId: 'TEAM1', threads: 1, messages: 2 },
				{ projectId: 'P2', tenantId: 'TEAM1', threads: 1, messages: 1 },
				{ projectId: 'P3', tenantId: 'TEAM2', threads: 1, messages: 1 },
				{ projectId: null, tenantId: null, threads: 1, messages: 1 },
			],
			unattributed: 1,
			erased: { threads: 0, messages: 0 },
			more: false,
		});
		expect(await messagesIn(p1)).toEqual(['Anna in P1', 'Ben in P1', 'Written before senders', 'Anna again in P1']);
		for (const t of [p2, p3, orphan]) expect((await messagesIn(t)).length).toBe(1);
		expect(outbox('studio.sender-erased')).toEqual([]);
		expect(outbox('assistant.sender-erased')).toEqual([]);
	});

	it('the erasure takes her messages only, keeps the answers, turn rows and usage, and leaves an audit naming nobody', async () => {
		const { p1, p2, p3, orphan } = await world();
		const run = await erasure.eraseStudioSender(env, { subject: 'auth0|anna', apply: true, requestedBy: STAFF });
		expect(run).toMatchObject({
			dryRun: false,
			runId: expect.any(String),
			projects: [
				{ projectId: 'P1', tenantId: 'TEAM1', threads: 1, messages: 2 },
				{ projectId: 'P2', tenantId: 'TEAM1', threads: 1, messages: 1 },
				{ projectId: 'P3', tenantId: 'TEAM2', threads: 1, messages: 1 },
				{ projectId: null, tenantId: null, threads: 1, messages: 1 },
			],
			unattributed: 1,
			erased: { threads: 4, messages: 5 },
			more: false,
		});
		// Ben's message and the one from before senders stay; nothing is guessed to be hers.
		expect(await messagesIn(p1)).toEqual(['Ben in P1', 'Written before senders']);
		for (const t of [p2, p3, orphan]) expect(await messagesIn(t)).toEqual([]);
		// The answers written to her are the record's, and stay.
		const answers = (await rec.readRecord(env, p1, 0)).events.filter((e) => e.t === 'text-delta').map((e) => (e as { delta: string }).delta);
		expect(answers).toContain('Answer to: Anna in P1');
		// Turn rows and the usage ledger keep their amounts; they never held her words.
		expect((await rec.listTurns(env, { projectId: 'P1' })).entries).toHaveLength(4);
		expect((await metering.studioUsage(env, MARKUP_SEED)).byProject.find((p) => p.projectId === 'P1')).toMatchObject({ input: 100, output: 10 });

		// The audit: which run, who asked, how much went. Never her subject, her sender id or her words.
		const audit = outbox('studio.sender-erased');
		expect(audit).toEqual([{ runId: run.runId, requestedBy: STAFF, threads: 4, messages: 5, done: true }]);
		const sender = await erasure.studioSenderOf('auth0|anna');
		const all = JSON.stringify([audit, outbox('assistant.sender-erased')]);
		for (const trace of ['anna', sender, 'Anna in']) expect(all).not.toContain(trace);

		// Repeatable: a second run finds nothing and erases nothing.
		expect(await erasure.eraseStudioSender(env, { subject: 'auth0|anna', apply: true, requestedBy: STAFF })).toMatchObject({
			projects: [],
			erased: { threads: 0, messages: 0 },
			more: false,
		});
		expect(outbox('studio.sender-erased')).toHaveLength(1);
	});

	it('stopped part-way, it loses nothing and the next run finishes', async () => {
		const { p1, p2 } = await world();
		const first = await erasure.eraseStudioSender(env, { subject: 'auth0|anna', apply: true, requestedBy: STAFF }, { calls: 1, threadsPerCall: 2 });
		expect(first).toMatchObject({ erased: { threads: 2, messages: expect.any(Number) }, more: true });
		const left = await erasure.eraseStudioSender(env, { subject: 'auth0|anna', apply: false });
		expect(left.projects.reduce((n, p) => n + p.threads, 0)).toBe(2);
		const second = await erasure.eraseStudioSender(env, { subject: 'auth0|anna', apply: true, requestedBy: STAFF }, { calls: 1, threadsPerCall: 2 });
		expect(second).toMatchObject({ erased: { threads: 2 }, more: false });
		expect(await messagesIn(p1)).toEqual(['Ben in P1', 'Written before senders']);
		expect(await messagesIn(p2)).toEqual([]);
		expect(outbox('studio.sender-erased').map((e) => e.done)).toEqual([false, true]);
	});

	it('refuses to erase without naming who asked, and refuses an empty subject', async () => {
		await world();
		await expect(erasure.eraseStudioSender(env, { subject: 'auth0|anna', apply: true })).rejects.toThrow(/requestedBy/);
		await expect(erasure.eraseStudioSender(env, { subject: '', apply: false })).rejects.toThrow(/subject/);
	});
});
