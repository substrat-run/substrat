/**
 * How long the studio keeps what a project's conversations left behind (#4379), as the owner
 * decided: a removed project's record threads and its turn summaries are deleted 30 days after
 * the removal, and each message names its sender, so erasing that person reaches what they
 * wrote.
 *
 * **Removal.** A project's removal marks it in the studio scope (`markProjectRemoved`, called
 * from scope-workspace.ts's `deleteProject`) after its repositories and sandbox are gone and
 * before its entry is forgotten, with the record threads its chats point at. A mark that cannot
 * be written refuses the removal, which a repeat finishes; a repeated mark keeps the first date.
 * Nothing is deleted then: until `purgeAfter` the record reads as it did.
 *
 * **The purge.** `purgeRemovedRecords`, run by the worker's daily cron, deletes what is due:
 * the oldest due project first, at most `threadsPerCall` threads per call and `calls` calls per
 * pass, and a project's turn rows and mark once its last thread is gone. Every step is a no-op
 * the second time, so a pass that stopped is finished by the next.
 *
 * **A removal that stopped.** The mark is written before the project's entry is forgotten, so
 * a removal cut off between the two leaves a project that is marked and still listed, and a
 * GitHub project of it still usable. Nothing is deleted for such a project: before purging one,
 * the pass asks the agent that removed it whether it still lists it, and a turn started after
 * the removal shows it too (turns.ts). Either drops the mark (`studio.project-removal-kept`), and
 * a later removal marks it again with a new date. A project whose agent cannot answer, or whose
 * purge is refused, is skipped and logged, and the pass goes on with the next. The usage ledger (metering)
 * is never touched: what a team was charged is the billing's, not the record's.
 *
 * **The sender.** The studio knows a person by their issuer's subject, which is not an id an
 * erasure takes. `studioSenderOf` turns it into one — the same id for the same subject, every
 * time, and nothing stored to map it back — so `shredSubject` on the studio node with that id
 * deletes the messages they sent. It keys on the subject alone, which names one person only while
 * the studio signs people in at one issuer; a second issuer would need its name in the hash. It is
 * a pseudonym, not a secret: anyone holding a subject can compute it. Messages recorded before
 * this carry no sender, and none is
 * guessed for them. The studio attaches no files to a message (it sends text only), so
 * engine-assistant's `purgeAssistantSenderFiles`, which an erasure runs first where a message
 * lists files, has nothing to remove here; once the studio sends files, an erasure of a studio
 * sender runs it before `shredSubject`.
 */
import { studioScope, type StudioEnv } from './studio.js';
import { reasonOf } from './tenant-sign-in.js';
import { studioAgentName } from './scope-workspace.js';
import type { DueRemovedProject, MarkProjectRemovedInput, PurgedProject, UnmarkedTurnProject } from './turns.js';

/** One pass's bounds: `calls` purge calls, each deleting at most `threadsPerCall` threads. */
/**
 * A pass reads due projects `pageSize` at a time, at most `pages` pages, so projects it must skip
 * (a team whose scopes are refused) never hold up the ones behind them: up to 1,000 a pass.
 */
export const PURGE_DEFAULTS = { calls: 20, threadsPerCall: 10, pageSize: 100, pages: 10 } as const;

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * The data subject id the studio records a person's messages under: 26 Crockford characters
 * of a SHA-256 of their issuer subject, shaped as the ULID an erasure takes (the first
 * character below 8, as a ULID's is). Deterministic, so erasing a person needs only their
 * subject.
 */
export async function studioSenderOf(subject: string): Promise<string> {
	const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`studio-sender\n${subject}`)));
	let id = CROCKFORD[hash[0]! % 8]!;
	for (let i = 1; i < 26; i++) id += CROCKFORD[hash[i]! % 32]!;
	return id;
}

/** Mark a removed project's record for deletion once its retention is over. Throws when it cannot. */
export async function markProjectRemoved(env: StudioEnv, input: MarkProjectRemovedInput): Promise<void> {
	const owner = await studioScope(env);
	await owner.invoke('studio/mark-project-removed', input);
}

/** Whether the agent that removed a project still lists it. Throws when it cannot say. */
export type ProjectListing = (project: DueRemovedProject) => Promise<boolean>;

