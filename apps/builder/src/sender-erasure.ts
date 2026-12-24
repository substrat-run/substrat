/**
 * Erasing one person's messages from the studio's record, at staff's request (#4379).
 *
 * Staff name the person by their subject at the studio's issuer. The record knows them only by
 * the sender id derived from it (`studioSenderOf`), so that is what is matched, and the subject
 * itself is never stored or logged.
 *
 * **A dry run first.** Without `apply`, it counts the person's messages per project and changes
 * nothing. A thread no turn row names is counted under no project (`projectId: null`).
 *
 * **The erasure.** With `apply`, it erases their messages a bounded share at a time: at most
 * `calls` calls of at most `threadsPerCall` threads, each call one transaction. `more` says some
 * are left; running it again goes on, and a run that finds nothing erases nothing. So it is
 * repeatable and safe to stop anywhere.
 *
 * **What it reaches, and what it does not.**
 * - Their messages (`user-message` rows with their sender id), through engine-assistant's
 *   in-scope erasure: the same rows the kernel's erasure of that sender deletes. The kernel's
 *   `shredSubject` cannot run on the studio's host, which has no control plane.
 * - Not the answers written to them, the turn's steps, or anything else in the thread: those are
 *   the record's, as they are under the kernel's erasure of a sender.
 * - Not the messages from before senders were recorded: no sender is stored on them, so they are
 *   counted as `unattributed`, studio-wide, and never guessed to be anyone's. Each turn of that
 *   time also left a `turn-context` step naming the sender's subject; it stays, and goes with its
 *   project's record when the project is removed.
 * - Not files: the studio sends text only. A message listing one is refused by the engine
 *   (`sender_has_files`), and nothing in that call is erased.
 * - Not the turn rows or the usage ledger, which never held their words: amounts stay.
 * - Not the team agent's chat history (role and text, no sender, the last 24 kept for the model)
 *   or a Durable Object's point-in-time recovery, which ages out on its own.
 *
 * **Audit.** Each call that erases something leaves `studio.sender-erased` in the scope's outbox:
 * the run's id, the staff actor who asked, how many threads and messages, and whether it is done.
 * It names nobody erased. Every call, the dry run included, writes one log line of the same.
 */
import { ulid } from '@substrat-run/kernel';
import { studioScope, type StudioEnv } from './studio.js';
import { studioSenderOf } from './record-retention.js';
import type { ErasedSenderThreads, SenderFootprint } from './turns.js';

export { studioSenderOf };

/** One run's bounds: `calls` erase calls of at most `threadsPerCall` threads; a dry run reads at most `pages` pages. */
export const ERASURE_DEFAULTS = { calls: 20, threadsPerCall: 10, pages: 40 } as const;

export interface SenderErasureRequest {
	/** The person's subject at the studio's issuer. */
	subject: string;
	apply: boolean;
	/** The staff actor who asked. Required to erase. */
	requestedBy?: string;
}

export interface ErasureProject {
	projectId: string | null;
	tenantId: string | null;
	threads: number;
	messages: number;
}

export interface SenderErasure {
	dryRun: boolean;
	/** The run's id, as its audit events carry it; null for a dry run. */
	runId: string | null;
	/** A dry run: what would be erased. An erasure: what this run erased. Per project. */
	projects: ErasureProject[];
	/** Messages in the record with no sender: nobody can be named for them. */
	unattributed: number;
	erased: { threads: number; messages: number };
	/** Whether some of their messages are left beyond this run's bounds. */
	more: boolean;
}

/** Per project, in the order projects were first met, with the unknown project last. */
function byProject(threads: { projectId: string | null; tenantId: string | null; messages: number }[]): ErasureProject[] {
	const at = new Map<string | null, ErasureProject>();
	for (const t of threads) {
		const p = at.get(t.projectId) ?? { projectId: t.projectId, tenantId: t.tenantId, threads: 0, messages: 0 };
		p.threads += 1;
		p.messages += t.messages;
		at.set(t.projectId, p);
	}
	return [...at.values()].sort((a, b) => (a.projectId === null ? 1 : b.projectId === null ? -1 : 0));
}

export async function eraseStudioSender(
	env: StudioEnv,
	request: SenderErasureRequest,
	bounds: Partial<Record<keyof typeof ERASURE_DEFAULTS, number>> = {},
): Promise<SenderErasure> {
	const { calls, threadsPerCall, pages } = { ...ERASURE_DEFAULTS, ...bounds };
	if (typeof request.subject !== 'string' || !request.subject.length || request.subject.length > 512) {
		throw new TypeError('subject: the person is named by their subject at the issuer');
	}
	if (request.apply && !request.requestedBy) throw new TypeError('requestedBy: an erasure names the staff actor who asked');
	const sender = await studioSenderOf(request.subject);
	const owner = await studioScope(env);
	const first = await owner.invoke<SenderFootprint>('studio/sender-footprint', { sender, limit: 1 });
	const unattributed = first.unattributed ?? 0;

	if (!request.apply) {
		const found: SenderFootprint['threads'] = [];
		let after: string | null = null;
		let more = false;
		for (let n = 0; ; n++) {
			if (n === pages) {
				more = true;
				break;
			}
			const page: SenderFootprint = await owner.invoke<SenderFootprint>('studio/sender-footprint', { sender, ...(after ? { after } : {}) });
			found.push(...page.threads);
			if (page.next === null) break;
			after = page.next;
		}
		return { dryRun: true, runId: null, projects: byProject(found), unattributed, erased: { threads: 0, messages: 0 }, more };
	}

	const runId = ulid();
	const erased: ErasedSenderThreads['threads'] = [];
	let done = first.threads.length === 0;
	for (let n = 0; n < calls && !done; n++) {
		const step = await owner.invoke<ErasedSenderThreads>('studio/erase-sender', {
			sender,
			requestedBy: request.requestedBy,
			runId,
			threads: threadsPerCall,
		});
		erased.push(...step.threads);
		done = step.done;
	}
	return {
		dryRun: false,
		runId,
		projects: byProject(erased),
		unattributed,
		erased: { threads: erased.length, messages: erased.reduce((n, t) => n + t.messages, 0) },
		more: !done,
	};
}
