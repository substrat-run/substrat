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
 * - The team agents' copies (history-erasure.ts): each chat's history, kept whole and served by
 *   `GET /api/history`, and an automatic chat title cut from their first message. Their entries'
 *   words are replaced, their automatic titles reset; a title a person typed stays. The pass visits
 *   every agent the studio scope noted (`studio/note-agent`, as a turn names a sender) and each
 *   team's own agent a turn row names, a bounded number per run (`agentsNext` goes on). An agent
 *   mid-turn refuses the erasure until the turn ends, and the run says `more`. Entries and titles
 *   written before senders were recorded are counted as unattributed, never guessed.
 * - Not a Durable Object's point-in-time recovery, which ages out on its own.
 *
 * **Audit.** The control plane writes one admin-log row per run (`eraseBuilderSender`), counts
 * only. In the studio scope, each call that erases something leaves `studio.sender-erased` in the scope's outbox:
 * the run's id, the staff actor who asked, how many threads and messages, and whether it is done.
 * It names nobody erased. Every call, the dry run included, writes one log line of the same.
 */
import { ulid } from '@substrat-run/kernel';
import { studioScope, type StudioEnv } from './studio.js';
import { studioSenderOf } from './record-retention.js';
import type { ErasedSenderThreads, SenderFootprint } from './turns.js';

/** What one team agent holds of a sender (agent.ts `/internal/sender-erasure`). */
export interface AgentErasure {
	projects: { projectId: string; entries: number; titles: number }[];
	unattributedEntries: number;
	unattributedTitles: number;
}

/** One agent to visit: by its Durable Object id when noted, else by the team it is named for. */
export interface AgentTarget {
	tenantId: string;
	agentId?: string;
}

/** How the pass reaches team agents. `key` is the Durable Object id, so one agent is visited once. */
export interface AgentDoors {
	key(target: AgentTarget): string;
	call(target: AgentTarget, body: { sender: string; apply: boolean }): Promise<AgentErasure | 'busy'>;
}

/** The worker's doors, over the agent namespace (a team agent is named by its team, worker.ts). */
export function agentDoors(agents: DurableObjectNamespace): AgentDoors {
	const idOf = (t: AgentTarget) => (t.agentId ? agents.idFromString(t.agentId) : agents.idFromName(t.tenantId));
	return {
		key: (t) => idOf(t).toString(),
		async call(t, body) {
			const res = await agents.get(idOf(t)).fetch(
				new Request('https://agent/internal/sender-erasure', {
					method: 'POST',
					headers: { 'content-type': 'application/json', 'x-substrat-tenant': t.tenantId },
					body: JSON.stringify(body),
				}),
			);
			if (res.status === 409) return 'busy';
			if (!res.ok) throw new Error(`the agent answered ${res.status}`);
			return (await res.json()) as AgentErasure;
		},
	};
}

/** Note an agent that keeps history naming a sender (agent.ts, as a turn names one). Throws when it cannot. */
export async function noteAgentForErasure(env: StudioEnv, input: { agentId: string; tenantId: string }): Promise<void> {
	const owner = await studioScope(env);
	await owner.invoke('studio/note-agent', input);
}

export { studioSenderOf };

/**
 * One run's bounds: `calls` erase calls of at most `threadsPerCall` threads; a dry run reads at most
 * `pages` pages; at most `agents` team agents are visited, the rest from `agentsNext`.
 */
export const ERASURE_DEFAULTS = { calls: 20, threadsPerCall: 10, pages: 40, agents: 100 } as const;

export interface SenderErasureRequest {
	/** The person's subject at the studio's issuer. */
	subject: string;
	apply: boolean;
	/** The staff actor who asked. Required to erase. */
	requestedBy?: string;
	/** The last agent key a previous run visited (its `agentsNext`). */
	agentsAfter?: string;
}

export interface ErasureProject {
	projectId: string | null;
	tenantId: string | null;
	/** In the studio's record. */
	threads: number;
	messages: number;
	/** In the team agent's copy: history entries, and automatic chat titles. */
	historyEntries: number;
	titles: number;
}

export interface SenderErasure {
	dryRun: boolean;
	/** The run's id, as its audit events carry it; null for a dry run. */
	runId: string | null;
	/** A dry run: what would be erased. An erasure: what this run erased. Per project. */
	projects: ErasureProject[];
	/** What nobody can be named for, written before senders were recorded: never guessed. */
	unattributed: { messages: number; historyEntries: number; titles: number };
	erased: { threads: number; messages: number; historyEntries: number; titles: number };
	/** Team agents: visited, mid-turn (erasure refused until it ends), or not answering. */
	agents: { visited: number; busy: number; failed: number };
	/** The last agent key this run visited, when agents are left for the next run; else null. */
	agentsNext: string | null;
	/** Whether anything may be left: record messages past the bounds, agents busy, failed or not yet visited. */
	more: boolean;
}

type Counts = { projectId: string | null; tenantId: string | null; threads?: number; messages?: number; historyEntries?: number; titles?: number };

