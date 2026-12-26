/**
 * How long the studio keeps a project's conversation record (#4379), over the REAL studio
 * scope: a removed project's threads and turn rows go 30 days after its removal, never
 * before, in bounded passes that repeat safely and leave the usage ledger alone; and a
 * message carries its sender, so erasing that person reaches what they wrote. Only the
 * Cloudflare adapter class is shimmed (studio-shim.ts).
 */
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MARKUP_SEED, dataSubjectId, platformActorId, type BuilderTurn, type ProjectRepository } from '@substrat-run/contracts';
import type { AssistantStreamEvent } from '@substrat-run/contracts/assistant-stream';
import { manualClock, ulid } from '@substrat-run/kernel';
import { startStudio, stopStudio } from './studio-shim.js';
import { deleteProject } from '../src/scope-workspace.js';

vi.mock('@substrat-run/adapter-cloudflare', () => import('./studio-shim.js'));

type RecordModule = typeof import('../src/record.js');
type RetentionModule = typeof import('../src/record-retention.js');
type StudioModule = typeof import('../src/studio.js');
type MeteringModule = typeof import('../src/metering.js');

const env = { SCOPE: {} } as unknown as import('../src/studio.js').StudioEnv;
const DAY = 86_400_000;
const AGENT = 'agent-of-team1';
/** The removing agent's answer: it lists none of the marked projects, as after a finished removal. */
const unlisted = async () => false;

const turn = (threadId: string | null, turnId: string, over: { projectId?: string; actor?: string | null; message?: string } = {}) => ({
	threadId,
	title: 'Our Lists',
	projectId: over.projectId ?? 'P1',
	tenantId: 'TEAM1',
	turnId,
	message: over.message ?? 'Build it',
	actor: over.actor === undefined ? 'auth0|anna' : over.actor,
	model: 'anthropic:claude-opus-5',
});

