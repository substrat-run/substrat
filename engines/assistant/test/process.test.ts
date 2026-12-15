import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  defineEntities,
  defineOperations,
  errorCodeOf,
  manifestEntities,
  manifestOperations,
  moduleManifest,
  operationInputsOf,
  platformActorId,
  type PermissionKey,
  type PrincipalId,
} from '@substrat-run/contracts';
import { approvalDigest, type AssistantStreamBody, type AssistantStreamEvent } from '@substrat-run/contracts/assistant-stream';
import { ENTITY_HELD, assertAllowed, manualClock, ulid, type ModuleRegistration, type OperationHandler, type ScopeStub } from '@substrat-run/kernel';
import { testOperations } from '@substrat-run/contract-tests';
import { engineHarness, type EngineHarness } from '@substrat-run/engine-test-kit';
import { APPROVED_CALL_JOB, ASSISTANT_PERM as PERM, assistantManifest, assistantModule, type Thread } from '../src/index.js';
import { assistantToolCallJob } from '../src/process.js';

/**
 * The approved tool call as a Track C process: approving a gated call starts a run that holds the
 * entity the call addresses, runs the call as the approver — their check, at run time — and records
 * the outcome on the thread. Driven through the real operations and `runDueJobs`.
 */

const VERSION = 'v-2030.1';
const EXPIRES_AT = '2030-02-01T01:00:00.000Z';
const RENAME = 'note/rename';
const WRITE = 'note:write' as PermissionKey;

/** The vertical's side: one entity, and the write the assistant proposes. */
const entities = defineEntities({ note: { table: 'notes', fields: z.object({ id: z.string(), title: z.string() }) } });
const operations = defineOperations(entities, [WRITE] as const)({
  [RENAME]: {
    summary: 'Rename a note',
    permission: { key: WRITE, entity: 'note', idFrom: 'noteId' },
    input: z.object({ noteId: z.string(), title: z.string() }),
    output: z.object({ noteId: z.string(), by: z.string() }),
    emits: { entity: 'note', entityIdFrom: 'noteId', type: 'note.renamed', schemaVersion: 1, piiClass: 'none' },
  },
});
const notes: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@test/notes',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    ...manifestOperations(operations, { permissions: { [WRITE]: 'rename notes' }, consumes: [] }),
    ...manifestEntities(entities, {}),
    entitlementKey: 'notes',
  }),
  migrations: [{ version: '0001', sql: `CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT NOT NULL, by TEXT); INSERT INTO notes VALUES ('n1', 'A', NULL)` }],
  ...testOperations(
    {
      [RENAME]: (async (ctx, i: { noteId: string; title: string }) => {
        assertAllowed(await ctx.check(WRITE, { entityType: 'note', entityId: i.noteId }));
        ctx.sql.exec('UPDATE notes SET title = ?, by = ? WHERE id = ?', [i.title, String(ctx.principal), i.noteId]);
        ctx.emit({ type: 'note.renamed', schemaVersion: 1, entity: { entityType: 'note', entityId: i.noteId }, piiClass: 'none', payload: { noteId: i.noteId } });
        return { noteId: i.noteId, by: String(ctx.principal) };
      }) as OperationHandler<never, unknown>,
    },
    { inputs: operationInputsOf(operations) },
  ),
};

type Who = { principal: PrincipalId; stub: ScopeStub };

describe('engine-assistant: the approved call as a process', () => {
  let h: EngineHarness;
  let owner: Who;
  let other: Who;
  let host: Who;

  const events = async (threadId: string) =>
    (await owner.stub.invoke<{ events: AssistantStreamEvent[] }>('assistant/read-events', { threadId, after: 0 })).events;

  /** A thread whose turn rests on an approval request for renaming n1 to `title`; the host's run let go. */
  const approved = async (title: string) => {
    const t = await owner.stub.invoke<Thread>('assistant/create-thread', {});
    await owner.stub.invoke('assistant/send-message', { threadId: t.id, text: 'rename it' });
    const input = { noteId: 'n1', title };
    const b = { callId: 'c1', tool: 'rename', operation: RENAME, input, version: VERSION, expiresAt: EXPIRES_AT, nonce: 'nonce_0123456789abcdef', step: 'propose' };
    const digest = await approvalDigest({ ...b, approver: owner.principal, thread: t.id, call: b.callId });
    await host.stub.invoke('assistant/acquire-run', { threadId: t.id, runId: 'r1' });
    await host.stub.invoke('assistant/append-events', {
      threadId: t.id,
      runId: 'r1',
      events: [
        { t: 'tool-input', callId: 'c1', tool: 'rename', input },
        { t: 'approval-request', ...b, digest, preview: `Rename to ${title}` },
        { t: 'turn-finish', reason: 'awaiting-approval' },
      ] as AssistantStreamBody[],
    });
    await host.stub.invoke('assistant/release-run', { threadId: t.id, runId: 'r1' });
    await owner.stub.invoke('assistant/resolve-approval', { threadId: t.id, callId: 'c1', digest, approved: true, version: VERSION });
    return t.id;
  };

  const staff = platformActorId.parse(ulid());
  /** The owner writes notes through this role, so a test can take it away. */
  const writer = () => ({ principalId: owner.principal, roleKey: 'writer', node: { tenantId: h.tenant, scopeId: h.scope } });

  beforeEach(async () => {
    h = await engineHarness({ modules: [assistantModule, notes], clock: manualClock('2030-02-01T00:00:00.000Z').read });
    h.host.registerJob(assistantManifest.id as never, APPROVED_CALL_JOB, assistantToolCallJob({ version: VERSION }));
    owner = await h.mintPrincipal([PERM.use]);
    await h.host.admin.defineRole(staff, h.tenant, { key: 'writer', permissions: [WRITE], source: 'vertical' });
    await h.host.admin.assignRole(staff, writer());
    other = await h.mintPrincipal([WRITE]);
    host = await h.mintPrincipal([PERM.run]);
  });

  afterEach(async () => {
    await h.close();
  });

  it('holds the note from the approval on, renames it as the approver, and records the output', async () => {
    const threadId = await approved('B');
    const refused = await other.stub.invoke(RENAME, { noteId: 'n1', title: 'X' }).catch((e: unknown) => e);
    expect(errorCodeOf(refused)).toBe('conflict');
    expect((refused as { extensions?: { reason?: string } }).extensions?.reason).toBe(ENTITY_HELD);

    expect(await h.host.runDueJobs(h.tenant, h.scope)).toMatchObject({ completed: 1 });
    const last = (await events(threadId)).at(-1);
    expect(last).toMatchObject({ t: 'tool-output', callId: 'c1', output: { by: owner.principal } });
    // The run is over, so is the hold.
    await other.stub.invoke(RENAME, { noteId: 'n1', title: 'C' });
  });

  it('checks the approver again at run time, and records the operation refusing them', async () => {
    const threadId = await approved('B');
    // Approved while they could write it; no longer by the time it runs.
    await h.host.admin.unassignRole(staff, writer());
    expect(await h.host.runDueJobs(h.tenant, h.scope)).toMatchObject({ completed: 1 });
    expect((await events(threadId)).at(-1)).toMatchObject({ t: 'tool-error', callId: 'c1' });
    // Failed or not, the run is over and the note is free.
    await other.stub.invoke(RENAME, { noteId: 'n1', title: 'C' });
  });
});