/** Whether one agent lists a project (agent.ts, `/internal/project-listed`). Throws when it cannot say. */
async function askListed(agent: DurableObjectStub, tenantId: string, projectId: string): Promise<boolean> {
	const url = `https://agent/internal/project-listed?id=${encodeURIComponent(projectId)}`;
	const res = await agent.fetch(new Request(url, { headers: { 'x-substrat-tenant': tenantId } }));
	if (!res.ok) throw new Error(`the agent answered ${res.status}`);
	const { listed } = (await res.json()) as { listed?: unknown };
	if (typeof listed !== 'boolean') throw new Error('the agent did not say whether it lists the project');
	return listed;
}


export interface PurgePass {
	/** Projects whose record is deleted whole. */
	purged: string[];
	/** Projects found still in use, whose mark was dropped and nothing deleted. */
	kept: string[];
	/** Projects that could not be judged or purged this pass; the next pass tries again. */
	skipped: { projectId: string; reason: string }[];
	/** Whether the pass ran out of calls with work left. */
	pending: boolean;
}

/**
 * One bounded pass over what is due: each due project, oldest first, is asked about, then kept or
 * purged. At most `calls` calls are spent on keeping and purging, and a project that cannot be
 * judged never holds up the ones behind it: a skip costs no call, and the pass reads on, a page at a
 * time (at most `pages`), past the projects it skipped.
 */
export async function purgeRemovedRecords(
	env: StudioEnv,
	listed: ProjectListing,
	bounds: { calls?: number; threadsPerCall?: number; pageSize?: number; pages?: number } = {},
): Promise<PurgePass> {
	const { calls, threadsPerCall, pageSize: limit, pages } = { ...PURGE_DEFAULTS, ...bounds };
	const owner = await studioScope(env);
	const pass: PurgePass = { purged: [], kept: [], skipped: [], pending: false };
	let left = calls;
	let after: { purgeAfter: string; projectId: string } | undefined;
	reading: for (let read = 0; ; read += 1) {
		if (read === pages) {
			pass.pending = true;
			break;
		}
		const { projects } = await owner.invoke<{ projects: DueRemovedProject[] }>('studio/due-removed-projects', { limit, ...(after ? { after } : {}) });
		for (const project of projects) {
			if (left === 0) {
				pass.pending = true;
				break reading;
			}
			const { projectId } = project;
			try {
				if (await listed(project)) {
					left -= 1;
					if ((await owner.invoke<{ kept: boolean }>('studio/keep-removed-project', { projectId, reason: 'listed' })).kept) pass.kept.push(projectId);
					continue;
				}
				for (;;) {
					left -= 1;
					const step = await owner.invoke<PurgedProject>('studio/purge-removed-project', { projectId, threads: threadsPerCall });
					if (step.kept) pass.kept.push(projectId);
					else if (step.projectId !== null && step.done) pass.purged.push(projectId);
					if (step.done) break;
					if (left === 0) {
						pass.pending = true;
						break reading;
					}
				}
			} catch (e) {
				// A skip costs no call: the next page is read past it, so it never holds up the rest.
				pass.skipped.push({ projectId, reason: reasonOf(e) });
			}
		}
		if (projects.length < limit || left === 0) break;
		const last = projects[projects.length - 1]!;
		after = { purgeAfter: last.purgeAfter, projectId: last.projectId };
	}
	return pass;
}

/**
 * #4379's one-off backfill, approved by the owner on 2026-12-24, for the projects removed before
 * removals were marked: they left turn rows and record threads behind and no mark, so nothing
 * would ever delete them. A project that ran a turn and that no agent of its team lists any more
 * was removed. The studio does not know which agents a team has: its own (`studioAgentName`), and
 * one per scope an app let people build for (D-94), whose turn rows name the team alone. The control
 * plane knows those scopes and passes them (`scopeIds`); without them a project is not judged.
 *
 * - A dry run (the default the control plane's door gives) lists and changes nothing.
 * - A run marks each removed project through `studio/mark-project-removed`, which dates the removal
 *   now: its 30 days count from the run, never from when it was removed. The mark names the team's
 *   agent, which the purge asks again before it deletes anything.
 * - A project an agent still lists, or one any agent cannot answer for, is never listed as removed.
 * - Running it again adds nothing: a marked project is no longer a candidate, and one marked between
 *   the page and the run is counted `already`.
 *
 * What it answers names projects and teams by id, and counts. Nothing of a project's record.
 */
