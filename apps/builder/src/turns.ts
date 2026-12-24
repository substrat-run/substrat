/**
 * One row per builder turn, across every team — what the console filters on.
 *
 * The conversation record (record.ts) keeps everything a turn did, but it is a
 * thread per project, read one thread at a time: "which turns this week ended
 * with a red gate, and on what" would be a scan of every thread. So each turn
 * also leaves a summary here, in the studio scope beside the record: who it was
 * for (team, project), how it ended, which gates were red on its last run with
 * the first line of each, how many repair passes it took, the commit and the
 * tokens — and where in its thread the turn's events sit (`firstSeq`..`lastSeq`),
 * so a reader opens exactly that turn.
 *
 * Written by the studio as it closes a turn's record, and by the next turn for
 * one that died before it could (`interrupted`). Idempotent per turn: a replay
 * records nothing. Like the record, it is best-effort — a failed write is
 * logged and the turn goes on.
 *
 * Who sent a turn is deliberately NOT here: it is the sender the record's
 * message carries (record.ts), which an erasure of that person reaches.
 *
 * **Retention (#4379).** A removed project's rows here and its threads in the
 * record are deleted 30 days after the removal. Removing a project marks it
 * (`studio/mark-project-removed`); a daily pass (`studio/purge-removed-project`,
 * record-retention.ts) deletes what is due, a bounded share at a time. A mark is
 * dropped, and nothing deleted, when the project shows it is still in use: a turn
 * started after the removal (here, as it is recorded, and again before a purge),
 * or its agent still listing it (`studio/keep-removed-project`, which the pass
 * calls after asking). A removal that stopped part-way leaves such a project. The
 * event each turn leaves in the scope's outbox names the turn and its outcome
 * only: the outbox is the kernel's, nothing a module runs removes from it, and
 * its prune never takes an entity's only event, so a fuller copy would outlive
 * the purge for good.
 *
 * **Erasing a person (#4379).** Staff erase one person's messages through
 * `studio/erase-sender` (sender-erasure.ts), after a dry run
 * (`studio/sender-footprint`) that counts them per project. Both compose
 * engine-assistant's in-scope erasure, which deletes exactly the rows the kernel's
 * erasure of that sender would; this scope has no control plane, so the kernel's
 * own cannot run here. Each call leaves `studio.sender-erased`: the run, who asked
 * and how much went, never whose. The key is a system's (`holder: 'system'`), held
 * by the recorder through its own system-held role, never by a person's. The
 * team agents keep their own copies of the chats: each one notes itself
 * (`studio/note-agent`, `studio_agents`) when a turn names a sender, and
 * `studio/sender-agents` lists those and the teams the turn rows name, so the
 * erasure can visit every agent.
 */
import { z } from 'zod';
import { deleteThread, eraseSenderMessages, senderMessages, unattributedMessages } from '@substrat-run/engine-assistant';
import {
	builderTurn,
	builderTurnInput,
	builderTurnsQuery,
	dataSubjectId,
	defineEntities,
	defineOperations,
	LIST_PAGE_DEFAULT,
	LIST_PAGE_MAX,
	moduleManifest,
	pageOf,
	permissionKey,
	type BuilderTurn,
	type BuilderTurnsQuery,
	type ListPage,
} from '@substrat-run/contracts';
import { assertAllowed, operationsFor, ulid, type ModuleRegistration, type OperationContext } from '@substrat-run/kernel';

export const TURNS_MODULE_ID = '@substrat-run/builder-turns';

export const TURNS_PERM = {
	record: permissionKey.parse('studio:record-turns'),
	read: permissionKey.parse('studio:read-turns'),
	purge: permissionKey.parse('studio:purge-records'),
	erase: permissionKey.parse('studio:erase-senders'),
};

/**
 * v2 (#4379) names the turn and how it ended, and nothing it said or printed. v1 carried the
 * whole summary row; nothing ever consumed it, and those copies stay in the outbox (K-39: a
 * replace, never both).
 */
export const TURN_RECORDED = 'studio.turn-recorded';
export const PROJECT_REMOVAL_MARKED = 'studio.project-removal-marked';
export const PROJECT_RECORD_PURGED = 'studio.project-record-purged';
/** A removal mark dropped because the project is still in use; nothing was deleted. */
export const PROJECT_REMOVAL_KEPT = 'studio.project-removal-kept';
/** One call of a staff erasure of a person's messages: the run, who asked, how much went. Never whose. */
export const SENDER_ERASED = 'studio.sender-erased';
/** A team agent noted as keeping history that names a sender (#4379). Ids only. */
export const AGENT_NOTED = 'studio.agent-noted';
/** The most agents, and teams, one erasure visits; past it the answer says it was cut. */
export const AGENTS_MAX = 2_000;

