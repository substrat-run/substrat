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
import type { DueRemovedProject, MarkProjectRemovedInput, PurgedProject } from './turns.js';

/** One pass's bounds: `calls` purge calls, each deleting at most `threadsPerCall` threads. */
export const PURGE_DEFAULTS = { calls: 20, threadsPerCall: 10 } as const;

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

/** Ask the agent by its Durable Object id, as the mark names it (agent.ts, `/internal/project-listed`). */
export function agentListing(agents: DurableObjectNamespace): ProjectListing {
	return async ({ agentId, tenantId, projectId }) => {
		const url = `https://agent/internal/project-listed?id=${encodeURIComponent(projectId)}`;
		const res = await agents.get(agents.idFromString(agentId)).fetch(new Request(url, { headers: { 'x-substrat-tenant': tenantId } }));
		if (!res.ok) throw new Error(`the agent answered ${res.status}`);
		const { listed } = (await res.json()) as { listed?: unknown };
		if (typeof listed !== 'boolean') throw new Error('the agent did not say whether it lists the project');
		return listed;
	};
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
 * judged never holds up the ones behind it.
 */
export async function purgeRemovedRecords(
	env: StudioEnv,
	listed: ProjectListing,
	bounds: { calls?: number; threadsPerCall?: number } = {},
): Promise<PurgePass> {
	const { calls, threadsPerCall } = { ...PURGE_DEFAULTS, ...bounds };
	const owner = await studioScope(env);
	const { projects } = await owner.invoke<{ projects: DueRemovedProject[] }>('studio/due-removed-projects', { limit: Math.min(calls, 100) });
	const pass: PurgePass = { purged: [], kept: [], skipped: [], pending: false };
	let left = calls;
	for (const project of projects) {
		if (left === 0) {
			pass.pending = true;
			break;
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
					break;
				}
			}
		} catch (e) {
			pass.skipped.push({ projectId, reason: reasonOf(e) });
		}
	}
	return pass;
}