/** Per project, in the order projects were first met, with the unknown project last. */
function byProject(rows: Counts[]): ErasureProject[] {
	const at = new Map<string | null, ErasureProject>();
	for (const r of rows) {
		const p = at.get(r.projectId) ?? { projectId: r.projectId, tenantId: r.tenantId, threads: 0, messages: 0, historyEntries: 0, titles: 0 };
		p.tenantId ??= r.tenantId;
		p.threads += r.threads ?? 0;
		p.messages += r.messages ?? 0;
		p.historyEntries += r.historyEntries ?? 0;
		p.titles += r.titles ?? 0;
		at.set(r.projectId, p);
	}
	return [...at.values()].sort((a, b) => (a.projectId === null ? 1 : b.projectId === null ? -1 : 0));
}

/** The record's side: a dry run's count, or a bounded erasure. */
async function inRecord(
	owner: Awaited<ReturnType<typeof studioScope>>,
	sender: string,
	request: SenderErasureRequest,
	runId: string | null,
	bounds: Record<keyof typeof ERASURE_DEFAULTS, number>,
): Promise<{ rows: Counts[]; unattributed: number; more: boolean }> {
	const first = await owner.invoke<SenderFootprint>('studio/sender-footprint', { sender, limit: 1 });
	const unattributed = first.unattributed ?? 0;
	if (!runId) {
		const rows: Counts[] = [];
		let after: string | null = null;
		for (let n = 0; ; n++) {
			if (n === bounds.pages) return { rows, unattributed, more: true };
			const page: SenderFootprint = await owner.invoke<SenderFootprint>('studio/sender-footprint', { sender, ...(after ? { after } : {}) });
			rows.push(...page.threads.map((t) => ({ projectId: t.projectId, tenantId: t.tenantId, threads: 1, messages: t.messages })));
			if (page.next === null) return { rows, unattributed, more: false };
			after = page.next;
		}
	}
	const rows: Counts[] = [];
	let done = first.threads.length === 0;
	for (let n = 0; n < bounds.calls && !done; n++) {
		const step = await owner.invoke<ErasedSenderThreads>('studio/erase-sender', {
			sender,
			requestedBy: request.requestedBy,
			runId,
			threads: bounds.threadsPerCall,
		});
		rows.push(...step.threads.map((t) => ({ projectId: t.projectId, tenantId: t.tenantId, threads: 1, messages: t.messages })));
		done = step.done;
	}
	return { rows, unattributed, more: !done };
}

export async function eraseStudioSender(
	env: StudioEnv,
	request: SenderErasureRequest,
	doors: AgentDoors | null,
	bounds: Partial<Record<keyof typeof ERASURE_DEFAULTS, number>> = {},
): Promise<SenderErasure> {
	const b = { ...ERASURE_DEFAULTS, ...bounds };
	if (typeof request.subject !== 'string' || !request.subject.length || request.subject.length > 512) {
		throw new TypeError('subject: the person is named by their subject at the issuer');
	}
	if (request.apply && !request.requestedBy) throw new TypeError('requestedBy: an erasure names the staff actor who asked');
	const sender = await studioSenderOf(request.subject);
	const owner = await studioScope(env);
	const runId = request.apply ? ulid() : null;
	const record = await inRecord(owner, sender, request, runId, b);

	// The team agents' copies, a bounded share per run, in the order of their keys.
	const agents = { visited: 0, busy: 0, failed: 0 };
	const unattributed = { messages: record.unattributed, historyEntries: 0, titles: 0 };
	const rows: Counts[] = [...record.rows];
	let agentsNext: string | null = null;
	if (doors) {
		const listed = await owner.invoke<{ agents: { agentId: string; tenantId: string }[]; tenants: string[]; truncated: boolean }>('studio/sender-agents', {});
		const targets = new Map<string, AgentTarget>();
		for (const a of listed.agents) targets.set(doors.key(a), a);
		for (const tenantId of listed.tenants) {
			const t = { tenantId };
			const key = doors.key(t);
			if (!targets.has(key)) targets.set(key, t);
		}
		const keys = [...targets.keys()].sort().filter((k) => !request.agentsAfter || k > request.agentsAfter);
		for (const key of keys.slice(0, b.agents)) {
			const target = targets.get(key)!;
			try {
				const held = await doors.call(target, { sender, apply: request.apply });
				if (held === 'busy') {
					agents.busy += 1;
					continue;
				}
				agents.visited += 1;
				unattributed.historyEntries += held.unattributedEntries;
				unattributed.titles += held.unattributedTitles;
				rows.push(...held.projects.map((p) => ({ projectId: p.projectId, tenantId: target.tenantId, historyEntries: p.entries, titles: p.titles })));
			} catch (e) {
				agents.failed += 1;
				console.error(JSON.stringify({ msg: 'studio.sender-erasure.agent-failed', tenantId: target.tenantId, reason: String(e) }));
			}
		}
		if (keys.length > b.agents) agentsNext = keys[b.agents - 1]!;
		if (listed.truncated) console.error(JSON.stringify({ msg: 'studio.sender-erasure.agents-cut' }));
	}
	const projects = byProject(rows);
	const total = (k: 'threads' | 'messages' | 'historyEntries' | 'titles') => projects.reduce((n, p) => n + p[k], 0);
	const erased = request.apply
		? { threads: total('threads'), messages: total('messages'), historyEntries: total('historyEntries'), titles: total('titles') }
		: { threads: 0, messages: 0, historyEntries: 0, titles: 0 };
	return {
		dryRun: !request.apply,
		runId,
		projects,
		unattributed,
		erased,
		agents,
		agentsNext,
		more: record.more || agents.busy > 0 || agents.failed > 0 || agentsNext !== null,
	};
}