/** How long a removed project's record is kept after the removal, as the owner decided (#4379). */
export const RECORD_RETENTION_DAYS = 30;
const RETENTION_MS = RECORD_RETENTION_DAYS * 86_400_000;
/** Threads one purge call deletes at most; the pass that calls it bounds the calls. */
export const PURGE_THREADS_DEFAULT = 10;

const turnId = builderTurnInput.shape.turnId;

const entities = defineEntities({});
const PERMISSIONS = ['studio:record-turns', 'studio:read-turns', 'studio:purge-records', 'studio:erase-senders'] as const;

const recordThreadId = z.string().min(1).max(64);

export const markProjectRemovedInput = z.object({
	projectId: builderTurnInput.shape.projectId,
	tenantId: builderTurnInput.shape.tenantId,
	/** The removing agent's Durable Object id, which a purge asks whether the project is still listed. */
	agentId: z.string().min(1).max(128),
	/** The project's record threads its agent knew of, the first 500. Its turn rows name the rest. */
	threadIds: z.array(recordThreadId).max(500),
});
export type MarkProjectRemovedInput = z.infer<typeof markProjectRemovedInput>;

export const purgeRemovedProjectInput = z.object({
	projectId: builderTurnInput.shape.projectId,
	threads: z.number().int().min(1).max(100).default(PURGE_THREADS_DEFAULT),
});

/** A removed project whose retention is over, and the agent to ask whether it is still listed. */
export const dueRemovedProject = z.object({ projectId: z.string(), tenantId: z.string(), agentId: z.string(), purgeAfter: z.string() });
export type DueRemovedProject = z.infer<typeof dueRemovedProject>;

/**
 * #4379's one-off backfill: projects that ran a turn and carry no removal mark, by id. With
 * `projectIds`, each of those that ran a turn, marked or not (`marked`), so the backfill reads each
 * again just before it judges it.
 */
export const unmarkedTurnProjectsInput = z.object({
	after: builderTurnInput.shape.projectId.optional(),
	limit: z.number().int().min(1).max(100).default(20),
	projectIds: z.array(builderTurnInput.shape.projectId).min(1).max(100).optional(),
});
/** `tenantId` is null when the project's turn rows name more than one team. */
export const unmarkedTurnProject = z.object({ projectId: z.string(), tenantId: z.string().nullable(), marked: z.boolean() });
export type UnmarkedTurnProject = z.infer<typeof unmarkedTurnProject>;

export const purgedProject = z.object({
	/** The project this call worked on, or null when it is not marked or not due. */
	projectId: z.string().nullable(),
	/** Whether a turn started after the removal, so the mark was dropped and nothing deleted. */
	kept: z.boolean(),
	threadsDeleted: z.number().int(),
	turnsDeleted: z.number().int(),
	/** Whether the project is gone whole; false means a later call goes on with it. */
	done: z.boolean(),
});
export type PurgedProject = z.infer<typeof purgedProject>;

/** A thread holding a sender's messages, and the project its turn rows name (null when none does). */
export const senderThread = z.object({
	threadId: z.string(),
	projectId: z.string().nullable(),
	tenantId: z.string().nullable(),
	messages: z.number().int(),
});
export type SenderThread = z.infer<typeof senderThread>;

export const senderFootprintInput = z.object({
	sender: dataSubjectId,
	/** The last thread id already read. */
	after: recordThreadId.optional(),
	limit: z.number().int().min(1).max(100).default(50),
});
export const senderFootprint = z.object({
	threads: z.array(senderThread.extend({ files: z.number().int() })),
	next: z.string().nullable(),
	/** Messages in the record that carry no sender, studio-wide; on the first page only. */
	unattributed: z.number().int().nullable(),
});
export type SenderFootprint = z.infer<typeof senderFootprint>;

export const eraseSenderInput = z.object({
	sender: dataSubjectId,
	/** The staff actor who asked, as the control plane names them. */
	requestedBy: z.string().min(1).max(64),
	/** One erasure run's id, the same on every call of it. */
	runId: z.string().min(1).max(64),
	threads: z.number().int().min(1).max(50).default(10),
});
export const erasedSenderThreads = z.object({
	threads: z.array(senderThread),
	/** Whether none of the sender's messages are left. */
	done: z.boolean(),
});
export type ErasedSenderThreads = z.infer<typeof erasedSenderThreads>;

