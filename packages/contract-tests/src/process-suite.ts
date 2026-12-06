import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  errorCodeOf,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type PermissionKey,
  type PrincipalId,
  type ScopeId,
} from '@substrat-run/contracts';
import {
  ENTITY_HELD,
  PROCESS_HOLD_EXPIRED_NOTE,
  PROCESS_STARTER_REFUSED_NOTE,
  ulid,
  type JobStarted,
  type ScopeHost,
} from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { PROCESS_MODULE_ID, PROCESS_START_KEY, PROCESS_WRITE_KEY, processMod } from './process-module.js';

/**
 * Track C process v0 (`packages/kernel/src/process.ts`), against both adapters: a process job's run
 * records who started it, holds the entity its operation addresses, and runs each step as that
 * person, re-checked before the step. The hold covers the entities its declaration `holds`, admits what
 * the lifecycle admits while it waits, and sees a write that announces nothing.
 *
 * A scope per test: `runDueJobs` drives a whole scope.
 */
export function processContractSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`process v0 (Track C): ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t = tenantId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    /** Holds the start key through the `approver` role, and may write documents. */
    const starter: PrincipalId = principalId.parse(ulid());
    /** May write documents, and start nothing. */
    const other: PrincipalId = principalId.parse(ulid());
    /** May start a process, and write nothing. */
    const outsider: PrincipalId = principalId.parse(ulid());

    const newScope = async (): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      const node = { tenantId: t, scopeId: s };
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'process-vertical' });
      await host.admin.activateScope(staff, t, s);
      for (const who of [starter, other]) {
        await host.admin.grant(staff, { principalId: who, permission: PROCESS_WRITE_KEY as PermissionKey, node, grantedBy: who });
      }
      await host.admin.grant(staff, { principalId: outsider, permission: PROCESS_START_KEY as PermissionKey, node, grantedBy: outsider });
      await host.admin.assignRole(staff, { principalId: starter, roleKey: 'approver', node });
      await call(s, starter, 'proc/add-doc', { docId: 'd1', title: 'A' });
      return s;
    };
    const call = async (s: ScopeId, as: PrincipalId, op: string, input: Record<string, unknown>) =>
      (await host.getScope(as, t, s)).invoke(op, input);
    const start = (s: ScopeId, input: { job?: string; instance?: string; title?: string; noteId?: string }, as: PrincipalId = starter) =>
      call(s, as, 'proc/start', { job: 'proc-rename', instance: 'i1', docId: 'd1', title: 'B', ...input }) as Promise<JobStarted>;
    const refusal = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (err) {
        return { code: errorCodeOf(err), reason: (err as { extensions?: { reason?: string } }).extensions?.reason };
      }
      throw new Error('not refused');
    };
    const title = async (s: ScopeId) => ((await call(s, other, 'proc/read-doc', { docId: 'd1' })) as { title: string }).title;

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(processMod);
      const rename = async (pass: Parameters<Parameters<ScopeHost['registerJob']>[2]>[0]) => {
        const { docId, title: next } = pass.payload as { docId: string; title: string };
        await pass.step('rename', async () => (await pass.scope()).invoke('proc/rename-doc', { docId, title: next }));
        return { done: true };
      };
      host.registerJob(PROCESS_MODULE_ID as never, 'proc-rename', rename);
      host.registerJob(PROCESS_MODULE_ID as never, 'proc-brief', rename);
      host.registerJob(PROCESS_MODULE_ID as never, 'proc-pair', rename);
      await host.admin.createTenant(staff, { id: t, slug: 'process', name: 'Process' });
      await host.admin.grantEntitlement(staff, t, 'process');
      await host.admin.defineRole(staff, t, { key: 'approver', permissions: [PROCESS_START_KEY as PermissionKey], source: 'vertical' });
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it('runs its step as the starter while the hold refuses every other writer, and releases it when done', async () => {
      const s = await newScope();
      const run = await start(s, {});
      const [started] = await host.jobRuns(t, s);
      expect(started).toMatchObject({
        id: run.runId,
        startedBy: starter,
        hold: { entity: { entityType: 'pdoc', entityId: 'd1' }, until: expect.any(String) },
      });
      // Another writer is refused while the process holds the document — one that announces nothing
      // too, and a comment this process does not admit; a read is not.
      const held = { code: 'conflict', reason: ENTITY_HELD };
      expect(await refusal(() => call(s, other, 'proc/rename-doc', { docId: 'd1', title: 'X' }))).toEqual(held);
      expect(await refusal(() => call(s, other, 'proc/touch-doc', { docId: 'd1', title: 'X' }))).toEqual(held);
      expect(await refusal(() => call(s, other, 'proc/comment-doc', { docId: 'd1' }))).toEqual(held);
      expect(await title(s)).toBe('A');

      expect(await host.runDueJobs(t, s)).toMatchObject({ completed: 1 });
      // The step's write is the starter's: their door, their check, their name on the event.
      expect(await title(s)).toBe('B');
      expect(await call(s, other, 'proc/renamed-by', { docId: 'd1' })).toEqual({ actors: [starter] });
      // Done: the hold is gone with the run.
      await call(s, other, 'proc/rename-doc', { docId: 'd1', title: 'C' });
      expect(await title(s)).toBe('C');
    });

    it('holds the entities its declaration names beside the addressed one, and admits what the lifecycle admits while it waits', async () => {
      const s = await newScope();
      await start(s, { job: 'proc-pair', noteId: 'n1' });
      expect((await host.jobRuns(t, s))[0]).toMatchObject({ heldAlso: [{ entityType: 'pnote', entityId: 'n1' }] });
      // `admits` names `proc/edit-note` (the document's lifecycle), which frees the document only, never the note.
      expect(await refusal(() => call(s, other, 'proc/edit-note', { noteId: 'n1' }))).toEqual({ code: 'conflict', reason: ENTITY_HELD });
      await call(s, other, 'proc/comment-doc', { docId: 'd1' });
      // Another process on another document is refused for the note alone.
      const second = { job: 'proc-pair', instance: 'i2', docId: 'd2', title: 'B', noteId: 'n1' };
      expect(await refusal(() => call(s, starter, 'proc/start', second))).toEqual({ code: 'conflict', reason: ENTITY_HELD });
      expect(await host.runDueJobs(t, s)).toMatchObject({ completed: 1 });
      await call(s, other, 'proc/edit-note', { noteId: 'n1' });
    });

    it('takes a hold only for someone who may write the entity, once per entity, and never joins another person’s process', async () => {
      const s = await newScope();
      expect(await refusal(() => start(s, {}, outsider))).toMatchObject({ code: 'permission_denied' });
      await start(s, {});
      expect(await refusal(() => start(s, { instance: 'i2' }))).toEqual({ code: 'conflict', reason: ENTITY_HELD });
      await host.admin.assignRole(staff, { principalId: other, roleKey: 'approver', node: { tenantId: t, scopeId: s } });
      expect(await refusal(() => start(s, {}, other))).toEqual({ code: 'conflict', reason: 'process_started_by_another' });
      expect((await host.jobRuns(t, s)).length).toBe(1);
    });

    it('is never started by a call that is not the person’s own', async () => {
      const s = await newScope();
      // Delegated: the steps would run with the person's whole grants, past the ceiling.
      const delegated = await host.getScope(starter, t, s, { delegation: { actor: 'client-process', scope: [PROCESS_START_KEY, PROCESS_WRITE_KEY] } });
      const refused = await refusal(() => delegated.invoke('proc/start', { job: 'proc-rename', instance: 'i1', docId: 'd1', title: 'B' }));
      expect(refused).toEqual({ code: 'forbidden', reason: 'process_start_not_own' });
      expect(await host.jobRuns(t, s)).toEqual([]);
    });

    it('fails without a retry when the starter lost the start key, and frees the entity', async () => {
      const s = await newScope();
      await start(s, {});
      await host.admin.unassignRole(staff, { principalId: starter, roleKey: 'approver', node: { tenantId: t, scopeId: s } });
      expect(await host.runDueJobs(t, s)).toMatchObject({ failed: 1 });
      const [run] = await host.jobRuns(t, s);
      expect(run).toMatchObject({ status: 'failed', lastError: PROCESS_STARTER_REFUSED_NOTE });
      expect(await title(s)).toBe('A');
      await call(s, other, 'proc/rename-doc', { docId: 'd1', title: 'C' });
      expect(await title(s)).toBe('C');
    });

    it('lets a lapsed hold go, and fails the process at its next step rather than act on what others changed', async () => {
      const s = await newScope();
      await start(s, { job: 'proc-brief' });
      // The declared hold is one millisecond: past it, the entity is anyone's again.
      await new Promise((r) => setTimeout(r, 5));
      await call(s, other, 'proc/rename-doc', { docId: 'd1', title: 'C' });
      expect(await host.runDueJobs(t, s)).toMatchObject({ failed: 1 });
      expect((await host.jobRuns(t, s))[0]).toMatchObject({ status: 'failed', lastError: PROCESS_HOLD_EXPIRED_NOTE });
      expect(await title(s)).toBe('C');
    });
  });
}
