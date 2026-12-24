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
 * the second time, so a pass that stopped is finished by the next. The usage ledger (metering)
 * is never touched: what a team was charged is the billing's, not the record's.
 *
 * **The sender.** The studio knows a person by their issuer's subject, which is not an id an
 * erasure takes. `studioSenderOf` turns it into one — the same id for the same subject, every
 * time, and nothing stored to map it back — so `shredSubject` on the studio node with that id
 * deletes the messages they sent. Messages recorded before this carry no sender, and none is
 * guessed for them. The studio attaches no files to a message (it sends text only), so
 * engine-assistant's `purgeAssistantSenderFiles`, which an erasure runs first where a message
 * lists files, has nothing to remove here; once the studio sends files, an erasure of a studio
 * sender runs it before `shredSubject`.
 */
import { studioScope, type StudioEnv } from './studio.js';
import type { MarkProjectRemovedInput, PurgedProject } from './turns.js';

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

/**
 * One bounded pass over what is due. `purged` names each project deleted whole; `pending` is
 * whether the pass stopped part-way through one, which the next pass goes on with.
 */
export async function purgeRemovedRecords(
	env: StudioEnv,
	bounds: { calls?: number; threadsPerCall?: number } = {},
): Promise<{ purged: string[]; pending: boolean }> {
	const { calls, threadsPerCall } = { ...PURGE_DEFAULTS, ...bounds };
	const owner = await studioScope(env);
	const purged: string[] = [];
	let pending = false;
	for (let i = 0; i < calls; i++) {
		const step = await owner.invoke<PurgedProject>('studio/purge-removed-project', { threads: threadsPerCall });
		if (step.projectId === null) break;
		pending = !step.done;
		if (step.done) purged.push(step.projectId);
	}
	return { purged, pending };
}
