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
import { MARKUP_SEED, dataSubjectId, platformActorId, type BuilderTurn } from '@substrat-run/contracts';
import type { AssistantStreamEvent } from '@substrat-run/contracts/assistant-stream';
import { manualClock, ulid } from '@substrat-run/kernel';
import { startStudio, stopStudio } from './studio-shim.js';

vi.mock('@substrat-run/adapter-cloudflare', () => import('./studio-shim.js'));

type RecordModule = typeof import('../src/record.js');
type RetentionModule = typeof import('../src/record-retention.js');
type StudioModule = typeof import('../src/studio.js');
type MeteringModule = typeof import('../src/metering.js');

const env = { SCOPE: {} } as unknown as import('../src/studio.js').StudioEnv;
const DAY = 86_400_000;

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

		await retention.markProjectRemoved(env, { projectId: 'P1', tenantId: 'TEAM1', threadIds: [a1] });

		clock.advance(30 * DAY - 1);
		expect(await retention.purgeRemovedRecords(env)).toEqual({ purged: [], pending: false });
		expect(await turnsOf('P1')).toEqual(['T3', 'T2', 'T1']);
		expect((await rec.readRecord(env, a1, 0)).events.length).toBeGreaterThan(0);

		clock.advance(1);
		expect(await retention.purgeRemovedRecords(env)).toEqual({ purged: ['P1'], pending: false });
		expect(await threadGone(a1)).toBe(true);
		expect(await threadGone(a2)).toBe(true);
		expect(await turnsOf('P1')).toEqual([]);
		// Another project's record is its own, and what a team was charged is the ledger's.
		expect(await turnsOf('P2')).toEqual(['T4']);
		expect((await rec.readRecord(env, other, 0)).events.length).toBeGreaterThan(0);
		const usage = await metering.studioUsage(env, MARKUP_SEED);
		expect(usage.byProject.find((p) => p.projectId === 'P1')).toMatchObject({ input: 100, output: 10 });

		// A repeat finds nothing to do.
		expect(await retention.purgeRemovedRecords(env)).toEqual({ purged: [], pending: false });
	});

	it('a pass is bounded: it deletes at most its share of threads and the next pass finishes', async () => {
		const threads = [await finished(null, 'T1'), await finished(null, 'T2'), await finished(null, 'T3')];
		await retention.markProjectRemoved(env, { projectId: 'P1', tenantId: 'TEAM1', threadIds: threads });
		clock.advance(30 * DAY);

		expect(await retention.purgeRemovedRecords(env, { calls: 1, threadsPerCall: 2 })).toEqual({ purged: [], pending: true });
		expect((await Promise.all(threads.map(threadGone))).filter(Boolean)).toHaveLength(2);
		// Nothing of the turn rows goes until every thread has.
		expect(await turnsOf('P1')).toHaveLength(3);

		expect(await retention.purgeRemovedRecords(env, { calls: 1, threadsPerCall: 2 })).toEqual({ purged: ['P1'], pending: false });
		expect(await turnsOf('P1')).toEqual([]);
		expect(retention.PURGE_DEFAULTS).toEqual({ calls: 20, threadsPerCall: 10 });
	});

	it('a repeated mark keeps the first removal date and adds the threads it names', async () => {
		const a1 = await finished(null, 'T1');
		await retention.markProjectRemoved(env, { projectId: 'P1', tenantId: 'TEAM1', threadIds: [] });
		clock.advance(10 * DAY);
		await retention.markProjectRemoved(env, { projectId: 'P1', tenantId: 'TEAM1', threadIds: [a1] });
		clock.advance(20 * DAY);
		expect(await retention.purgeRemovedRecords(env)).toEqual({ purged: ['P1'], pending: false });
		expect(await threadGone(a1)).toBe(true);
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
