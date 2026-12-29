import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import {
  dataSubjectId,
  errorCodeOf,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type PermissionKey,
  type PrincipalId,
  type ScopeId,
  type VerticalCaller,
} from '@substrat-run/contracts';
import {
  CANCELLED_JOB_NOTE,
  ENTITY_HELD,
  PROCESS_APPROVAL_DENIED_NOTE,
  PROCESS_APPROVER_REFUSED_NOTE,
  PROCESS_COMPENSATION_FAILED_NOTE,
  PROCESS_DEADLINE_NOTE,
  PROCESS_ENTITY_CHANGED_NOTE,
  PROCESS_HOLD_EXPIRED_NOTE,
  PROCESS_NEEDS_ACTION_NOTE,
  PROCESS_NOT_COMPENSATED_NOTE,
  PROCESS_STARTER_REFUSED_NOTE,
  PROCESS_STEP_ABANDONED_NOTE,
  PROCESS_UNDO_NOT_APPLIED_NOTE,
  ulid,
  type JobPassContext,
  type JobStarted,
  type ScopeHost,
} from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { PROCESS_LATE_MS, PROCESS_MODULE_ID, PROCESS_PEER, QUEUED_PROCESS_PEER, PROCESS_SIGN_KEY, PROCESS_START_KEY, PROCESS_WRITE_KEY, processMod } from './process-module.js';

/**
 * Track C process v0 (`packages/kernel/src/process.ts`), against both adapters: a process job's run
 * records who started it, holds the entity its operation addresses, and runs each step as that
 * person, re-checked before the step. A step may wait for another person's approval and run as
 * them; a process that fails for good undoes its steps as the app; a step that is not safe to repeat
 * waits for the starter when its outcome is unknown.
 * The hold covers the entities its declaration `holds`, admits what the lifecycle admits while it
 * waits, and sees a write that announces nothing.
 *
 * Process v1 holds on every host: a write the hold admitted fails the process at its next step, and
 * one that holds nothing has a deadline.
 *
 * A scope per test: `runDueJobs` drives a whole scope.
 */