export interface BackfillAgents {
	/** Whether the agent of that name lists the project. Throws when it cannot say. */
	listed(agentName: string, tenantId: string, projectId: string): Promise<boolean>;
	/** The agent's Durable Object id, which the mark keeps for the purge to ask. */
	idOf(agentName: string): string;
	/** Whether the agent of that Durable Object id lists the project. Throws when it cannot say. */
	listedById(agentId: string, tenantId: string, projectId: string): Promise<boolean>;
}

export function backfillAgents(agents: DurableObjectNamespace): BackfillAgents {
	return {
		listed: (name, tenantId, projectId) => askListed(agents.get(agents.idFromName(name)), tenantId, projectId),
		idOf: (name) => agents.idFromName(name).toString(),
		listedById: (agentId, tenantId, projectId) => askListed(agents.get(agents.idFromString(agentId)), tenantId, projectId),
	};
}

/** A team's scopes with a studio admission on record, from the control plane. Throws when it cannot say. */
export type AdmittedScopes = (tenantId: string) => Promise<string[]>;

/**
 * What the daily purge asks before it deletes a project (#4379 review): every place the backfill asks.
 * That is the agent the mark names, the team's own agent, and the agent of every scope of the team with
 * a studio admission on record, read again now. One that lists the project keeps it. One that cannot
 * answer, or a control plane that cannot name the scopes, throws, so the pass skips the project, deletes
 * nothing and asks again the next day.
 */
export function everyAgentListing(agents: BackfillAgents, scopesOf: AdmittedScopes): ProjectListing {
	// One ask a team a pass, a refusal included: a team whose scopes cannot be read costs the pass one
	// call, however many of its projects are due.
	const scopesByTeam = new Map<string, Promise<string[]>>();
	return async ({ agentId, tenantId, projectId }) => {
		// The scopes first: a team they are refused for is skipped before any agent is asked.
		if (!scopesByTeam.has(tenantId)) scopesByTeam.set(tenantId, scopesOf(tenantId));
		const scopes = await scopesByTeam.get(tenantId)!;
		if (await agents.listedById(agentId, tenantId, projectId)) return true;
		for (const name of [studioAgentName(tenantId), ...scopes.map((s) => studioAgentName(tenantId, s))]) {
			if (await agents.listed(name, tenantId, projectId)) return true;
		}
		return false;
	};
}

/**
 * The way back for a project marked by mistake (#4379 review): staff drop its mark before the purge,
 * deleting nothing. `studio.project-removal-kept` records it with the reason `staff`. The project is then
 * a candidate of the backfill again, so a later backfill run may mark it again if no agent lists it.
 */
export async function dropRemovalMark(env: StudioEnv, projectId: string): Promise<{ dropped: boolean; tenantId: string | null }> {
	const owner = await studioScope(env);
	const { kept, tenantId } = await owner.invoke<{ kept: boolean; tenantId?: string }>('studio/keep-removed-project', { projectId, reason: 'staff' });
	return { dropped: kept, tenantId: tenantId ?? null };
}

/** At most this many projects are judged in one call, and asked about per team. */
export const BACKFILL_PAGE_MAX = 20;
export const BACKFILL_SCOPES_MAX = 20;

export interface BackfillCandidates {
	/** `tenantId` is null when the project's turn rows name more than one team: it is never judged. */
	projects: Omit<UnmarkedTurnProject, 'marked'>[];
	/** The last id of a full page, to pass as `after`; null at the end. */
	nextCursor: string | null;
}

/** One page of the projects that ran a turn and carry no removal mark, by id. */
export async function backfillCandidates(env: StudioEnv, page: { after?: string; limit?: number }): Promise<BackfillCandidates> {
	const limit = Math.min(page.limit ?? BACKFILL_PAGE_MAX, BACKFILL_PAGE_MAX);
	const owner = await studioScope(env);
	const { projects } = await owner.invoke<{ projects: UnmarkedTurnProject[] }>('studio/unmarked-turn-projects', {
		limit,
		...(page.after ? { after: page.after } : {}),
	});
	return {
		projects: projects.map(({ projectId, tenantId }) => ({ projectId, tenantId })),
		nextCursor: projects.length === limit ? projects.at(-1)!.projectId : null,
	};
}