/** The project each thread's turn rows name. One bound parameter, whatever the page's size. */
function projectsOf(ctx: OperationContext, threadIds: string[]): Map<string, { projectId: string; tenantId: string }> {
	const rows = ctx.sql.query<{ thread_id: string; project_id: string; tenant_id: string }>(
		'SELECT thread_id, MIN(project_id) AS project_id, MIN(tenant_id) AS tenant_id FROM studio_turns WHERE thread_id IN (SELECT value FROM json_each(?)) GROUP BY thread_id',
		[JSON.stringify(threadIds)],
	);
	return new Map(rows.map((r) => [r.thread_id, { projectId: r.project_id, tenantId: r.tenant_id }]));
}

export const turnOperations = defineOperations(entities, PERMISSIONS)({
	'studio/record-turn': {
		summary: "Record one turn's summary — idempotent per turn",
		permission: 'studio:record-turns',
		input: builderTurnInput,
		output: z.object({ id: z.string(), deduped: z.boolean() }),
	},
	'studio/list-turns': {
		summary: 'Turn summaries across every team, most recent first',
		permission: 'studio:read-turns',
		input: builderTurnsQuery,
		inputOptional: true,
		output: builderTurn,
		// Handler-composed: the red-gate filter reads into a JSON column, which the
		// kernel's equality filters cannot say. Ids are ULIDs, so `id` is unique and
		// orders by when the row was written; newest first.
		paged: { sortKey: 'id', order: 'desc' },
	},
	'studio/get-turn': {
		summary: "One turn's summary, by the turn's id",
		permission: 'studio:read-turns',
		input: z.object({ turnId }),
		output: builderTurn.nullable(),
	},
	'studio/mark-project-removed': {
		summary: "Mark a removed project's record to be deleted once its retention is over — idempotent",
		permission: 'studio:purge-records',
		input: markProjectRemovedInput,
		output: z.object({ removedAt: z.string(), purgeAfter: z.string() }),
	},
	'studio/due-removed-projects': {
		summary: 'Removed projects whose retention is over, oldest first',
		permission: 'studio:purge-records',
		input: z.object({
			limit: z.number().int().min(1).max(100).default(20),
			/** The last project of the page before, so a pass reads on past the ones it skipped. */
			after: z.object({ purgeAfter: z.string().min(1).max(64), projectId: builderTurnInput.shape.projectId }).optional(),
		}),
		inputOptional: true,
		output: z.object({ projects: z.array(dueRemovedProject) }),
	},
	'studio/keep-removed-project': {
		summary: "Drop a removed project's mark, deleting nothing: an agent still lists it, or staff took the mark back",
		permission: 'studio:purge-records',
		input: z.object({ projectId: builderTurnInput.shape.projectId, reason: z.enum(['listed', 'staff']) }),
		/** `tenantId` names the mark's team when there was one to drop. */
		output: z.object({ kept: z.boolean(), tenantId: z.string().optional() }),
	},
	'studio/unmarked-turn-projects': {
		summary: 'List the projects that ran a turn and carry no removal mark, for the backfill of removals made before marks (#4379)',
		permission: 'studio:purge-records',
		input: unmarkedTurnProjectsInput,
		output: z.object({ projects: z.array(unmarkedTurnProject) }),
	},
	'studio/purge-removed-project': {
		summary: "Delete a bounded share of a due removed project's record, unless a turn started after its removal",
		permission: 'studio:purge-records',
		input: purgeRemovedProjectInput,
		output: purgedProject,
	},
	'studio/sender-footprint': {
		summary: "Where one person's messages are in the record, per thread and project — changes nothing",
		permission: 'studio:erase-senders',
		input: senderFootprintInput,
		output: senderFootprint,
	},
	'studio/note-agent': {
		summary: 'Note a team agent that keeps history naming a sender, so an erasure finds it — idempotent',
		permission: 'studio:record-turns',
		input: z.object({ agentId: z.string().min(1).max(128), tenantId: builderTurnInput.shape.tenantId }),
		output: z.object({ noted: z.boolean() }),
	},
	'studio/sender-agents': {
		summary: "The team agents an erasure visits: the ones noted, and each team a turn row names",
		permission: 'studio:erase-senders',
		input: z.object({}),
		inputOptional: true,
		output: z.object({
			agents: z.array(z.object({ agentId: z.string(), tenantId: z.string() })),
			/** Teams with a turn row, whose agent (named by the team) predates being noted. */
			tenants: z.array(z.string()),
			/** Whether either list was cut at its bound. */
			truncated: z.boolean(),
		}),
	},
	'studio/erase-sender': {
		summary: "Erase one person's messages from a bounded share of the record's threads — repeatable",
		permission: 'studio:erase-senders',
		input: eraseSenderInput,
		output: erasedSenderThreads,
	},
});