export function processContractSuite(
  adapterName: string,
  makeFixture: () => Promise<ScopeHostFixture>,
  options?: { simulateOldApprovalRpc(scope: ScopeId): void },
): void {
  describe(`process v0 (Track C): ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t = tenantId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    /** Holds the start key through the `approver` role, and may write documents and sign. */
    const starter: PrincipalId = principalId.parse(ulid());
    /** May write documents, and start nothing. */
    const other: PrincipalId = principalId.parse(ulid());
    /** May start a process, and write nothing. */
    const outsider: PrincipalId = principalId.parse(ulid());
    /** May write documents and sign off a process, and start nothing. */
    const signer: PrincipalId = principalId.parse(ulid());
    /** `proc-once`'s step not safe to repeat: whether it fails without saying if it took effect, and how often it ran. */
    let flaky = false;
    let sends = 0;
    const losePublishResult = new Set<ScopeId>();
    const revokePeerAfterDraft = new Set<ScopeId>();
    const catchHaltAfterDraft = new Set<ScopeId>();
    /** The scopes whose `proc-unheld-late` step body ran: its re-check had let it through. */
    const lateStepRan = new Set<ScopeId>();
    /** A title that names the handler's first step '' instead: `pass.step` admits an empty name. */
    const UNNAMED_STEP = '(an unnamed step)';

    const newScope = async (): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      const node = { tenantId: t, scopeId: s };
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'process-vertical' });
      await host.admin.activateScope(staff, t, s);
      for (const who of [starter, other, signer]) {
        await host.admin.grant(staff, { principalId: who, permission: PROCESS_WRITE_KEY as PermissionKey, node, grantedBy: who });
      }
      // The starter may sign too, so refusing them their own sign-off is the rule, not a missing key.
      await host.admin.grant(staff, { principalId: starter, permission: PROCESS_SIGN_KEY as PermissionKey, node, grantedBy: starter });
      await host.admin.assignRole(staff, { principalId: signer, roleKey: 'signer', node });
      await host.admin.grant(staff, { principalId: outsider, permission: PROCESS_START_KEY as PermissionKey, node, grantedBy: outsider });
      await host.admin.assignRole(staff, { principalId: starter, roleKey: 'approver', node });
      await call(s, starter, 'proc/add-doc', { docId: 'd1', title: 'A' });
      return s;
    };
    const call = async (s: ScopeId, as: PrincipalId, op: string, input: Record<string, unknown>) =>
      (await host.getScope(as, t, s)).invoke(op, input);
    const start = (s: ScopeId, input: { job?: string; instance?: string; title?: string; noteId?: string; holdless?: boolean }, as: PrincipalId = starter) =>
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
    const answer = (s: ScopeId, as: PrincipalId, approved: boolean, job = 'proc-signed') =>
      call(s, as, 'proc/answer', { job, instance: 'i1', docId: 'd1', approved });
    const resolve = (s: ScopeId, as: PrincipalId, outcome: 'retry' | 'abandon') =>
      call(s, as, 'proc/resolve', { job: 'proc-once', instance: 'i1', docId: 'd1', step: 'send', outcome });
    const renamedBy = async (s: ScopeId) => ((await call(s, other, 'proc/renamed-by', { docId: 'd1' })) as { actors: unknown[] }).actors;
    const lastRun = async (s: ScopeId) => (await host.jobRuns(t, s))[0];
    /**
     * Moves the platform's clock just past `until` without waiting, on both hosts: a Durable Object
     * reads the same `Date` as the test. A hold then lapses on the test's word, never on how fast the
     * machine ran the part before it. `afterEach` gives the real clock back.
     */
    const pastHold = (until: string) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.parse(until) + 1);
    };
    /** §6 row 30: what the outbox carries out of the scope about one run, as the drain reads it. */
    const runEvents = async (s: ScopeId, runId: string) =>
      (await host.admin.readUndrainedEvents(staff, t, s, 500)).filter(
        (e) => e.entity.entityType === 'job-run' && e.entity.entityId === runId,
      );
    /** D-92: who renamed or restored a document, and the trace each write carries. */
    const writesOf = async (s: ScopeId) =>
      (await host.admin.readUndrainedEvents(staff, t, s, 500))
        .filter((e) => e.type === 'pdoc.renamed')
        .map((e) => [e.actor, e.traceId ?? null]);
    const kindOf = (e: { payload?: unknown }) => (e.payload as { kind?: string } | null | undefined)?.kind;
    const ledger = async (s: ScopeId, runId: string) =>
      ((await call(s, other, 'proc/ledger', { runId })) as { steps: { step: string; result: string | null }[] }).steps;

    afterEach(() => {
      vi.useRealTimers();
    });

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(processMod);
      const rename = async (pass: Parameters<Parameters<ScopeHost['registerJob']>[2]>[0]) => {
        const { docId, title: next } = pass.payload as { docId: string; title: string };
        await pass.step(next === UNNAMED_STEP ? '' : 'rename', async () => (await pass.scope()).invoke('proc/rename-doc', { docId, title: next }));
        return { done: true };
      };
      host.registerJob(PROCESS_MODULE_ID as never, 'proc-rename', rename);
      host.registerJob(PROCESS_MODULE_ID as never, 'proc-brief', rename);
      host.registerJob(PROCESS_MODULE_ID as never, 'proc-pair', rename);
      host.registerJob(PROCESS_MODULE_ID as never, 'proc-unheld-brief', rename);
      // Rule 11: the step's re-check has passed when its body runs; it waits out the deadline, then invokes.
      host.registerJob(PROCESS_MODULE_ID as never, 'proc-unheld-late', async (pass) => {
        const { docId, title: next } = pass.payload as { docId: string; title: string };
        await pass.step('rename', async () => {
          const door = await pass.scope();
          lateStepRan.add(door.scopeId);
          const run = (await host.jobRuns(t, door.scopeId)).find((r) => r.job === 'proc-unheld-late')!;
          pastHold(new Date(Date.parse(run.startedAt) + PROCESS_LATE_MS).toISOString());
          return door.invoke('proc/rename-doc', { docId, title: next });
        });
        return { done: true };
      });
      // The step's re-check has passed when its body runs; an admitted retitle commits before its invoke.
      host.registerJob(PROCESS_MODULE_ID as never, 'proc-raced', async (pass) => {
        const { docId, title: next } = pass.payload as { docId: string; title: string };
        await pass.step('rename', async () => {
          const door = await pass.scope();
          await call(door.scopeId, other, 'proc/touch-doc', { docId, title: 'C' });
          return door.invoke('proc/rename-doc', { docId, title: next });
        });
        return { done: true };
      });
      /**
       * Rename the document to a draft as the starter, undone by restoring it as the app; then `finish`.
       * The door is opened, and read through, BEFORE the first step, deliberately: a pass refused
       * before its handler throws at that read, and must still undo the draft it never reaches.
       */
      const drafted = (finish: (pass: JobPassContext, docId: string, title: string) => Promise<unknown>) => async (pass: JobPassContext) => {
        const { docId, title: next } = pass.payload as { docId: string; title: string };
        const door = await pass.scope();
        await door.invoke('proc/read-doc', { docId });
        await pass.step(
          next === UNNAMED_STEP ? '' : 'draft',
          async () => {
            const draft = await door.invoke<{ previous: string | null }>('proc/rename-doc', { docId, title: `${next} (draft)` });
            if (catchHaltAfterDraft.has(door.scopeId)) {
              try {
                await pass.approval('sign');
              } catch {
                // Job code may catch the halt. Its cached starter door must still stop new calls.
                try { await door.invoke('proc/rename-doc', { docId, title: 'wrote after halt' }); } catch { /* expected */ }
              }
            }
            return draft;
          },
          undefined,
          { compensate: (draft) => ({ operation: 'proc/restore-doc', input: { docId, title: draft.previous ?? '' } }) },
        );
        if (revokePeerAfterDraft.delete(door.scopeId)) {
          await host.admin.revokeFromPeer(staff, { vertical: PROCESS_PEER, node: { tenantId: t, scopeId: door.scopeId }, reason: 'incident' });
        }
        await finish(pass, docId, next);
        return { done: true };
      };
      const signedOff = drafted(async (pass, docId, next) => {
        const signed = await pass.approval('sign');
        await pass.step('publish', async () => {
          const door = await signed.scope();
          const result = await door.invoke('proc/rename-doc', { docId, title: next }, { idempotencyKey: `${pass.run.id}:publish` });
          if (losePublishResult.delete(door.scopeId)) throw new Error('test: publish committed, step result lost');
          return result;
        });
      });
      host.registerJob(PROCESS_MODULE_ID as never, 'proc-lapsing', signedOff);
      host.registerJob(PROCESS_MODULE_ID as never, 'proc-unheld', signedOff);
      host.registerJob(
        PROCESS_MODULE_ID as never,
        'proc-twice',
        drafted(async (pass, docId, next) => {
          await pass.step(
            'tag',
            async () => (await pass.scope()).invoke<{ previous: string | null }>('proc/rename-doc', { docId, title: `${next} (tagged)` }),
            undefined,
            { compensate: (tag) => ({ operation: 'proc/restore-doc', input: { docId, title: tag.previous ?? '' } }) },
          );
          const signed = await pass.approval('sign');
          await pass.step('publish', async () => (await signed.scope()).invoke('proc/rename-doc', { docId, title: next }));
        }),
        { baseDelayMs: 0 },
      );
      // `proc-signed` with a second undoable step, on the note: its undo addresses another entity than
      // the document, so a change the hold admitted on the document does not hold it back.
      host.registerJob(
        PROCESS_MODULE_ID as never,
        'proc-admits',
        drafted(async (pass, docId, next) => {
          await pass.step(
            'note',
            async () => (await pass.scope()).invoke('proc/edit-note', { noteId: 'n1' }),
            undefined,
            { compensate: () => ({ operation: 'proc/edit-note', input: { noteId: 'n1' } }) },
          );
          // Declared against the note, the undo also retitles the document: what it announces is judged.
          await pass.step(
            'cross',
            async () => (await pass.scope()).invoke('proc/edit-note', { noteId: 'n2' }),
            undefined,
            { compensate: () => ({ operation: 'proc/undo-note', input: { noteId: 'n2', docId, title: 'undone over C' } }) },
          );
          const signed = await pass.approval('sign');
          await pass.step('publish', async () => (await signed.scope()).invoke('proc/rename-doc', { docId, title: next }));
        }),
      );
      host.registerJob(
        PROCESS_MODULE_ID as never,
        'proc-signed',
        signedOff,
        // A failed compensation is due again at once, so a test need not wait out a backoff.
        { baseDelayMs: 0 },
      );
      host.registerJob(
        PROCESS_MODULE_ID as never,
        'proc-once',
        drafted(async (pass, docId, next) => {
          await pass.step(
            'send',
            async () => {
              sends += 1;
              if (flaky) throw new Error('connection reset');
              return (await pass.scope()).invoke('proc/rename-doc', { docId, title: next });
            },
            undefined,
            { repeatSafe: false },
          );
        }),
      );
      await host.admin.createTenant(staff, { id: t, slug: 'process', name: 'Process' });
      await host.admin.grantEntitlement(staff, t, 'process');
      await host.admin.defineRole(staff, t, { key: 'approver', permissions: [PROCESS_START_KEY as PermissionKey], source: 'vertical' });
      await host.admin.defineRole(staff, t, { key: 'signer', permissions: [PROCESS_SIGN_KEY as PermissionKey], source: 'vertical' });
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

    it('tells the call which process it started once it commits, and its retry the same one, and lets the starter or a start-key holder follow it (D-90)', async () => {
      const s = await newScope();
      const startCall = async () => {
        const heard: { job: string; runId: string }[] = [];
        const answer = (await (await host.getScope(starter, t, s)).invoke(
          'proc/start',
          { job: 'proc-rename', instance: 'i1', docId: 'd1', title: 'B' },
          { idempotencyKey: 'wait-1', onProcessStarted: (started) => heard.push(started) },
        )) as JobStarted;
        return { answer, heard };
      };
      const { answer: run, heard } = await startCall();
      expect(heard).toEqual([{ job: 'proc-rename', runId: run.runId }]);
      // A retry under the key is answered from the recording, and follows the run the call started.
      expect((await startCall()).heard).toEqual(heard);
      expect(await host.jobRuns(t, s)).toHaveLength(1);
      const status = async (as: PrincipalId, runId = run.runId) => (await host.getScope(as, t, s)).runStatus!(runId);
      expect(await status(starter)).toEqual({ id: run.runId, job: 'proc-rename', status: 'running', startedAt: expect.any(String), endedAt: null });
      // The start key on the held document reads it too; a writer without it, and a run that is not
      // there, read the same nothing.
      expect(await status(outsider)).toMatchObject({ status: 'running' });
      expect(await status(other)).toBeNull();
      expect(await status(starter, ulid())).toBeNull();

      expect(await host.runDueJobs(t, s)).toMatchObject({ completed: 1 });
      expect(await status(starter)).toMatchObject({ status: 'done', endedAt: expect.any(String) });
    });

    it('tells the call, and its retry, nothing of a start its sub-transaction rolled back (D-90)', async () => {
      const s = await newScope();
      const startCall = async () => {
        const heard: { job: string; runId: string }[] = [];
        const answer = (await (await host.getScope(starter, t, s)).invoke(
          'proc/start',
          { job: 'proc-rename', instance: 'i1', docId: 'd1', title: 'B', retried: true },
          { idempotencyKey: 'wait-2', onProcessStarted: (started) => heard.push(started) },
        )) as JobStarted;
        return { answer, heard };
      };
      const { answer, heard } = await startCall();
      expect(heard).toEqual([{ job: 'proc-rename', runId: answer.runId }]);
      expect((await startCall()).heard).toEqual(heard);
    });

    it('holds the entities its declaration names beside the addressed one, admits what the lifecycle admits while it waits, and does not go on over what that changed', async () => {
      const s = await newScope();
      await start(s, { job: 'proc-pair', noteId: 'n1' });
      expect((await host.jobRuns(t, s))[0]).toMatchObject({ heldAlso: [{ entityType: 'pnote', entityId: 'n1' }] });
      // `admits` names `proc/edit-note` (the document's lifecycle), which frees the document only, never the note.
      expect(await refusal(() => call(s, other, 'proc/edit-note', { noteId: 'n1' }))).toEqual({ code: 'conflict', reason: ENTITY_HELD });
      // An admitted retitle that announces nothing passes the hold, and the run sees it all the same.
      await call(s, other, 'proc/touch-doc', { docId: 'd1', title: 'C' });
      // Another process on another document is refused for the note alone.
      const second = { job: 'proc-pair', instance: 'i2', docId: 'd2', title: 'B', noteId: 'n1' };
      expect(await refusal(() => call(s, starter, 'proc/start', second))).toEqual({ code: 'conflict', reason: ENTITY_HELD });
      // Process v1: the version is checked on resume, so the rename never lands over the retitle.
      expect(await host.runDueJobs(t, s)).toMatchObject({ failed: 1 });
      expect(await lastRun(s)).toMatchObject({ status: 'failed', lastError: `${PROCESS_ENTITY_CHANGED_NOTE}: 'proc/touch-doc'` });
      expect(await title(s)).toBe('C');
      await call(s, other, 'proc/edit-note', { noteId: 'n1' });
    });

    it('takes its failure path when a write it admitted changed the entity while it waited, and never undoes over that write', async () => {
      const s = await newScope();
      await start(s, { job: 'proc-admits' });
      expect(await host.runDueJobs(t, s)).toMatchObject({ waiting: 1 });
      expect(await title(s)).toBe('B (draft)');
      // A retitle is legal while the document waits, so the hold lets it through, and records it.
      await call(s, other, 'proc/touch-doc', { docId: 'd1', title: 'C' });
      await answer(s, signer, true, 'proc-admits');
      expect(await host.runDueJobs(t, s)).toMatchObject({ failed: 1 });
      // The approved step never ran. Restoring the draft's 'A' would replace 'C', and so would the
      // note undo that also retitles the document, so both are left for a person; the plain note undo
      // addresses another entity, and ran (it is not named).
      expect(await lastRun(s)).toMatchObject({
        status: 'failed',
        lastError:
          `${PROCESS_ENTITY_CHANGED_NOTE}: 'proc/touch-doc'; ${PROCESS_NEEDS_ACTION_NOTE}: ${PROCESS_UNDO_NOT_APPLIED_NOTE} ` +
          `(step 'cross': proc/undo-note on pdoc:d1, changed by 'proc/touch-doc'; ` +
          `step 'draft': proc/restore-doc on pdoc:d1, changed by 'proc/touch-doc')`,
      });
      expect(await title(s)).toBe('C');
    });

    it('refuses its own step when an admitted write committed after the step was re-checked, and never writes over it', async () => {
      const s = await newScope();
      await start(s, { job: 'proc-raced' });
      expect(await host.runDueJobs(t, s)).toMatchObject({ failed: 1 });
      expect(await lastRun(s)).toMatchObject({ status: 'failed', lastError: `${PROCESS_ENTITY_CHANGED_NOTE}: 'proc/touch-doc'` });
      expect(await title(s)).toBe('C');
    });

    it('bounds a process that holds nothing by a deadline: due again by it while it waits, and failed once it passed', async () => {
      const s = await newScope();
      await start(s, { job: 'proc-unheld', holdless: true });
      expect(await host.runDueJobs(t, s)).toMatchObject({ waiting: 1 });
      const waiting = (await host.jobRuns(t, s)).find((r) => r.job === 'proc-unheld')!;
      // It holds nothing, and its next re-check is its deadline — the declared minute — not the hourly one.
      expect(waiting).toMatchObject({ status: 'running', hold: null });
      expect(Date.parse(waiting.nextAttemptAt!)).toBe(Date.parse(waiting.startedAt) + 60_000);

      // Another, whose declared deadline is one millisecond, fails at its first step past it.
      await start(s, { job: 'proc-unheld-brief', instance: 'i2', holdless: true });
      await new Promise((r) => setTimeout(r, 5));
      expect(await host.runDueJobs(t, s)).toMatchObject({ failed: 1 });
      const brief = (await host.jobRuns(t, s)).find((r) => r.job === 'proc-unheld-brief');
      expect(brief).toMatchObject({ status: 'failed', lastError: PROCESS_DEADLINE_NOTE });
    });

    it('counts only the writes an operation kept: one a rolled-back ctx.atomic undid is neither refused by a hold nor taken for a change', async () => {
      // Rule 9: the hold watches an operation that addresses the held document, and a write it rolled
      // back itself is not a write to it.
      const held = await newScope();
      await start(held, {});
      await call(held, other, 'proc/touch-undone', { docId: 'd1', title: 'X' });
      expect(await title(held)).toBe('A');
      // Rule 10: the same call admitted by the lifecycle marks nothing, so the process goes on.
      const admitted = await newScope();
      await start(admitted, { job: 'proc-pair', noteId: 'n1' });
      await call(admitted, other, 'proc/touch-undone', { docId: 'd1', title: 'X' });
      expect(await host.runDueJobs(t, admitted)).toMatchObject({ completed: 1 });
      expect(await title(admitted)).toBe('B');
    });

    it('refuses a step its re-check let through once the deadline passed before its invoke, and writes nothing', async () => {
      // The deadline is the platform's clock, read in the invoke's own transaction, which a host option
      // cannot move on the Durable Object: the step moves `Date` past it between its re-check and its invoke.
      const s = await newScope();
      await start(s, { job: 'proc-unheld-late', holdless: true });
      expect(await host.runDueJobs(t, s)).toMatchObject({ failed: 1 });
      expect(lateStepRan.has(s)).toBe(true);
      expect(await lastRun(s)).toMatchObject({ status: 'failed', lastError: PROCESS_DEADLINE_NOTE });
      expect(await title(s)).toBe('A');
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

    // The kernel's `process.ts` rule 12, a proposed K-77 amendment: another app starts one by a queued call.
    const app: VerticalCaller = { vertical: QUEUED_PROCESS_PEER, scope: scopeId.parse(ulid()) };
    const startAsApp = async (s: ScopeId, queued: boolean) =>
      (await host.getVerticalScope(app, t, s)).invoke('proc/start', { job: 'proc-rename', instance: 'i1', docId: 'd1', title: 'B' }, queued ? { queued: true } : undefined) as Promise<JobStarted>;

    it('rolls back distinct queued starts but permits joining the same run', async () => {
      const s = await newScope();
      const stub = await host.getVerticalScope(app, t, s);
      const heard: string[] = [];
      const startTwice = (secondInstance: string) => stub.invoke('proc/start', {
        job: 'proc-unheld', instance: 'i1', secondInstance, holdless: true, docId: 'd1', title: 'B',
      }, { queued: true, onProcessStarted: (run) => heard.push(run.runId) });
      expect(await refusal(() => startTwice('i2'))).toMatchObject({ code: 'conflict', reason: 'multiple_queued_processes' });
      expect(await host.jobRuns(t, s)).toEqual([]);
      expect(heard).toEqual([]);
      const answer = await startTwice('i1') as JobStarted;
      expect([...new Set(heard)]).toEqual([answer.runId]);
    });

    it('is started by another app only on a queued call, runs each step as that app, and stops at the next step once its grant is revoked', async () => {
      const s = await newScope();
      expect(await refusal(() => startAsApp(s, false))).toEqual({ code: 'forbidden', reason: 'process_start_not_queued' });
      const { runId } = await startAsApp(s, true);
      expect(await lastRun(s)).toMatchObject({ status: 'running', startedBy: `vertical:${QUEUED_PROCESS_PEER}@${app.scope}` });
      // The person's status address never answers for it, though the starter holds the start key on
      // the held entity; the app reads it through its own door.
      expect(await (await host.getScope(starter, t, s)).runStatus!(runId)).toBeNull();
      const asApp = await host.getVerticalScope(app, t, s);
      expect(asApp.attachments).toBeUndefined(); // #3140: a peer's stub carries no person's files
      expect(await asApp.runStatus!(runId)).toMatchObject({ id: runId, status: 'running' });
      expect(await host.runDueJobs(t, s)).toMatchObject({ completed: 1 });
      expect(await asApp.runStatus!(runId)).toMatchObject({ status: 'done' });
      expect(await title(s)).toBe('B');
      expect(await renamedBy(s)).toEqual([expect.objectContaining({ vertical: QUEUED_PROCESS_PEER })]);

      const revoked = await newScope();
      await startAsApp(revoked, true);
      await host.admin.revokeFromPeer(staff, { vertical: QUEUED_PROCESS_PEER, node: { tenantId: t, scopeId: revoked }, reason: 'stop it' });
      expect(await host.runDueJobs(t, revoked)).toMatchObject({ failed: 1 });
      expect(await lastRun(revoked)).toMatchObject({ status: 'failed', lastError: PROCESS_STARTER_REFUSED_NOTE });
      expect(await title(revoked)).toBe('A');
    });

    describe('started by a peer call carrying the person (K-77 as amended 2026-12-11)', () => {
      const through = (s: ScopeId, scope: string[]) =>
        host.getScope(starter, t, s, { delegation: { actor: 'client-peer', scope, via: { vertical: PROCESS_PEER, scope: scopeId.parse(ulid()) } } });

      it('runs as the person under that call’s ceiling, which a direct start of theirs does not join', async () => {
        const s = await newScope();
        await (await through(s, [PROCESS_START_KEY, PROCESS_WRITE_KEY])).invoke('proc/start', { job: 'proc-rename', instance: 'i1', docId: 'd1', title: 'B' });
        expect(await refusal(() => start(s, {}))).toEqual({ code: 'conflict', reason: 'process_started_by_another' });
        expect(await host.runDueJobs(t, s)).toMatchObject({ completed: 1 });
        expect(await title(s)).toBe('B');
        expect(await renamedBy(s)).toEqual([starter]);
      });

      it('replays a keyed start only for the same calling install', async () => {
        const s = await newScope();
        const first = await through(s, [PROCESS_START_KEY, PROCESS_WRITE_KEY]);
        const second = await through(s, [PROCESS_START_KEY, PROCESS_WRITE_KEY]);
        const heard: string[] = [];
        const invoke = (door: typeof first) => door.invoke('proc/start',
          { job: 'proc-rename', instance: 'i1', docId: 'd1', title: 'B' },
          { idempotencyKey: 'peer-retry', onProcessStarted: (run) => heard.push(run.runId) });
        const run = await invoke(first) as JobStarted;
        expect(await refusal(() => invoke(second))).toEqual({ code: 'conflict', reason: 'process_started_by_another' });
        expect(heard).toEqual([run.runId]);
        expect(await invoke(first)).toEqual(run);
        expect(heard).toEqual([run.runId, run.runId]);
        expect(await host.jobRuns(t, s)).toHaveLength(1);
      });

      it('starts none for a person who holds the start key only through roles carried with the call (D-96)', async () => {
        // A step re-checks the person without those roles, so such a run could only fail once started.
        const s = await newScope();
        await host.admin.defineRole(staff, t, {
          key: 'carried-starter',
          permissions: [PROCESS_START_KEY as PermissionKey, PROCESS_WRITE_KEY as PermissionKey],
          source: 'vertical',
        });
        const carrier = principalId.parse(ulid());
        const stub = await host.getScope(carrier, t, s, {
          delegation: { actor: 'client-peer', scope: [PROCESS_START_KEY, PROCESS_WRITE_KEY], via: { vertical: PROCESS_PEER, scope: scopeId.parse(ulid()) }, roles: ['carried-starter'] },
        });
        expect(await refusal(() => stub.invoke('proc/start', { job: 'proc-rename', instance: 'i1', docId: 'd1', title: 'B' }))).toMatchObject({ code: 'permission_denied' });
        expect(await host.jobRuns(t, s)).toEqual([]);
      });

      it('refuses the send callback itself when the peer is revoked after the draft commits', async () => {
        const s = await newScope();
        sends = 0;
        revokePeerAfterDraft.add(s);
        await (await through(s, [PROCESS_START_KEY, PROCESS_WRITE_KEY])).invoke('proc/start', {
          job: 'proc-once', instance: 'i1', docId: 'd1', title: 'B',
        });
        await host.runDueJobs(t, s);
        expect(revokePeerAfterDraft.has(s)).toBe(false);
        expect(sends).toBe(0);
        expect(await lastRun(s)).not.toMatchObject({ status: 'done' });
      });

      it('runs no step the ceiling leaves out, nor one while the peer is switched off', async () => {
        const narrow = await newScope();
        await (await through(narrow, [PROCESS_START_KEY])).invoke('proc/start', { job: 'proc-rename', instance: 'i1', docId: 'd1', title: 'B', holdless: true });
        await host.runDueJobs(t, narrow);
        expect(await title(narrow)).toBe('A');
        expect(await lastRun(narrow)).not.toMatchObject({ status: 'done' });

        const off = await newScope();
        await (await through(off, [PROCESS_START_KEY, PROCESS_WRITE_KEY])).invoke('proc/start', { job: 'proc-rename', instance: 'i1', docId: 'd1', title: 'B' });
        const peerSwitch = { vertical: PROCESS_PEER, node: { tenantId: t, scopeId: off }, reason: 'incident' };
        await host.admin.revokeFromPeer(staff, peerSwitch);
        await host.runDueJobs(t, off);
        expect(await title(off)).toBe('A');
        expect(await lastRun(off)).not.toMatchObject({ status: 'done' });
      });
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

    it('waits for an approval holding the entity, and runs the approved step as the approver, never the starter', async () => {
      const s = await newScope();
      await start(s, { job: 'proc-signed' });
      expect(await host.runDueJobs(t, s)).toMatchObject({ waiting: 1, failed: 0, retrying: 0 });
      expect(await title(s)).toBe('B (draft)');
      expect(await refusal(() => call(s, other, 'proc/rename-doc', { docId: 'd1', title: 'X' }))).toEqual({ code: 'conflict', reason: ENTITY_HELD });
      expect(await refusal(() => answer(s, starter, true))).toEqual({ code: 'forbidden', reason: 'process_self_approval' });
      expect(await refusal(() => answer(s, other, true))).toMatchObject({ code: 'permission_denied' });

      await answer(s, signer, true);
      expect(await host.runDueJobs(t, s)).toMatchObject({ completed: 1 });
      expect(await title(s)).toBe('B');
      expect(await renamedBy(s)).toEqual([starter, signer]);
    });

    it('re-checks an approval granted only on the document the process holds', async () => {
      const s = await newScope();
      await host.admin.grant(staff, {
        principalId: other,
        permission: PROCESS_SIGN_KEY as PermissionKey,
        node: { tenantId: t, scopeId: s },
        entity: { entityType: 'pdoc', entityId: 'd1' },
        grantedBy: other,
      });
      await start(s, { job: 'proc-signed' });
      await answer(s, other, true);
      expect(await host.runDueJobs(t, s)).toMatchObject({ completed: 1 });
      expect(await renamedBy(s)).toEqual([starter, other]);
    });

    it('fails on a denial, and undoes the steps before it as the app', async () => {
      const s = await newScope();
      await start(s, { job: 'proc-signed' });
      await host.runDueJobs(t, s);
      await answer(s, signer, false);
      expect(await host.runDueJobs(t, s)).toMatchObject({ failed: 1 });
      expect(await lastRun(s)).toMatchObject({ status: 'failed', lastError: expect.stringContaining(PROCESS_APPROVAL_DENIED_NOTE) });
      expect(await title(s)).toBe('A');
      expect(await renamedBy(s)).toEqual([starter, { system: PROCESS_MODULE_ID }]);
    });

    it('keeps its step ledger once done, and sends who acted out of the scope under the starting call’s trace (§6 row 30)', async () => {
      const s = await newScope();
      const trace = '4bf92f3577b34da6a3ce929d0e0e4736';
      const { runId } = (await (await host.getScope(starter, t, s)).invoke(
        'proc/start',
        { job: 'proc-signed', instance: 'i1', docId: 'd1', title: 'B' },
        { invocationId: ulid(), traceId: trace },
      )) as JobStarted;
      await host.runDueJobs(t, s);
      await answer(s, signer, true);
      expect(await host.runDueJobs(t, s)).toMatchObject({ completed: 1 });

      // Kept in the scope: the row that names a person. The memos and the kernel's bookkeeping go as before.
      expect((await ledger(s, runId)).map((r) => r.step)).toEqual([':approval:sign']);
      // And on the outbox: one record per act, the run's end last, every one under the starting call's trace.
      const events = await runEvents(s, runId);
      expect(events.map((e) => e.type)).toEqual(['job.step-recorded', 'job.step-recorded', 'job.step-recorded', 'job.run-ended']);
      expect(events.map((e) => e.traceId)).toEqual([trace, trace, trace, trace]);
      // D-92: what the steps themselves wrote carries it too, through the starter's door and the approver's.
      expect(await writesOf(s)).toEqual([[starter, trace], [signer, trace]]);
      const step = (name: string) => events.find((e) => (e.payload as { step?: string }).step === name);
      // The answer is the approver's, in the envelope as well as the payload.
      expect(step(':approval:sign')).toMatchObject({
        actor: signer,
        piiClass: 'pseudonymous',
        subjectId: signer,
        payload: { kind: 'approval', runId, approval: 'sign', by: signer, approved: true },
      });
      for (const name of ['draft', 'publish']) {
        expect(step(name)).toMatchObject({
          actor: { system: '@substrat-run/kernel' },
          subjectId: starter,
          payload: { kind: 'step', startedBy: starter, outcome: 'completed' },
        });
      }

      // Erasing the approver blanks what was said about them exactly as it blanks any pseudonymous row about
      // them (`noted`, the app's own): the payload goes, the envelope stays. On the outbox and in the kept ledger.
      await call(s, signer, 'proc/note-person', { subject: signer });
      const noted = async () =>
        (await host.admin.readUndrainedEvents(staff, t, s, 500)).find((e) => e.type === 'pperson.noted' && String(e.subjectId) === signer)!;
      const shape = (e: { actor: unknown; piiClass: string; subjectId?: unknown; payload?: unknown }) =>
        ({ actor: e.actor, piiClass: e.piiClass, subjectId: e.subjectId, erased: (e.payload ?? null) === null });
      expect(shape(step(':approval:sign')!)).toEqual({ ...shape(await noted()), erased: false });
      await host.admin.shredSubject(staff, t, s, dataSubjectId.parse(signer));
      const after = await runEvents(s, runId);
      const approvalAfter = after.find((e) => String(e.subjectId) === signer)!;
      expect(shape(approvalAfter)).toEqual({ actor: signer, piiClass: 'pseudonymous', subjectId: signer, erased: true });
      expect(shape(approvalAfter)).toEqual(shape(await noted()));
      // The starter's two step records, and the run's end, which names the person who started a process.
      expect(after.filter((e) => String(e.subjectId) === starter && e.payload != null).map((e) => e.type).sort()).toEqual(['job.run-ended', 'job.step-recorded', 'job.step-recorded']);
      expect((await ledger(s, runId)).find((r) => r.step === ':approval:sign')?.result).toContain('_substratRedacted');
    });

    it('records a started run’s hold terms and its trace in their own columns, each read back from one run', async () => {
      // The run's INSERT writes `hold_terms` and then `trace_id`: both are read back off one run, so a swap
      // shows as lost terms and a lost trace. Once from declared `holds`, once from a holdless deadline.
      const s = await newScope();
      const trace = '0af7651916cd43dd8448eb211c80319c';
      const traced = async (input: Record<string, unknown>) =>
        ((await (await host.getScope(starter, t, s)).invoke('proc/start', input, { invocationId: ulid(), traceId: trace })) as JobStarted).runId;
      const paired = await traced({ job: 'proc-pair', instance: 'i1', docId: 'd1', title: 'B', noteId: 'n1' });
      expect((await host.jobRuns(t, s)).find((r) => r.job === 'proc-pair')).toMatchObject({ heldAlso: [{ entityType: 'pnote', entityId: 'n1' }] });
      expect(await host.runDueJobs(t, s)).toMatchObject({ completed: 1 });
      expect((await runEvents(s, paired)).at(-1)).toMatchObject({ type: 'job.run-ended', traceId: trace });

      const unheld = await traced({ job: 'proc-unheld-brief', instance: 'i2', docId: 'd1', title: 'C', holdless: true });
      await new Promise((r) => setTimeout(r, 5));
      expect(await host.runDueJobs(t, s)).toMatchObject({ failed: 1 });
      // The deadline was read back off the terms: it is what failed the run.
      expect((await host.jobRuns(t, s)).find((r) => r.job === 'proc-unheld-brief')).toMatchObject({ lastError: PROCESS_DEADLINE_NOTE });
      expect((await runEvents(s, unheld)).at(-1)).toMatchObject({ type: 'job.run-ended', traceId: trace });
    });

    it('records a compensation as the app acting for the starter, and erasing the starter blanks their records', async () => {
      const s = await newScope();
      const { runId } = await start(s, { job: 'proc-signed' });
      await host.runDueJobs(t, s);
      await answer(s, signer, false);
      expect(await host.runDueJobs(t, s)).toMatchObject({ failed: 1 });

      const events = await runEvents(s, runId);
      expect(events.at(-1)?.type).toBe('job.run-ended');
      expect(events.find((e) => kindOf(e) === 'approval')).toMatchObject({ actor: signer, payload: { by: signer, approved: false } });
      expect(events.find((e) => kindOf(e) === 'compensation')).toMatchObject({
        actor: { system: PROCESS_MODULE_ID },
        subjectId: starter,
        payload: { kind: 'compensation', of: 'draft', operation: 'proc/restore-doc', as: `system:${PROCESS_MODULE_ID}`, onBehalfOf: starter },
      });
      // A start that carried no trace claims none, for the run's records and for what it wrote.
      expect(events.every((e) => (e.traceId ?? null) === null)).toBe(true);
      expect(await writesOf(s)).toEqual([[starter, null], [{ system: PROCESS_MODULE_ID }, null]]);

      await host.admin.shredSubject(staff, t, s, dataSubjectId.parse(starter));
      // The step records about the starter, and the run's end (its error text can be about them).
      expect((await runEvents(s, runId)).filter((e) => String(e.subjectId) === starter).map((e) => [e.type, e.payload ?? null])).toEqual([
        ['job.step-recorded', null], ['job.step-recorded', null], ['job.run-ended', null],
      ]);
      expect((await ledger(s, runId)).find((r) => r.step === ':compensated:draft')?.result).toContain('_substratRedacted');
    });

    it('undoes a step under the trace of the call that started the process (D-92)', async () => {
      const s = await newScope();
      const trace = '9c1185a5c5e9fc54612808977ee8f548';
      await (await host.getScope(starter, t, s)).invoke(
        'proc/start',
        { job: 'proc-signed', instance: 'i1', docId: 'd1', title: 'B' },
        { invocationId: ulid(), traceId: trace },
      );
      await host.runDueJobs(t, s);
      await answer(s, signer, false);
      expect(await host.runDueJobs(t, s)).toMatchObject({ failed: 1 });
      expect(await writesOf(s)).toEqual([[starter, trace], [{ system: PROCESS_MODULE_ID }, trace]]);
    });

    it('records a step with an empty name, and its compensation, like any other (§6 row 30)', async () => {
      const s = await newScope();
      const { runId } = await start(s, { title: UNNAMED_STEP });
      await host.runDueJobs(t, s);
      expect(await lastRun(s)).toMatchObject({ status: 'done' });
      expect((await runEvents(s, runId)).filter((e) => kindOf(e) === 'step').map((e) => e.payload)).toMatchObject([
        { step: '', outcome: 'completed', startedBy: starter },
      ]);

      const denied = await newScope();
      const signed = await start(denied, { job: 'proc-signed', title: UNNAMED_STEP });
      await host.runDueJobs(t, denied);
      await answer(denied, signer, false);
      expect(await host.runDueJobs(t, denied)).toMatchObject({ failed: 1 });
      const events = await runEvents(denied, signed.runId);
      expect(events.find((e) => kindOf(e) === 'step')).toMatchObject({ payload: { step: '', outcome: 'completed' } });
      expect(events.find((e) => kindOf(e) === 'compensation')).toMatchObject({
        payload: { step: ':compensated:', of: '', onBehalfOf: starter },
      });
    });

    it('never runs an approved step after its signer loses the approval key', async () => {
      const s = await newScope();
      await start(s, { job: 'proc-signed' });
      expect(await host.runDueJobs(t, s)).toMatchObject({ waiting: 1 });
      await answer(s, signer, true);
      await host.admin.unassignRole(staff, { principalId: signer, roleKey: 'signer', node: { tenantId: t, scopeId: s } });

      // The signer still has the operation's write key. The refusal must come from the approval.
      expect(await host.runDueJobs(t, s)).toMatchObject({ failed: 1, retrying: 0 });
      expect(await lastRun(s)).toMatchObject({ status: 'failed', lastError: `${PROCESS_APPROVER_REFUSED_NOTE}: 'sign'` });
      expect(await renamedBy(s)).toEqual([starter, { system: PROCESS_MODULE_ID }]);
      expect(await title(s)).toBe('A');
      await call(s, signer, 'proc/rename-doc', { docId: 'd1', title: 'C' });
      expect(await title(s)).toBe('C');
    });

    it('replays a committed approved invoke after revocation without running the operation again', async () => {
      const s = await newScope();
      losePublishResult.add(s);
      await start(s, { job: 'proc-signed' });
      await answer(s, signer, true);
      expect(await host.runDueJobs(t, s, { maxPasses: 1 })).toMatchObject({ retrying: 1 });
      expect(await title(s)).toBe('B');
      await host.admin.unassignRole(staff, { principalId: signer, roleKey: 'signer', node: { tenantId: t, scopeId: s } });
      expect(await host.runDueJobs(t, s)).toMatchObject({ completed: 1, failed: 0 });
      expect(await renamedBy(s)).toEqual([starter, signer]);
    });

    if (options) {
      it('does not send an approved step through the old RPC when the new RPC is unavailable', async () => {
        const s = await newScope();
        options.simulateOldApprovalRpc(s);
        await start(s, { job: 'proc-signed' });
        expect(await host.runDueJobs(t, s)).toMatchObject({ waiting: 1 });
        await answer(s, signer, true);
        expect(await host.runDueJobs(t, s, { maxPasses: 1 })).toMatchObject({ completed: 0, retrying: 1 });
        expect(await renamedBy(s)).toEqual([starter]);
        expect(await title(s)).toBe('B (draft)');
      });
    }

    it('stops a cached starter door and compensates a write that committed before a caught halt', async () => {
      const s = await newScope();
      catchHaltAfterDraft.add(s);
      await start(s, { job: 'proc-signed' });
      await answer(s, signer, false);
      expect(await host.runDueJobs(t, s)).toMatchObject({ failed: 1, retrying: 0 });
      expect(await lastRun(s)).toMatchObject({ status: 'failed', lastError: expect.stringContaining(PROCESS_APPROVAL_DENIED_NOTE) });
      expect(await renamedBy(s)).toEqual([starter, { system: PROCESS_MODULE_ID }]);
      expect(await title(s)).toBe('A');
    });

    it('never runs the approved step as an approver who was erased before it ran', async () => {
      const s = await newScope();
      await start(s, { job: 'proc-signed' });
      await host.runDueJobs(t, s);
      await answer(s, signer, true);
      await host.admin.shredSubject(staff, t, s, dataSubjectId.parse(signer));
      expect(await lastRun(s)).toMatchObject({ status: 'failed', lastError: CANCELLED_JOB_NOTE });
      await host.runDueJobs(t, s);
      expect(await renamedBy(s)).toEqual([starter]);
      expect(await title(s)).toBe('B (draft)');
    });

    it('undoes its steps as the app when the starter lost the start key while it waited', async () => {
      const s = await newScope();
      await start(s, { job: 'proc-signed' });
      await host.runDueJobs(t, s);
      await host.admin.unassignRole(staff, { principalId: starter, roleKey: 'approver', node: { tenantId: t, scopeId: s } });
      await answer(s, signer, true);
      expect(await host.runDueJobs(t, s)).toMatchObject({ failed: 1 });
      expect(await lastRun(s)).toMatchObject({ status: 'failed', lastError: PROCESS_STARTER_REFUSED_NOTE });
      expect(await renamedBy(s)).toEqual([starter, { system: PROCESS_MODULE_ID }]);
      expect(await title(s)).toBe('A');
    });

    it('finishes undoing a process whose compensation failed, even once what stopped it has cleared', async () => {
      const s = await newScope();
      const node = { tenantId: t, scopeId: s };
      await start(s, { job: 'proc-signed' });
      await host.runDueJobs(t, s);
      await host.admin.unassignRole(staff, { principalId: starter, roleKey: 'approver', node });
      await answer(s, signer, true);
      await call(s, other, 'proc/jam', { on: true });
      expect(await host.runDueJobs(t, s)).toMatchObject({ retrying: 1 });
      expect(await lastRun(s)).toMatchObject({ status: 'running', lastError: expect.stringContaining(PROCESS_COMPENSATION_FAILED_NOTE) });
      expect(await title(s)).toBe('B (draft)');

      // The refusal clears and so does the jam: the next pass undoes, and never publishes.
      await host.admin.assignRole(staff, { principalId: starter, roleKey: 'approver', node });
      await call(s, other, 'proc/jam', { on: false });
      expect(await host.runDueJobs(t, s)).toMatchObject({ failed: 1 });
      expect(await lastRun(s)).toMatchObject({ status: 'failed', lastError: PROCESS_STARTER_REFUSED_NOTE });
      expect(await title(s)).toBe('A');
      expect(await renamedBy(s)).toEqual([starter, { system: PROCESS_MODULE_ID }]);
    });

    it('undoes nothing once its hold has lapsed, so a later change by another writer stands', async () => {
      const s = await newScope();
      await start(s, { job: 'proc-lapsing' });
      await host.runDueJobs(t, s);
      expect(await title(s)).toBe('B (draft)');
      pastHold((await lastRun(s))!.hold!.until);
      await call(s, other, 'proc/rename-doc', { docId: 'd1', title: 'C' });
      expect(await host.runDueJobs(t, s)).toMatchObject({ failed: 1 });
      expect(await lastRun(s)).toMatchObject({ status: 'failed', lastError: expect.stringContaining(PROCESS_NOT_COMPENSATED_NOTE) });
      expect(await title(s)).toBe('C');
    });

    it('names apart the steps it undid before its hold lapsed, so nobody undoes them twice', async () => {
      const s = await newScope();
      const node = { tenantId: t, scopeId: s };
      await start(s, { job: 'proc-twice' });
      await host.runDueJobs(t, s);
      expect(await title(s)).toBe('B (tagged)');
      // Undoing the tag succeeds; undoing the draft, back to 'A', is jammed and waits on the backoff.
      await call(s, other, 'proc/jam', { on: true, title: 'A' });
      await host.admin.unassignRole(staff, { principalId: starter, roleKey: 'approver', node });
      await call(s, signer, 'proc/answer', { job: 'proc-twice', instance: 'i1', docId: 'd1', approved: true });
      expect(await host.runDueJobs(t, s)).toMatchObject({ retrying: 1 });
      expect(await title(s)).toBe('B (draft)');

      // The hold lapses before the retry: the draft is left, and the tag is named as already undone.
      pastHold((await lastRun(s))!.hold!.until);
      expect(await host.runDueJobs(t, s)).toMatchObject({ failed: 1 });
      expect(await lastRun(s)).toMatchObject({
        status: 'failed',
        lastError: expect.stringContaining(`${PROCESS_NOT_COMPENSATED_NOTE} (not undone: 'draft'; already undone: 'tag')`),
      });
      expect(await title(s)).toBe('B (draft)');
    });

    it('parks a step not safe to repeat when its outcome is unknown, until the starter says to run it again', async () => {
      const s = await newScope();
      flaky = true;
      sends = 0;
      await start(s, { job: 'proc-once' });
      expect(await host.runDueJobs(t, s)).toMatchObject({ waiting: 1, failed: 0, retrying: 0 });
      expect(await lastRun(s)).toMatchObject({ status: 'running', lastError: expect.stringContaining(PROCESS_NEEDS_ACTION_NOTE) });
      // Parked, not retried: another drive does not run the step again.
      await host.runDueJobs(t, s);
      expect(sends).toBe(1);
      expect(await refusal(() => resolve(s, outsider, 'retry'))).toEqual({ code: 'forbidden', reason: 'process_resolve_not_starter' });

      flaky = false;
      await resolve(s, starter, 'retry');
      expect(await host.runDueJobs(t, s)).toMatchObject({ completed: 1 });
      expect(sends).toBe(2);
      expect(await title(s)).toBe('B');
    });

    it('fails when the starter abandons that step, and undoes what came before it', async () => {
      const s = await newScope();
      flaky = true;
      await start(s, { job: 'proc-once' });
      await host.runDueJobs(t, s);
      await resolve(s, starter, 'abandon');
      expect(await host.runDueJobs(t, s)).toMatchObject({ failed: 1 });
      expect(await lastRun(s)).toMatchObject({ status: 'failed', lastError: expect.stringContaining(PROCESS_STEP_ABANDONED_NOTE) });
      expect(await title(s)).toBe('A');
    });
  });
}