export interface BackfillProject {
	projectId: string;
	tenantId: string;
	/** The team's scopes an app let people build for, or null when the control plane could not say. */
	scopeIds: string[] | null;
}

export interface RecordBackfill {
	dryRun: boolean;
	/** No agent lists them: marked now, or, in a dry run, what a run would mark. */
	removed: { projectId: string; tenantId: string; purgeAfter?: string }[];
	/** Not judged, so never listed as removed; the reason names what could not be read. */
	unreadable: { projectId: string; tenantId: string; reason: string }[];
	/** Marked already, by an earlier run or a removal: named so a run cut short leaves none unnamed. */
	already: { projectId: string; tenantId: string }[];
	counts: { judged: number; removed: number; listed: number; unreadable: number; already: number };
}

const NO_SCOPES = 'the control plane could not say which scopes of the team have a studio workspace';

/** Judge each named project, and mark the removed ones unless `dryRun`. */
export async function backfillRemovedProjects(
	env: StudioEnv,
	agents: BackfillAgents,
	input: { dryRun: boolean; projects: BackfillProject[] },
): Promise<RecordBackfill> {
	const projects = input.projects.slice(0, BACKFILL_PAGE_MAX);
	const out: RecordBackfill = { dryRun: input.dryRun, removed: [], unreadable: [], already: [], counts: { judged: projects.length, removed: 0, listed: 0, unreadable: 0, already: 0 } };
	if (projects.length === 0) return out;
	const owner = await studioScope(env);
	// Read again now: a project marked since the page was read is `already`, and the team is the turn rows', not the caller's.
	const { projects: current } = await owner.invoke<{ projects: UnmarkedTurnProject[] }>('studio/unmarked-turn-projects', {
		projectIds: [...new Set(projects.map((p) => p.projectId))],
	});
	const turned = new Map(current.map((p) => [p.projectId, p]));
	const unreadable = (p: BackfillProject, reason: string) => {
		out.unreadable.push({ projectId: p.projectId, tenantId: p.tenantId, reason });
		out.counts.unreadable += 1;
	};
	for (const p of projects) {
		const rows = turned.get(p.projectId);
		if (!rows) {
			unreadable(p, 'no turn row names this project');
			continue;
		}
		if (rows.marked) {
			out.already.push({ projectId: p.projectId, tenantId: p.tenantId });
			out.counts.already += 1;
			continue;
		}
		if (rows.tenantId !== p.tenantId) {
			unreadable(p, 'the turn rows do not name this team alone');
			continue;
		}
		if (p.scopeIds === null || p.scopeIds.length > BACKFILL_SCOPES_MAX) {
			unreadable(p, p.scopeIds === null ? NO_SCOPES : `the team has more than ${BACKFILL_SCOPES_MAX} scopes with a studio workspace`);
			continue;
		}
		const names = [studioAgentName(p.tenantId), ...p.scopeIds.map((s) => studioAgentName(p.tenantId, s))];
		let listed = false;
		try {
			for (const name of names) {
				if (await agents.listed(name, p.tenantId, p.projectId)) {
					listed = true;
					break;
				}
			}
		} catch (e) {
			unreadable(p, reasonOf(e));
			continue;
		}
		if (listed) {
			out.counts.listed += 1;
			continue;
		}
		if (input.dryRun) {
			out.removed.push({ projectId: p.projectId, tenantId: p.tenantId });
			out.counts.removed += 1;
			continue;
		}
		// Each mark on its own: one that fails is reported and the page goes on, so the answer, and the
		// audit row the control plane writes from it, names every mark this run made. A mark written
		// whose answer was lost is named by the row the control plane writes before it asks.
		let purgeAfter: string;
		try {
			({ purgeAfter } = await owner.invoke<{ purgeAfter: string }>('studio/mark-project-removed', {
				projectId: p.projectId,
				tenantId: p.tenantId,
				agentId: agents.idOf(studioAgentName(p.tenantId)),
				threadIds: [],
			}));
		} catch (e) {
			unreadable(p, `the mark could not be written: ${reasonOf(e)}`);
			continue;
		}
		out.removed.push({ projectId: p.projectId, tenantId: p.tenantId, purgeAfter });
		out.counts.removed += 1;
	}
	return out;
}