interface RemovedRow {
	project_id: string;
	tenant_id: string;
	agent_id: string;
	thread_ids: string;
	removed_at: string;
	purge_after: string;
}

const REMOVED = 'project_id, tenant_id, agent_id, thread_ids, removed_at, purge_after';

/**
 * Drop a removed project's mark, deleting nothing: it is still in use, so its removal never
 * finished (#4379). A later removal marks it again, with a new date.
 */
function keepProject(ctx: OperationContext, marked: RemovedRow, reason: 'listed' | 'turned' | 'staff'): void {
	ctx.sql.exec('DELETE FROM studio_removed_projects WHERE project_id = ?', [marked.project_id]);
	ctx.emit({
		type: PROJECT_REMOVAL_KEPT,
		schemaVersion: 1,
		entity: { entityType: 'studio-project', entityId: marked.project_id },
		piiClass: 'none',
		payload: { projectId: marked.project_id, tenantId: marked.tenant_id, removedAt: marked.removed_at, reason },
	});
}

const COLUMNS =
	'id, turn_id, tenant_id, project_id, project_name, thread_id, first_seq, last_seq, model, phase_start, ' +
	'phase_end, outcome, failure, gates_ok, red_gates, repairs, truncated, commit_sha, input_tokens, ' +
	'output_tokens, started_at, ended_at, metrics';

interface TurnRow {
	id: string;
	turn_id: string;
	tenant_id: string;
	project_id: string;
	project_name: string;
	thread_id: string | null;
	first_seq: number | null;
	last_seq: number | null;
	model: string;
	phase_start: string | null;
	phase_end: string | null;
	outcome: string;
	failure: string | null;
	gates_ok: number | null;
	red_gates: string;
	repairs: number;
	truncated: number;
	commit_sha: string | null;
	input_tokens: number;
	output_tokens: number;
	started_at: string | null;
	ended_at: string;
	metrics: string | null;
}

function summaryOf(r: TurnRow): BuilderTurn {
	return builderTurn.parse({
		id: r.id,
		turnId: r.turn_id,
		tenantId: r.tenant_id,
		projectId: r.project_id,
		projectName: r.project_name,
		threadId: r.thread_id,
		firstSeq: r.first_seq,
		lastSeq: r.last_seq,
		model: r.model,
		phaseStart: r.phase_start,
		phaseEnd: r.phase_end,
		outcome: r.outcome,
		failure: r.failure,
		gatesOk: r.gates_ok === null ? null : r.gates_ok === 1,
		redGates: JSON.parse(r.red_gates) as unknown,
		repairs: r.repairs,
		truncated: r.truncated === 1,
		commitSha: r.commit_sha,
		inputTokens: r.input_tokens,
		outputTokens: r.output_tokens,
		startedAt: r.started_at,
		endedAt: r.ended_at,
		metrics: r.metrics === null ? null : (JSON.parse(r.metrics) as unknown),
	});
}

function turnByTurnId(ctx: OperationContext, turnId: string): BuilderTurn | null {
	const [row] = ctx.sql.query<TurnRow>(`SELECT ${COLUMNS} FROM studio_turns WHERE turn_id = ?`, [turnId]);
	return row ? summaryOf(row) : null;
}

const manifest = moduleManifest.parse({
	id: TURNS_MODULE_ID,
	version: '0.0.1',
	kernelContract: '^0.0.1',
	permissions: [
		{ key: 'studio:record-turns', description: "Record a builder turn's summary" },
		{ key: 'studio:read-turns', description: 'Read builder turn summaries across every team' },
		{
			key: 'studio:purge-records',
			description: "Mark a removed project's conversation record and turn summaries for deletion, and delete them once 30 days have passed",
		},
		{
			key: 'studio:erase-senders',
			description: "Count, then erase, the messages one person sent in the studio's record, keeping everything else",
			// Run by the studio's own code at staff's request through the control plane; never a person's.
			holder: 'system',
		},
	],
	events: {
		emits: [
			{ type: TURN_RECORDED, schemaVersion: 2 },
			{ type: PROJECT_REMOVAL_MARKED, schemaVersion: 1 },
			{ type: PROJECT_RECORD_PURGED, schemaVersion: 1 },
			{ type: PROJECT_REMOVAL_KEPT, schemaVersion: 1 },
			{ type: SENDER_ERASED, schemaVersion: 1 },
			{ type: AGENT_NOTED, schemaVersion: 1 },
		],
		consumes: [],
	},
	migrations: { journalDir: './migrations', compatibleFrom: '0.0.1' },
	attachmentTargets: [],
	entityRelations: [],
	entitlementKey: 'builder',
	schedules: [],
});

