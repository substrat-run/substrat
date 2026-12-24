/**
 * The one-off backfill of projects removed before removals were marked (#4379), over the REAL
 * studio scope. A project that ran a turn and that no agent of its team lists any more (the team's
 * own, and the agent of each scope an app let people build for) is listed as removed; a dry run
 * changes nothing; a run marks it as removed now, so its 30 days count from the run; a project an
 * agent still lists, or whose state cannot be read, is never listed; a second run adds nothing.
 * Only the Cloudflare adapter class is shimmed (studio-shim.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { manualClock } from '@substrat-run/kernel';
import { startStudio, stopStudio } from './studio-shim.js';

vi.mock('@substrat-run/adapter-cloudflare', () => import('./studio-shim.js'));

type RecordModule = typeof import('../src/record.js');
type RetentionModule = typeof import('../src/record-retention.js');

const env = { SCOPE: {} } as unknown as import('../src/studio.js').StudioEnv;
const DAY = 86_400_000;

describe('the backfill of projects removed before their removal was marked', () => {
	let rec: RecordModule;
	let retention: RetentionModule;
	let clock: ReturnType<typeof manualClock>;

	beforeEach(async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		asked.length = 0;
		clock = manualClock('2030-03-01T00:00:00.000Z');
		startStudio({ clock: clock.read });
		vi.resetModules();
		rec = await import('../src/record.js');
		retention = await import('../src/record-retention.js');
	});

	afterEach(() => {
		stopStudio();
		vi.useRealTimers();
	});

	const finished = async (projectId: string, tenantId: string, turnId: string) => {
		const r = (await rec.TurnRecord.open(env, {
			threadId: null, title: 'App', projectId, tenantId, turnId, message: 'Build it', actor: null, model: 'anthropic:claude-opus-5',
		}))!;
		await r.finish({ kind: 'done' });
		return r.threadId;
	};
	const threadGone = async (threadId: string) =>
		rec.readRecord(env, threadId, 0).then(() => false, (e: { code?: string }) => e.code === 'not_found');

	/**
	 * The agents of the world below: TEAM1's own lists P2, the agent of its scope S1 lists P3, the
	 * agent of its scope S2 cannot answer. Each ask is counted, so a test can say none was made.
	 */
	const asked: string[] = [];
	const agents: import('../src/record-retention.js').BackfillAgents = {
		async listed(agentName, tenantId, projectId) {
			asked.push(`${agentName} ${projectId}`);
			if (agentName === 'scope:TEAM1:S2') throw new Error('the agent answered 500');
			return (agentName === 'TEAM1' && projectId === 'P2') || (agentName === 'scope:TEAM1:S1' && projectId === 'P3');
		},
		idOf: (agentName) => `id-of-${agentName}`,
		async listedById(agentId, tenantId, projectId) {
			return this.listed(agentId.replace(/^id-of-/, ''), tenantId, projectId);
		},
	};

	it('lists only a project no agent lists, marks it only when told, dated from the run, and adds nothing the second time', async () => {
		const p1 = await finished('P1', 'TEAM1', 'T1');
		await finished('P2', 'TEAM1', 'T2');
		await finished('P3', 'TEAM1', 'T3');
		await finished('P4', 'TEAM2', 'T4');
		await finished('P5', 'TEAM3', 'T5');
		await finished('P6', 'TEAM1', 'T6');
		// P6 was removed after marking shipped: it is not a candidate.
		await retention.markProjectRemoved(env, { projectId: 'P6', tenantId: 'TEAM1', agentId: 'id-of-TEAM1', threadIds: [] });

		// The candidates: projects with turn rows and no mark, by id, paged.
		const first = await retention.backfillCandidates(env, { limit: 3 });
		expect(first).toEqual({
			projects: [{ projectId: 'P1', tenantId: 'TEAM1' }, { projectId: 'P2', tenantId: 'TEAM1' }, { projectId: 'P3', tenantId: 'TEAM1' }],
			nextCursor: 'P3',
		});
		expect(await retention.backfillCandidates(env, { after: 'P3', limit: 3 })).toEqual({
			projects: [{ projectId: 'P4', tenantId: 'TEAM2' }, { projectId: 'P5', tenantId: 'TEAM3' }],
			nextCursor: null,
		});

		// Removed long before the run: the 30 days must count from the run, not from then.
		clock.advance(100 * DAY);
		const projects = [
			{ projectId: 'P1', tenantId: 'TEAM1', scopeIds: ['S1'] },
			{ projectId: 'P2', tenantId: 'TEAM1', scopeIds: ['S1'] },
			{ projectId: 'P3', tenantId: 'TEAM1', scopeIds: ['S1'] },
			// TEAM2's scope agent cannot answer, so P4 cannot be judged.
			{ projectId: 'P4', tenantId: 'TEAM2', scopeIds: [] },
			// The control plane could not say which scopes TEAM3 has: unreadable, and no agent is asked.
			{ projectId: 'P5', tenantId: 'TEAM3', scopeIds: null },
		];
		const failing: typeof agents = { ...agents, listed: (name, t, p) => (t === 'TEAM2' ? Promise.reject(new Error('the agent answered 500')) : agents.listed(name, t, p)) };

		const dry = await retention.backfillRemovedProjects(env, failing, { dryRun: true, projects });
		expect(dry).toEqual({
			dryRun: true,
			removed: [{ projectId: 'P1', tenantId: 'TEAM1' }],
			unreadable: [
				{ projectId: 'P4', tenantId: 'TEAM2', reason: 'the agent answered 500' },
				{ projectId: 'P5', tenantId: 'TEAM3', reason: "the control plane could not say which scopes of the team have a studio workspace" },
			],
			already: [],
			counts: { judged: 5, removed: 1, listed: 2, unreadable: 2, already: 0 },
		});
		expect(asked.some((a) => a.endsWith(' P5'))).toBe(false);
		// A dry run changes nothing: P1 is still a candidate.
		expect((await retention.backfillCandidates(env, {})).projects.map((p) => p.projectId)).toEqual(['P1', 'P2', 'P3', 'P4', 'P5']);

		const run = await retention.backfillRemovedProjects(env, failing, { dryRun: false, projects });
		expect(run).toEqual({ ...dry, dryRun: false, removed: [{ projectId: 'P1', tenantId: 'TEAM1', purgeAfter: '2030-07-09T00:00:00.000Z' }] });
		expect((await retention.backfillCandidates(env, {})).projects.map((p) => p.projectId)).toEqual(['P2', 'P3', 'P4', 'P5']);

		// A second run adds nothing: P1 is already marked, and keeps the date of the first run.
		const again = await retention.backfillRemovedProjects(env, failing, { dryRun: false, projects: [projects[0]!] });
		expect(again).toEqual({ dryRun: false, removed: [], unreadable: [], already: [{ projectId: 'P1', tenantId: 'TEAM1' }], counts: { judged: 1, removed: 0, listed: 0, unreadable: 0, already: 1 } });

		// The mark names the team's agent, which the purge asks again; 30 days from the run, not before.
		clock.advance(30 * DAY - 1);
		const asks = (name: string) => async (p: { agentId: string }) => (expect(p.agentId).toBe(name), false);
		// P6, marked when it was removed long ago, is due; P1, marked by the run, is not yet.
		expect((await retention.purgeRemovedRecords(env, asks('id-of-TEAM1'))).purged).toEqual(['P6']);
		clock.advance(1);
		expect((await retention.purgeRemovedRecords(env, asks('id-of-TEAM1'))).purged).toEqual(['P1']);
		expect(await threadGone(p1)).toBe(true);
	});

	it('refuses to judge a project whose turn rows name another team, or more than one', async () => {
		await finished('P1', 'TEAM1', 'T1');
		await finished('P1', 'TEAM9', 'T2');
		await finished('P2', 'TEAM1', 'T3');
		expect((await retention.backfillCandidates(env, {})).projects).toEqual([{ projectId: 'P1', tenantId: null }, { projectId: 'P2', tenantId: 'TEAM1' }]);
		const out = await retention.backfillRemovedProjects(env, agents, {
			dryRun: false,
			projects: [{ projectId: 'P1', tenantId: 'TEAM1', scopeIds: [] }, { projectId: 'P2', tenantId: 'TEAM2', scopeIds: [] }, { projectId: 'P7', tenantId: 'TEAM1', scopeIds: [] }],
		});
		expect(out.removed).toEqual([]);
		expect(out.unreadable).toEqual([
			{ projectId: 'P1', tenantId: 'TEAM1', reason: 'the turn rows do not name this team alone' },
			{ projectId: 'P2', tenantId: 'TEAM2', reason: 'the turn rows do not name this team alone' },
			{ projectId: 'P7', tenantId: 'TEAM1', reason: 'no turn row names this project' },
		]);
		expect(asked).toEqual([]);
	});

	it('a mark that fails halfway through a page is reported, the page goes on, and the repeat names the marks made by id', async () => {
		await finished('P1', 'TEAM1', 'T1');
		await finished('P2', 'TEAM2', 'T2');
		await finished('P3', 'TEAM3', 'T3');
		const projects = ['P1', 'P2', 'P3'].map((projectId, i) => ({ projectId, tenantId: `TEAM${i + 1}`, scopeIds: [] }));
		// The second mark fails: P1 is marked before it, P3 after it.
		const halfway: typeof agents = { ...agents, idOf: (name) => (name === 'TEAM2' ? (() => { throw new Error('the scope answered 500'); })() : agents.idOf(name)) };

		const run = await retention.backfillRemovedProjects(env, halfway, { dryRun: false, projects });
		expect(run).toEqual({
			dryRun: false,
			removed: [
				{ projectId: 'P1', tenantId: 'TEAM1', purgeAfter: '2030-03-31T00:00:00.000Z' },
				{ projectId: 'P3', tenantId: 'TEAM3', purgeAfter: '2030-03-31T00:00:00.000Z' },
			],
			unreadable: [{ projectId: 'P2', tenantId: 'TEAM2', reason: 'the mark could not be written: the scope answered 500' }],
			already: [],
			counts: { judged: 3, removed: 2, listed: 0, unreadable: 1, already: 0 },
		});

		const again = await retention.backfillRemovedProjects(env, agents, { dryRun: false, projects });
		expect(again.already).toEqual([{ projectId: 'P1', tenantId: 'TEAM1' }, { projectId: 'P3', tenantId: 'TEAM3' }]);
		expect(again.removed).toEqual([{ projectId: 'P2', tenantId: 'TEAM2', purgeAfter: '2030-03-31T00:00:00.000Z' }]);
	});

	/** P1 of TEAM1, marked by a backfill run and due 30 days later. */
	const markedAndDue = async () => {
		const thread = await finished('P1', 'TEAM1', 'T1');
		const run = await retention.backfillRemovedProjects(env, agents, { dryRun: false, projects: [{ projectId: 'P1', tenantId: 'TEAM1', scopeIds: [] }] });
		expect(run.removed).toHaveLength(1);
		clock.advance(30 * DAY);
		return thread;
	};

	it('staff drop a mark made by mistake: nothing is deleted, and the project is a candidate again', async () => {
		const thread = await markedAndDue();
		expect(await retention.dropRemovalMark(env, 'P1')).toEqual({ dropped: true, tenantId: 'TEAM1' });
		expect(await retention.dropRemovalMark(env, 'P1')).toEqual({ dropped: false, tenantId: null });
		expect(await retention.purgeRemovedRecords(env, async () => false)).toEqual({ purged: [], kept: [], skipped: [], pending: false });
		expect(await threadGone(thread)).toBe(false);
		expect((await retention.backfillCandidates(env, {})).projects).toEqual([{ projectId: 'P1', tenantId: 'TEAM1' }]);
	});

	it('the purge asks the mark\'s agent, the team\'s and every admitted scope\'s again, and deletes only when none lists it and all answer', async () => {
		const thread = await markedAndDue();
		// A scope the backfill was not told of, whose workspace holds P1: kept, nothing deleted.
		const scopeHoldsP1: typeof agents = { ...agents, listed: async (name, t, p) => name === 'scope:TEAM1:S9' || agents.listed(name, t, p) };
		expect((await retention.purgeRemovedRecords(env, retention.everyAgentListing(scopeHoldsP1, async () => ['S9']))).kept).toEqual(['P1']);
		expect(await threadGone(thread)).toBe(false);
		expect((await retention.backfillCandidates(env, {})).projects).toEqual([{ projectId: 'P1', tenantId: 'TEAM1' }]);
	});

	it("the purge reads on past more refused projects than one page holds, asking a refused team's scopes once and no agent of it", async () => {
		// Three due projects of a team whose scopes are refused fill more than a page of two; TEAM1's P4 is behind them.
		const p4 = await finished('P4', 'TEAM1', 'T4');
		for (const [projectId, tenantId] of [['P1', 'TEAMX'], ['P2', 'TEAMX'], ['P3', 'TEAMX'], ['P4', 'TEAM1']] as const) {
			await retention.markProjectRemoved(env, { projectId, tenantId, agentId: `id-of-${tenantId}`, threadIds: [] });
		}
		clock.advance(30 * DAY);
		const scopesAsked: string[] = [];
		const listing = retention.everyAgentListing(agents, async (tenantId) => {
			scopesAsked.push(tenantId);
			if (tenantId === 'TEAMX') throw new Error('the team has more than 100 scopes with a studio workspace');
			return [];
		});
		const pass = await retention.purgeRemovedRecords(env, listing, { pageSize: 2 });
		expect(pass.skipped.map((s) => s.projectId)).toEqual(['P1', 'P2', 'P3']);
		expect(pass.purged).toEqual(['P4']);
		expect(scopesAsked).toEqual(['TEAMX', 'TEAM1']);
		expect(asked.filter((a) => a.includes('TEAMX'))).toEqual([]);
		expect(await threadGone(p4)).toBe(true);
		// Bounded: a pass reads at most `pages` pages, and says it left work behind.
		expect(await retention.purgeRemovedRecords(env, listing, { pageSize: 2, pages: 1 })).toMatchObject({ purged: [], pending: true });
	});

	it('the purge skips, deleting nothing, a project whose scopes or any agent cannot be read, and deletes it once all answer', async () => {
		const thread = await markedAndDue();
		const noScopes = retention.everyAgentListing(agents, async () => Promise.reject(new Error('the control plane answered 502')));
		expect(await retention.purgeRemovedRecords(env, noScopes)).toEqual({ purged: [], kept: [], skipped: [{ projectId: 'P1', reason: 'the control plane answered 502' }], pending: false });
		const downScope = retention.everyAgentListing(agents, async () => ['S2']);
		expect((await retention.purgeRemovedRecords(env, downScope)).skipped).toEqual([{ projectId: 'P1', reason: 'the agent answered 500' }]);
		expect(await threadGone(thread)).toBe(false);
		asked.length = 0;
		expect((await retention.purgeRemovedRecords(env, retention.everyAgentListing(agents, async () => ['S1']))).purged).toEqual(['P1']);
		expect(asked).toEqual(['TEAM1 P1', 'TEAM1 P1', 'scope:TEAM1:S1 P1']);
		expect(await threadGone(thread)).toBe(true);
	});
});
