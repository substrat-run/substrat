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
import { MARKUP_SEED, permissionKey, platformActorId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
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
		const dry = await erasure.eraseStudioSender(env, { subject: 'auth0|anna', apply: false }, null);
		expect(dry).toEqual({
			dryRun: true,
			runId: null,
			projects: [
				{ projectId: 'P1', tenantId: 'TEAM1', threads: 1, messages: 2, historyEntries: 0, titles: 0 },
				{ projectId: 'P2', tenantId: 'TEAM1', threads: 1, messages: 1, historyEntries: 0, titles: 0 },
				{ projectId: 'P3', tenantId: 'TEAM2', threads: 1, messages: 1, historyEntries: 0, titles: 0 },
				{ projectId: null, tenantId: null, threads: 1, messages: 1, historyEntries: 0, titles: 0 },
			],
			unattributed: { messages: 1, historyEntries: 0, titles: 0 },
			erased: { threads: 0, messages: 0, historyEntries: 0, titles: 0 },
			agents: { visited: 0, busy: 0, failed: 0 },
			agentsNext: null,
			more: false,
		});
		expect(await messagesIn(p1)).toEqual(['Anna in P1', 'Ben in P1', 'Written before senders', 'Anna again in P1']);
		for (const t of [p2, p3, orphan]) expect((await messagesIn(t)).length).toBe(1);
		expect(outbox('studio.sender-erased')).toEqual([]);
		expect(outbox('assistant.sender-erased')).toEqual([]);
	});

	it('the erasure takes her messages only, keeps the answers, turn rows and usage, and leaves an audit naming nobody', async () => {
		const { p1, p2, p3, orphan } = await world();
		const run = await erasure.eraseStudioSender(env, { subject: 'auth0|anna', apply: true, requestedBy: STAFF }, null);
		expect(run).toMatchObject({
			dryRun: false,
			runId: expect.any(String),
			projects: [
				{ projectId: 'P1', tenantId: 'TEAM1', threads: 1, messages: 2, historyEntries: 0, titles: 0 },
				{ projectId: 'P2', tenantId: 'TEAM1', threads: 1, messages: 1, historyEntries: 0, titles: 0 },
				{ projectId: 'P3', tenantId: 'TEAM2', threads: 1, messages: 1, historyEntries: 0, titles: 0 },
				{ projectId: null, tenantId: null, threads: 1, messages: 1, historyEntries: 0, titles: 0 },
			],
			unattributed: { messages: 1, historyEntries: 0, titles: 0 },
			erased: { threads: 4, messages: 5, historyEntries: 0, titles: 0 },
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
		expect(await erasure.eraseStudioSender(env, { subject: 'auth0|anna', apply: true, requestedBy: STAFF }, null)).toMatchObject({
			projects: [],
			erased: { threads: 0, messages: 0, historyEntries: 0, titles: 0 },
			more: false,
		});
		expect(outbox('studio.sender-erased')).toHaveLength(1);
	});

	it('stopped part-way, it loses nothing and the next run finishes', async () => {
		const { p1, p2 } = await world();
		const first = await erasure.eraseStudioSender(env, { subject: 'auth0|anna', apply: true, requestedBy: STAFF }, null, { calls: 1, threadsPerCall: 2 });
		expect(first).toMatchObject({ erased: { threads: 2, messages: expect.any(Number) }, more: true });
		const left = await erasure.eraseStudioSender(env, { subject: 'auth0|anna', apply: false }, null);
		expect(left.projects.reduce((n, p) => n + p.threads, 0)).toBe(2);
		const second = await erasure.eraseStudioSender(env, { subject: 'auth0|anna', apply: true, requestedBy: STAFF }, null, { calls: 1, threadsPerCall: 2 });
		expect(second).toMatchObject({ erased: { threads: 2 }, more: false });
		expect(await messagesIn(p1)).toEqual(['Ben in P1', 'Written before senders']);
		expect(await messagesIn(p2)).toEqual([]);
		expect(outbox('studio.sender-erased').map((e) => e.done)).toEqual([false, true]);
	});

	it("the team agents' copies: counted in the dry run, erased in turn, and an agent mid-turn leaves the run unfinished", async () => {
		await world();
		const sender = await erasure.studioSenderOf('auth0|anna');
		// TEAM1's team agent noted itself at a turn; a scope agent of TEAM1 did too. TEAM2's team
		// agent never did (its turns came before agents were noted): the turn rows name its team.
		await erasure.noteAgentForErasure(env, { agentId: 'id-TEAM1', tenantId: 'TEAM1' });
		await erasure.noteAgentForErasure(env, { agentId: 'id-scope-x', tenantId: 'TEAM1' });
		await erasure.noteAgentForErasure(env, { agentId: 'id-scope-x', tenantId: 'TEAM1' });
		const held: Record<string, import('../src/sender-erasure.js').AgentErasure> = {
			'id-TEAM1': { projects: [{ projectId: 'P1', entries: 2, titles: 1 }], unattributedEntries: 3, unattributedTitles: 1 },
			'id-TEAM2': { projects: [{ projectId: 'P3', entries: 1, titles: 0 }], unattributedEntries: 0, unattributedTitles: 0 },
			'id-scope-x': { projects: [{ projectId: 'P2', entries: 1, titles: 1 }], unattributedEntries: 0, unattributedTitles: 0 },
		};
		const calls: { key: string; tenantId: string; sender: string; apply: boolean }[] = [];
		const busy = new Set<string>();
		const doors: import('../src/sender-erasure.js').AgentDoors = {
			key: (t) => t.agentId ?? `id-${t.tenantId}`,
			async call(t, body) {
				const key = t.agentId ?? `id-${t.tenantId}`;
				calls.push({ key, tenantId: t.tenantId, ...body });
				return body.apply && busy.has(key) ? 'busy' : held[key]!;
			},
		};

		const dry = await erasure.eraseStudioSender(env, { subject: 'auth0|anna', apply: false }, doors);
		expect(calls).toEqual([
			{ key: 'id-TEAM1', tenantId: 'TEAM1', sender, apply: false },
			{ key: 'id-TEAM2', tenantId: 'TEAM2', sender, apply: false },
			{ key: 'id-scope-x', tenantId: 'TEAM1', sender, apply: false },
		]);
		expect(dry.projects.map(({ projectId, historyEntries, titles }) => ({ projectId, historyEntries, titles }))).toEqual([
			{ projectId: 'P1', historyEntries: 2, titles: 1 },
			{ projectId: 'P2', historyEntries: 1, titles: 1 },
			{ projectId: 'P3', historyEntries: 1, titles: 0 },
			{ projectId: null, historyEntries: 0, titles: 0 },
		]);
		expect(dry).toMatchObject({
			unattributed: { messages: 1, historyEntries: 3, titles: 1 },
			agents: { visited: 3, busy: 0, failed: 0 },
			agentsNext: null,
			more: false,
		});

		// Two agents a run; TEAM2's is mid-turn. The run is not done, and says where to go on.
		calls.length = 0;
		busy.add('id-TEAM2');
		const first = await erasure.eraseStudioSender(env, { subject: 'auth0|anna', apply: true, requestedBy: STAFF }, doors, { agents: 2 });
		expect(calls.map((c) => [c.key, c.apply])).toEqual([['id-TEAM1', true], ['id-TEAM2', true]]);
		expect(first).toMatchObject({
			erased: { historyEntries: 2, titles: 1 },
			agents: { visited: 1, busy: 1, failed: 0 },
			agentsNext: 'id-TEAM2',
			more: true,
		});
		calls.length = 0;
		const rest = await erasure.eraseStudioSender(env, { subject: 'auth0|anna', apply: true, requestedBy: STAFF, agentsAfter: first.agentsNext! }, doors, { agents: 2 });
		expect(calls.map((c) => c.key)).toEqual(['id-scope-x']);
		expect(rest).toMatchObject({ agents: { visited: 1, busy: 0, failed: 0 }, agentsNext: null, more: false });
	});

	it('refuses to erase without naming who asked, and refuses an empty subject', async () => {
		await world();
		await expect(erasure.eraseStudioSender(env, { subject: 'auth0|anna', apply: true }, null)).rejects.toThrow(/requestedBy/);
		await expect(erasure.eraseStudioSender(env, { subject: '', apply: false }, null)).rejects.toThrow(/subject/);
	});

	it("the erasure key is a system's: no person's role may hold it, and the recorder's everyday role does not", async () => {
		await studio.studioScope(env);
		const staff = platformActorId.parse(ulid());
		const { tenantId } = studio.STUDIO_NODE;
		// A role a person could be seated in, holding the key: refused where roles are defined.
		await expect(
			shim.host.admin.defineRole(staff, tenantId, {
				key: 'studio-staff',
				permissions: [permissionKey.parse('studio:erase-senders')],
				source: 'vertical',
			} as never),
		).rejects.toThrow(/studio:erase-senders/);
		const roles = await shim.host.admin.listRoles(staff, { tenantId });
		const of = (key: string) => roles.find((r: { key: string }) => r.key === key) as { permissions: string[]; holder?: string } | undefined;
		expect(of('studio-metering')!.permissions).not.toContain('studio:erase-senders');
		expect(of(studio.ERASER_ROLE)).toMatchObject({ permissions: ['studio:erase-senders'], holder: 'system' });
	});
});