export const turnsModule: ModuleRegistration = {
	manifest,
	migrations: [
		{
			version: '0001-studio-turns',
			sql: `CREATE TABLE studio_turns (
	id TEXT PRIMARY KEY,
	turn_id TEXT NOT NULL UNIQUE,
	tenant_id TEXT NOT NULL,
	project_id TEXT NOT NULL,
	project_name TEXT NOT NULL,
	thread_id TEXT,
	first_seq INTEGER,
	last_seq INTEGER,
	model TEXT NOT NULL,
	phase_start TEXT,
	phase_end TEXT,
	outcome TEXT NOT NULL,
	failure TEXT,
	gates_ok INTEGER,
	red_gates TEXT NOT NULL,
	repairs INTEGER NOT NULL,
	truncated INTEGER NOT NULL,
	commit_sha TEXT,
	input_tokens INTEGER NOT NULL,
	output_tokens INTEGER NOT NULL,
	started_at TEXT,
	ended_at TEXT NOT NULL
);
CREATE INDEX studio_turns_tenant ON studio_turns (tenant_id, id);
CREATE INDEX studio_turns_project ON studio_turns (project_id, id);`,
		},
		{
			version: '0002-studio-turn-metrics',
			sql: 'ALTER TABLE studio_turns ADD COLUMN metrics TEXT;',
		},
		{
			// #4379: a removed project, until its record is deleted. One row per project.
			version: '0003-studio-removed-projects',
			sql: `CREATE TABLE studio_removed_projects (
	project_id TEXT PRIMARY KEY,
	tenant_id TEXT NOT NULL,
	agent_id TEXT NOT NULL,
	thread_ids TEXT NOT NULL,
	removed_at TEXT NOT NULL,
	purge_after TEXT NOT NULL
);
CREATE INDEX studio_removed_projects_due ON studio_removed_projects (purge_after, project_id);`,
		},
		{
			// #4379: a team agent holding chat history that names a sender, so an erasure visits it.
			version: '0004-studio-agents',
			sql: `CREATE TABLE studio_agents (
	agent_id TEXT PRIMARY KEY,
	tenant_id TEXT NOT NULL,
	noted_at TEXT NOT NULL
);`,
		},
	],
	...operationsFor(turnOperations)({
		'studio/record-turn': async (ctx, input) => {
			assertAllowed(await ctx.check(TURNS_PERM.record));
			const existing = turnByTurnId(ctx, input.turnId);
			if (existing) return { id: existing.id, deduped: true };
			const row = builderTurn.parse({ ...input, id: ulid(), endedAt: ctx.now() });
			ctx.sql.exec(
				`INSERT INTO studio_turns (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				[
					row.id,
					row.turnId,
					row.tenantId,
					row.projectId,
					row.projectName,
					row.threadId,
					row.firstSeq,
					row.lastSeq,
					row.model,
					row.phaseStart,
					row.phaseEnd,
					row.outcome,
					row.failure,
					row.gatesOk === null ? null : row.gatesOk ? 1 : 0,
					JSON.stringify(row.redGates),
					row.repairs,
					row.truncated ? 1 : 0,
					row.commitSha,
					row.inputTokens,
					row.outputTokens,
					row.startedAt,
					row.endedAt,
					row.metrics ? JSON.stringify(row.metrics) : null,
				],
			);
			ctx.emit({
				type: TURN_RECORDED,
				schemaVersion: 2,
				entity: { entityType: 'studio-turn', entityId: row.id },
				piiClass: 'none',
				payload: { id: row.id, turnId: row.turnId, tenantId: row.tenantId, projectId: row.projectId, outcome: row.outcome },
			});
			// A turn started after the project's removal shows the removal never finished: it is in use.
			if (row.startedAt) {
				const [marked] = ctx.sql.query<RemovedRow>(`SELECT ${REMOVED} FROM studio_removed_projects WHERE project_id = ? AND removed_at < ?`, [
					row.projectId,
					row.startedAt,
				]);
				if (marked) keepProject(ctx, marked, 'turned');
			}
			return { id: row.id, deduped: false };
		},
		'studio/list-turns': async (ctx, input) => {
			assertAllowed(await ctx.check(TURNS_PERM.read));
			const page = (input ?? {}) as BuilderTurnsQuery & ListPage;
			const clauses: string[] = [];
			const params: (string | number)[] = [];
			if (page.tenantId) {
				clauses.push('tenant_id = ?');
				params.push(page.tenantId);
			}
			if (page.projectId) {
				clauses.push('project_id = ?');
				params.push(page.projectId);
			}
			if (page.outcome) {
				clauses.push('outcome = ?');
				params.push(page.outcome);
			}
			if (page.redGate) {
				clauses.push("EXISTS (SELECT 1 FROM json_each(red_gates) WHERE json_extract(value, '$.name') = ?)");
				params.push(page.redGate);
			}
			if (page.troubled) clauses.push("(outcome <> 'done' OR gates_ok = 0)");
			if (page.since) {
				clauses.push('ended_at >= ?');
				params.push(page.since);
			}
			if (page.cursor) {
				clauses.push('id < ?');
				params.push(page.cursor);
			}
			const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
			const limit = Math.min(page.limit ?? LIST_PAGE_DEFAULT, LIST_PAGE_MAX);
			const rows = ctx.sql.query<TurnRow>(`SELECT ${COLUMNS} FROM studio_turns${where} ORDER BY id DESC LIMIT ?`, [
				...params,
				limit,
			]);
			return pageOf(rows.map(summaryOf), limit, (t) => t.id);
		},
		'studio/get-turn': async (ctx, input) => {
			assertAllowed(await ctx.check(TURNS_PERM.read));
			return turnByTurnId(ctx, input.turnId);
		},
		'studio/mark-project-removed': async (ctx, input) => {
			assertAllowed(await ctx.check(TURNS_PERM.purge));
			const [existing] = ctx.sql.query<RemovedRow>(
				`SELECT ${REMOVED} FROM studio_removed_projects WHERE project_id = ?`,
				[input.projectId],
			);
			// A repeated removal (one that stopped part-way) keeps the first date: the clock never restarts.
			if (existing) {
				const threads = [...new Set([...(JSON.parse(existing.thread_ids) as string[]), ...input.threadIds])];
				ctx.sql.exec('UPDATE studio_removed_projects SET thread_ids = ? WHERE project_id = ?', [JSON.stringify(threads), input.projectId]);
				return { removedAt: existing.removed_at, purgeAfter: existing.purge_after };
			}
			const removedAt = ctx.now();
			const purgeAfter = new Date(Date.parse(removedAt) + RETENTION_MS).toISOString();
			ctx.sql.exec(
				'INSERT INTO studio_removed_projects (project_id, tenant_id, agent_id, thread_ids, removed_at, purge_after) VALUES (?, ?, ?, ?, ?, ?)',
				[input.projectId, input.tenantId, input.agentId, JSON.stringify([...new Set(input.threadIds)]), removedAt, purgeAfter],
			);
			ctx.emit({
				type: PROJECT_REMOVAL_MARKED,
				schemaVersion: 1,
				entity: { entityType: 'studio-project', entityId: input.projectId },
				piiClass: 'none',
				payload: { projectId: input.projectId, tenantId: input.tenantId, removedAt, purgeAfter },
			});
			return { removedAt, purgeAfter };
		},
		'studio/due-removed-projects': async (ctx, input) => {
			assertAllowed(await ctx.check(TURNS_PERM.purge));
			const after = input?.after;
			const rows = ctx.sql.query<RemovedRow>(
				`SELECT ${REMOVED} FROM studio_removed_projects WHERE purge_after <= ?${after ? ' AND (purge_after > ? OR (purge_after = ? AND project_id > ?))' : ''} ORDER BY purge_after, project_id LIMIT ?`,
				[ctx.now(), ...(after ? [after.purgeAfter, after.purgeAfter, after.projectId] : []), input?.limit ?? 20],
			);
			return { projects: rows.map((r) => ({ projectId: r.project_id, tenantId: r.tenant_id, agentId: r.agent_id, purgeAfter: r.purge_after })) };
		},
		'studio/unmarked-turn-projects': async (ctx, input) => {
			assertAllowed(await ctx.check(TURNS_PERM.purge));
			const clauses: string[] = [];
			const params: (string | number)[] = [];
			if (!input.projectIds) clauses.push('project_id NOT IN (SELECT project_id FROM studio_removed_projects)');
			if (input.after) {
				clauses.push('project_id > ?');
				params.push(input.after);
			}
			if (input.projectIds) {
				clauses.push(`project_id IN (${input.projectIds.map(() => '?').join(', ')})`);
				params.push(...input.projectIds);
			}
			const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
			const rows = ctx.sql.query<{ project_id: string; tenant_id: string; tenants: number; marked: number }>(
				`SELECT project_id, MIN(tenant_id) AS tenant_id, COUNT(DISTINCT tenant_id) AS tenants,
				        EXISTS (SELECT 1 FROM studio_removed_projects r WHERE r.project_id = t.project_id) AS marked
				   FROM studio_turns t ${where} GROUP BY project_id ORDER BY project_id LIMIT ?`,
				[...params, input.projectIds ? input.projectIds.length : input.limit],
			);
			return {
				projects: rows.map((r) => ({ projectId: r.project_id, tenantId: r.tenants === 1 ? r.tenant_id : null, marked: r.marked === 1 })),
			};
		},
		'studio/keep-removed-project': async (ctx, input) => {
			assertAllowed(await ctx.check(TURNS_PERM.purge));
			const [marked] = ctx.sql.query<RemovedRow>(`SELECT ${REMOVED} FROM studio_removed_projects WHERE project_id = ?`, [input.projectId]);
			if (!marked) return { kept: false };
			keepProject(ctx, marked, input.reason);
			return { kept: true, tenantId: marked.tenant_id };
		},
		'studio/purge-removed-project': async (ctx, input) => {
			assertAllowed(await ctx.check(TURNS_PERM.purge));
			const absent = { projectId: null, kept: false, threadsDeleted: 0, turnsDeleted: 0, done: true };
			const [due] = ctx.sql.query<RemovedRow>(
				`SELECT ${REMOVED} FROM studio_removed_projects WHERE project_id = ? AND purge_after <= ?`,
				[input.projectId, ctx.now()],
			);
			if (!due) return absent;
			// Judged again here, not only as a turn is recorded: a project in use is never purged.
			const [turned] = ctx.sql.query<{ n: number }>(
				'SELECT 1 AS n FROM studio_turns WHERE project_id = ? AND started_at > ? LIMIT 1',
				[due.project_id, due.removed_at],
			);
			if (turned) {
				keepProject(ctx, due, 'turned');
				return { ...absent, projectId: due.project_id, kept: true };
			}
			const budget = input.threads;
			// Every thread the project ever wrote to: the ones its agent knew, and the ones its turn rows
			// name (a chat removed earlier left its thread behind). Each is the recorder's, as the caller is.
			const named = ctx.sql.query<{ thread_id: string }>(
				'SELECT DISTINCT thread_id FROM studio_turns WHERE project_id = ? AND thread_id IS NOT NULL',
				[due.project_id],
			);
			const threads = [...new Set([...(JSON.parse(due.thread_ids) as string[]), ...named.map((r) => r.thread_id)])];
			let deleted = 0;
			const left: string[] = [];
			for (const threadId of threads) {
				if (deleted >= budget) {
					left.push(threadId);
					continue;
				}
				if (deleteThread(ctx, { threadId }).deleted) deleted += 1;
			}
			if (left.length) {
				// What this call reached is gone; the rest waits for the next call. The turn rows stay until
				// then, since they are how the threads not in the list are found again.
				ctx.sql.exec('UPDATE studio_removed_projects SET thread_ids = ? WHERE project_id = ?', [JSON.stringify(left), due.project_id]);
				return { projectId: due.project_id, kept: false, threadsDeleted: deleted, turnsDeleted: 0, done: false };
			}
			const turns = ctx.sql.query<{ n: number }>('SELECT COUNT(*) AS n FROM studio_turns WHERE project_id = ?', [due.project_id])[0]!.n;
			ctx.sql.exec('DELETE FROM studio_turns WHERE project_id = ?', [due.project_id]);
			ctx.sql.exec('DELETE FROM studio_removed_projects WHERE project_id = ?', [due.project_id]);
			ctx.emit({
				type: PROJECT_RECORD_PURGED,
				schemaVersion: 1,
				entity: { entityType: 'studio-project', entityId: due.project_id },
				piiClass: 'none',
				payload: { projectId: due.project_id, tenantId: due.tenant_id, removedAt: due.removed_at, turns },
			});
			return { projectId: due.project_id, kept: false, threadsDeleted: deleted, turnsDeleted: turns, done: true };
		},
		'studio/sender-footprint': async (ctx, input) => {
			assertAllowed(await ctx.check(TURNS_PERM.erase));
			// The record's threads are the recorder's, as the caller is: the engine reads its own.
			const page = senderMessages(ctx, { sender: input.sender, limit: input.limit, ...(input.after ? { after: input.after } : {}) });
			const projects = projectsOf(ctx, page.threads.map((t) => t.threadId));
			return {
				threads: page.threads.map((t) => ({ ...t, projectId: projects.get(t.threadId)?.projectId ?? null, tenantId: projects.get(t.threadId)?.tenantId ?? null })),
				next: page.next,
				unattributed: input.after ? null : unattributedMessages(ctx).messages,
			};
		},
		'studio/note-agent': async (ctx, input) => {
			assertAllowed(await ctx.check(TURNS_PERM.record));
			const [known] = ctx.sql.query<{ n: number }>('SELECT 1 AS n FROM studio_agents WHERE agent_id = ?', [input.agentId]);
			if (known) return { noted: false };
			ctx.sql.exec('INSERT INTO studio_agents (agent_id, tenant_id, noted_at) VALUES (?, ?, ?)', [input.agentId, input.tenantId, ctx.now()]);
			ctx.emit({
				type: AGENT_NOTED,
				schemaVersion: 1,
				entity: { entityType: 'studio-agent', entityId: input.agentId },
				piiClass: 'none',
				payload: { agentId: input.agentId, tenantId: input.tenantId },
			});
			return { noted: true };
		},
		'studio/sender-agents': async (ctx) => {
			assertAllowed(await ctx.check(TURNS_PERM.erase));
			const agents = ctx.sql.query<{ agent_id: string; tenant_id: string }>(
				'SELECT agent_id, tenant_id FROM studio_agents ORDER BY agent_id LIMIT ?',
				[AGENTS_MAX + 1],
			);
			const tenants = ctx.sql.query<{ tenant_id: string }>('SELECT DISTINCT tenant_id FROM studio_turns ORDER BY tenant_id LIMIT ?', [AGENTS_MAX + 1]);
			return {
				agents: agents.slice(0, AGENTS_MAX).map((r) => ({ agentId: r.agent_id, tenantId: r.tenant_id })),
				tenants: tenants.slice(0, AGENTS_MAX).map((r) => r.tenant_id),
				truncated: agents.length > AGENTS_MAX || tenants.length > AGENTS_MAX,
			};
		},
		'studio/erase-sender': async (ctx, input) => {
			assertAllowed(await ctx.check(TURNS_PERM.erase));
			// Every thread of this call goes in one transaction or none does; the next call goes on.
			const page = senderMessages(ctx, { sender: input.sender, limit: input.threads });
			const projects = projectsOf(ctx, page.threads.map((t) => t.threadId));
			const threads: SenderThread[] = [];
			for (const { threadId } of page.threads) {
				const { erased } = eraseSenderMessages(ctx, { threadId, sender: input.sender });
				if (erased > 0) {
					const at = projects.get(threadId);
					threads.push({ threadId, projectId: at?.projectId ?? null, tenantId: at?.tenantId ?? null, messages: erased });
				}
			}
			// Judged after the erasure, so a last page that was exactly full still reads as done.
			const done = page.next === null || senderMessages(ctx, { sender: input.sender, limit: 1 }).threads.length === 0;
			if (threads.length) {
				ctx.emit({
					type: SENDER_ERASED,
					schemaVersion: 1,
					entity: { entityType: 'studio-erasure', entityId: input.runId },
					piiClass: 'none',
					payload: {
						runId: input.runId,
						requestedBy: input.requestedBy,
						threads: threads.length,
						messages: threads.reduce((n, t) => n + t.messages, 0),
						done,
					},
				});
			}
			return { threads, done };
		},
	}),
};

/** The list read's filters plus its page, as `GET /internal/turns` takes them. */
export const listTurnsQuery = builderTurnsQuery.extend({
	limit: z.number().int().min(1).max(LIST_PAGE_MAX).optional(),
	cursor: z.string().min(1).max(64).optional(),
});

/** What a refused list query says: the fields it got wrong, never their values. */
export function turnQueryRefusal(error: z.ZodError): string {
	return `invalid turn query: ${error.issues.map((i) => i.path.join('.') || i.message).join(', ')}`;
}

/**
 * The turn id in `/internal/turns/:id`, as `studio/get-turn` takes it. `'malformed'` is a
 * segment that is not valid percent-encoding (the caller's 400); `null` is an id the
 * operation could never hold, so it is an unknown turn without asking the scope.
 */
export function turnIdOfSegment(segment: string): string | null | 'malformed' {
	let decoded: string;
	try {
		decoded = decodeURIComponent(segment);
	} catch {
		return 'malformed';
	}
	const id = turnId.safeParse(decoded);
	return id.success ? id.data : null;
}