describe("a removed project's record, and a message's sender", () => {
	let rec: RecordModule;
	let retention: RetentionModule;
	let studio: StudioModule;
	let metering: MeteringModule;
	let clock: ReturnType<typeof manualClock>;
	let shim: ReturnType<typeof startStudio>;

	beforeEach(async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		clock = manualClock('2030-03-01T00:00:00.000Z');
		shim = startStudio({ clock: clock.read });
		vi.resetModules();
		rec = await import('../src/record.js');
		retention = await import('../src/record-retention.js');
		studio = await import('../src/studio.js');
		metering = await import('../src/metering.js');
	});

	afterEach(() => {
		stopStudio();
		vi.useRealTimers();
	});

	/** A finished turn of `projectId`, in its thread (a new one when `threadId` is null). */
	const finished = async (threadId: string | null, turnId: string, over: Parameters<typeof turn>[2] = {}) => {
		const r = (await rec.TurnRecord.open(env, turn(threadId, turnId, over)))!;
		r.event({ type: 'commit', sha: 'cfe7cd60abc', summary: '1 files' });
		await r.finish({ kind: 'done' });
		return r.threadId;
	};
	const turnsOf = async (projectId: string) =>
		(await rec.listTurns(env, { projectId })).entries.map((t: BuilderTurn) => t.turnId);
	const threadGone = async (threadId: string) =>
		rec.readRecord(env, threadId, 0).then(
			() => false,
			(e: { code?: string }) => e.code === 'not_found',
		);

	it('keeps everything until 30 days after the removal, then deletes the threads and turn rows, and leaves the usage ledger', async () => {
		const a1 = await finished(null, 'T1');
		await finished(a1, 'T2');
		// A second chat of the same project, whose thread only its turn rows still name.
		const a2 = await finished(null, 'T3');
		const other = await finished(null, 'T4', { projectId: 'P2' });
		await metering.recordTurnUsage(env, { projectId: 'P1', turnId: 'T1', model: 'anthropic:claude-opus-5', inputTokens: 100, outputTokens: 10 });

		await retention.markProjectRemoved(env, { projectId: 'P1', tenantId: 'TEAM1', agentId: AGENT, threadIds: [a1] });

		clock.advance(30 * DAY - 1);
		expect(await retention.purgeRemovedRecords(env, unlisted)).toEqual({ purged: [], kept: [], skipped: [], pending: false });
		expect(await turnsOf('P1')).toEqual(['T3', 'T2', 'T1']);
		expect((await rec.readRecord(env, a1, 0)).events.length).toBeGreaterThan(0);

		clock.advance(1);
		expect(await retention.purgeRemovedRecords(env, unlisted)).toEqual({ purged: ['P1'], kept: [], skipped: [], pending: false });
		expect(await threadGone(a1)).toBe(true);
		expect(await threadGone(a2)).toBe(true);
		expect(await turnsOf('P1')).toEqual([]);
		// Another project's record is its own, and what a team was charged is the ledger's.
		expect(await turnsOf('P2')).toEqual(['T4']);
		expect((await rec.readRecord(env, other, 0)).events.length).toBeGreaterThan(0);
		const usage = await metering.studioUsage(env, MARKUP_SEED);
		expect(usage.byProject.find((p) => p.projectId === 'P1')).toMatchObject({ input: 100, output: 10 });

		// A repeat finds nothing to do.
		expect(await retention.purgeRemovedRecords(env, unlisted)).toEqual({ purged: [], kept: [], skipped: [], pending: false });
	});

	it('a pass is bounded: it deletes at most its share of threads and the next pass finishes', async () => {
		const threads = [await finished(null, 'T1'), await finished(null, 'T2'), await finished(null, 'T3')];
		await retention.markProjectRemoved(env, { projectId: 'P1', tenantId: 'TEAM1', agentId: AGENT, threadIds: threads });
		clock.advance(30 * DAY);

		expect(await retention.purgeRemovedRecords(env, unlisted, { calls: 1, threadsPerCall: 2 })).toEqual({ purged: [], kept: [], skipped: [], pending: true });
		expect((await Promise.all(threads.map(threadGone))).filter(Boolean)).toHaveLength(2);
		// Nothing of the turn rows goes until every thread has.
		expect(await turnsOf('P1')).toHaveLength(3);

		expect(await retention.purgeRemovedRecords(env, unlisted, { calls: 1, threadsPerCall: 2 })).toEqual({ purged: ['P1'], kept: [], skipped: [], pending: false });
		expect(await turnsOf('P1')).toEqual([]);
		expect(retention.PURGE_DEFAULTS).toEqual({ calls: 20, threadsPerCall: 10, pageSize: 100, pages: 10 });
	});

	it('a repeated mark keeps the first removal date and adds the threads it names', async () => {
		const a1 = await finished(null, 'T1');
		await retention.markProjectRemoved(env, { projectId: 'P1', tenantId: 'TEAM1', agentId: AGENT, threadIds: [] });
		clock.advance(10 * DAY);
		await retention.markProjectRemoved(env, { projectId: 'P1', tenantId: 'TEAM1', agentId: AGENT, threadIds: [a1] });
		clock.advance(20 * DAY);
		expect(await retention.purgeRemovedRecords(env, unlisted)).toEqual({ purged: ['P1'], kept: [], skipped: [], pending: false });
		expect(await threadGone(a1)).toBe(true);
	});

	it('a removal that stops between the mark and forgetting the entry purges nothing: the project is still listed, so the mark goes', async () => {
		const a1 = await finished(null, 'T1');
		const listed = new Set(['P1']);
		const entry = { id: 'P1', repository: { kind: 'github', owner: 'acme', repo: 'lists', branch: 'main' } as unknown as ProjectRepository };
		await expect(
			deleteProject(entry, {
				repositories: { delete: async () => false },
				destroySandbox: async () => undefined,
				markRemoved: (p) => retention.markProjectRemoved(env, { projectId: p.id, tenantId: 'TEAM1', agentId: AGENT, threadIds: [a1] }),
				forget: async () => {
					throw new Error('the isolate went away');
				},
			}),
		).rejects.toThrow(/isolate/);

		clock.advance(30 * DAY);
		const asked: unknown[] = [];
		const listing = async (p: { projectId: string; agentId: string; tenantId: string }) => (asked.push(p), listed.has(p.projectId));
		expect(await retention.purgeRemovedRecords(env, listing)).toEqual({ purged: [], kept: ['P1'], skipped: [], pending: false });
		expect(asked).toEqual([{ projectId: 'P1', tenantId: 'TEAM1', agentId: AGENT, purgeAfter: expect.any(String) }]);
		expect(await turnsOf('P1')).toEqual(['T1']);
		expect((await rec.readRecord(env, a1, 0)).events.length).toBeGreaterThan(0);

		// The mark went with it, so nothing is due; a removal that finishes later marks it again, from then.
		expect(await retention.purgeRemovedRecords(env, listing)).toEqual({ purged: [], kept: [], skipped: [], pending: false });
		listed.delete('P1');
		await retention.markProjectRemoved(env, { projectId: 'P1', tenantId: 'TEAM1', agentId: AGENT, threadIds: [a1] });
		clock.advance(30 * DAY - 1);
		expect((await retention.purgeRemovedRecords(env, listing)).purged).toEqual([]);
		clock.advance(1);
		expect((await retention.purgeRemovedRecords(env, listing)).purged).toEqual(['P1']);
		expect(await threadGone(a1)).toBe(true);
	});

	it('a turn started after the removal drops the mark; one that was already running when it began does not', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], now: new Date('2030-02-28T23:00:00.000Z') });
		// Opened an hour before the removal, finished after it: the removal waited for nothing of it.
		const running = (await rec.TurnRecord.open(env, turn(null, 'T1')))!;
		await retention.markProjectRemoved(env, { projectId: 'P1', tenantId: 'TEAM1', agentId: AGENT, threadIds: [] });
		await running.finish({ kind: 'done' });
		clock.advance(30 * DAY);
		expect((await retention.purgeRemovedRecords(env, unlisted)).purged).toEqual(['P1']);

		// A second project, removed, then used again: its next turn shows the removal never finished.
		const b1 = await finished(null, 'T2', { projectId: 'P2' });
		await retention.markProjectRemoved(env, { projectId: 'P2', tenantId: 'TEAM1', agentId: AGENT, threadIds: [b1] });
		vi.setSystemTime(new Date(Date.parse(clock.read()) + 60_000));
		await finished(b1, 'T3', { projectId: 'P2' });
		clock.advance(30 * DAY);
		expect(await retention.purgeRemovedRecords(env, unlisted)).toEqual({ purged: [], kept: [], skipped: [], pending: false });
		expect(await turnsOf('P2')).toEqual(['T3', 'T2']);
		expect((await rec.readRecord(env, b1, 0)).events.length).toBeGreaterThan(0);
	});

	it('a project whose agent cannot answer is skipped and tried again, and never holds up the next one', async () => {
		const a1 = await finished(null, 'T1');
		const b1 = await finished(null, 'T2', { projectId: 'P2' });
		await retention.markProjectRemoved(env, { projectId: 'P1', tenantId: 'TEAM1', agentId: AGENT, threadIds: [a1] });
		await retention.markProjectRemoved(env, { projectId: 'P2', tenantId: 'TEAM1', agentId: AGENT, threadIds: [b1] });
		clock.advance(30 * DAY);
		const failing = async (p: { projectId: string }) => {
			if (p.projectId === 'P1') throw new Error('the agent answered 500');
			return false;
		};
		expect(await retention.purgeRemovedRecords(env, failing)).toEqual({
			purged: ['P2'],
			kept: [],
			skipped: [{ projectId: 'P1', reason: 'the agent answered 500' }],
			pending: false,
		});
		expect(await threadGone(a1)).toBe(false);
		expect((await retention.purgeRemovedRecords(env, unlisted)).purged).toEqual(['P1']);
	});

	it("erasing a message's sender deletes their message and leaves no id of theirs in the record; a message without one is kept", async () => {
		const thread = await finished(null, 'T1', { actor: 'auth0|anna', message: 'Anna wrote this' });
		await finished(thread, 'T2', { actor: 'auth0|ben', message: 'Ben wrote this' });
		await finished(thread, 'T3', { actor: null, message: 'Nobody knows who wrote this' });

		const anna = await retention.studioSenderOf('auth0|anna');
		expect(anna).toBe(await retention.studioSenderOf('auth0|anna'));
		expect(anna).not.toBe(await retention.studioSenderOf('auth0|ben'));
		await shim.host.admin.shredSubject(
			platformActorId.parse(ulid()),
			studio.STUDIO_NODE.tenantId,
			studio.STUDIO_NODE.scopeId,
			dataSubjectId.parse(anna),
		);

		const { events } = await rec.readRecord(env, thread, 0);
		const messages = events.filter((e): e is Extract<AssistantStreamEvent, { t: 'user-message' }> => e.t === 'user-message');
		expect(messages.map((m) => m.text)).toEqual(['Ben wrote this', 'Nobody knows who wrote this']);
		expect(JSON.stringify(events)).not.toContain('anna');
	});

	it('the copy of a turn the outbox keeps names it and its outcome, never what the turn said or printed', async () => {
		const r = (await rec.TurnRecord.open(env, turn(null, 'T1')))!;
		r.event({ type: 'gates', run: { ok: false, durationMs: 1, results: [{ name: 'model', status: 'failed', exitCode: 1, durationMs: 1, output: 'secret line from a file' }] } });
		r.event({ type: 'error', message: 'The model provider refused the request.', fatal: true });
		await r.finish({ kind: 'error' });

		// The outbox is the kernel's, and nothing a module runs deletes an entity's only event.
		const { tenantId, scopeId } = studio.STUDIO_NODE;
		const db = new DatabaseSync(join(shim.dir, `${tenantId}__${scopeId}.sqlite`), { readOnly: true });
		try {
			const rows = db.prepare(`SELECT schema_version, payload FROM _substrat_outbox WHERE type = 'studio.turn-recorded'`).all() as {
				schema_version: number;
				payload: string;
			}[];
			expect(rows.map((row) => [row.schema_version, JSON.parse(row.payload)])).toEqual([
				[2, { id: expect.any(String), turnId: 'T1', tenantId: 'TEAM1', projectId: 'P1', outcome: 'error' }],
			]);
		} finally {
			db.close();
		}
	});
});
