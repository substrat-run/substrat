/**
 * A declared job's pass, placed in a container (D-85, #3752), against both adapters.
 *
 * The drive claims the run and hands the pass off (`pass.detach()`); the pass then runs outside the
 * drive and reaches its run only through the door (`serveContainerPassDoor`): its payload, its steps'
 * memos, its files as `system:<module>`, and its end. Here the "container" is `localContainerPasses`,
 * the in-process runner, so the door, the lease, the step ledger, the seated job keys, the system
 * upload and `job.run-ended` with the run's result are the adapters' own, and only the process differs
 * from production.
 *
 * The fixture runs its host with pass records on (`passRecords`, `SUBSTRAT_PASS_RECORDS=on`), so each
 * pass's record is read back with how it ended, and each end is announced as `job.pass-ended` (K-70).
 *
 * #3823: the job declares `maxConcurrent: 1`, so a scope runs one of its passes at a time, and the
 * fixture can remove the job's seated keys from a scope's own store (`forgetJobSeats`), as a scope
 * provisioned before its module declared the job holds them: none.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId, type PrincipalId, type ScopeId } from '@substrat-run/contracts';
import { JOB_RUN_PARK_MS, localContainerPasses, ulid, type JobStarted, type LocalContainerPasses, type ScopeHost } from '@substrat-run/kernel';
import { containerPass } from '@substrat-run/kernel/container-pass';
import type { ScopeHostFixture } from './scope-host-suite.js';

/** The container pass suite's fixture: a host, and a way to leave a scope as one from before its job. */
export interface ContainerPassFixture extends ScopeHostFixture {
  /** Delete every tuple `system:<module>` holds on the scope, straight from its own store. */
  forgetJobSeats(tenantId: string, scopeId: string, moduleId: string): Promise<void>;
  /**
   * #3823: end a run straight in the scope's own store, with no write that frees its slot: the run is no
   * longer live and nothing reported it, which is the slot the scope's look before a drive has to find.
   */
  abandonRun(tenantId: string, scopeId: string, runId: string): Promise<void>;
}
import { CONTAINER_PASS_MODULE_ID, CP_ENTITY, CP_FILE, CP_JOB, CP_START, containerPassMod } from './container-pass-module.js';

const VERTICAL = 'container-pass-vertical';

export function containerPassContractSuite(
  adapterName: string,
  makeFixture: (launcher: LocalContainerPasses) => Promise<ContainerPassFixture>,
): void {
  describe(`a container-placed job pass, through the door (D-85): ${adapterName}`, () => {
    let fixture: ContainerPassFixture;
    let host: ScopeHost;
    const t = tenantId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    const producer: PrincipalId = principalId.parse(ulid());
    let encodes = 0;
    const crashed = new Set<string>();
    // A pass whose payload says `hold` waits here, holding its container, until the test lets it go.
    let release: () => void = () => {};
    let held = new Promise<void>((resolve) => (release = resolve));
    let entered = 0;

    const launcher = localContainerPasses({
      jobs: {
        [CP_JOB]: {
          placement: { runtime: 'node24', instance: 'lite', passDeadlineMs: 60_000, retry: { maxAttempts: 3, baseDelayMs: 0 }, maxConcurrent: 1 },
          entry: containerPass<{ episodeId: string; sourceId: string; failOnce?: boolean; failAlways?: boolean; hold?: boolean }>(async (pass) => {
            entered += 1;
            if (pass.payload.hold) await held;
            const source = await pass.files.open(pass.payload.sourceId);
            const text = new TextDecoder().decode(await source.bytes());
            const upper = await pass.step('encode', async () => {
              encodes += 1;
              return text.toUpperCase();
            });
            if (pass.payload.failAlways) throw new Error('the encoder always crashes');
            if (pass.payload.failOnce && !crashed.has(pass.run.id)) {
              crashed.add(pass.run.id);
              throw new Error('the encoder crashed');
            }
            pass.count('chars', upper.length);
            const out = await pass.files.put({
              entity: { entityType: CP_ENTITY, entityId: pass.payload.episodeId },
              filename: 'episode.txt',
              contentType: 'text/plain',
              body: new TextEncoder().encode(upper),
            });
            return { done: true, result: { attachmentId: out.id } };
          }),
        },
      },
    });

    const newScope = async (): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: VERTICAL });
      await host.admin.activateScope(staff, t, s);
      return s;
    };
    const begin = async (s: ScopeId, payload: Record<string, unknown>): Promise<JobStarted> => {
      const files = await host.attachments(producer, t, s);
      const source = await files.upload({
        entity: { entityType: CP_ENTITY, entityId: String(payload.episodeId) },
        filename: 'source.txt',
        contentType: 'text/plain',
        visibility: 'internal',
        body: new TextEncoder().encode('hello pass'),
      });
      return (await host.getScope(producer, t, s)).invoke<JobStarted>('cp/start', {
        instance: String(payload.episodeId),
        payload: { ...payload, sourceId: source.id },
      });
    };
    // The upload starts the kernel's own text run too, so a run is read by its id.
    const runOf = async (s: ScopeId, id: string) => (await host.jobRuns(t, s)).find((r) => r.id === id);
    const passesEnded = async (s: ScopeId) => (await host.getScope(producer, t, s)).invoke<Record<string, unknown>[]>('cp/passes-ended', {});
    const drive = async (s: ScopeId) => {
      const report = await host.runDueJobs(t, s);
      await launcher.settled();
      return report;
    };

    beforeAll(async () => {
      fixture = await makeFixture(launcher);
      host = fixture.host;
      host.registerModule(containerPassMod);
      await host.admin.createTenant(staff, { id: t, slug: `cp-${t.toLowerCase()}`, name: 'Container pass' });
      await host.admin.grantEntitlement(staff, t, 'container-pass');
      await host.provisionBlobStore(staff, { tenantId: t, vertical: VERTICAL, binding: 'ATTACHMENTS' });
      await host.admin.defineRole(staff, t, { key: 'producer', permissions: [CP_START, CP_FILE], source: 'vertical' });
      await host.admin.assignRole(staff, { principalId: producer, roleKey: 'producer', node: { tenantId: t, scopeId: null } });
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it('reads its input and writes its output as the module, with only the keys its job holds, and ends with its result', async () => {
      const s = await newScope();
      const started = await begin(s, { episodeId: 'ep-1' });
      expect(await drive(s)).toMatchObject({ detached: 1 });

      expect(await runOf(s, started.runId)).toMatchObject({ status: 'done', counters: { chars: 10 } });
      const ended = await (await host.getScope(producer, t, s)).invoke<{ run_id: string; status: string; result: string }[]>('cp/ended', {});
      expect(ended).toEqual([{ run_id: started.runId, status: 'done', result: expect.any(String), last_error: null }]);
      const { attachmentId } = JSON.parse(ended[0]!.result) as { attachmentId: string };
      const out = await (await host.attachments(producer, t, s)).open(attachmentId);
      expect(new TextDecoder().decode(out!.body)).toBe('HELLO PASS');
      // The module wrote it, not the person who started the run.
      expect(out!.record.createdBy).toBe(JSON.stringify({ system: CONTAINER_PASS_MODULE_ID }));
      // D-85: its record, opened under the lease and closed by the commit.
      expect(await host.jobPasses(t, s)).toEqual([
        expect.objectContaining({
          runId: started.runId,
          moduleId: CONTAINER_PASS_MODULE_ID,
          job: CP_JOB,
          runtime: 'node24',
          instanceType: 'lite',
          endedAt: expect.any(String),
          outcome: 'committed',
        }),
      ]);
      // K-70: and its end announced, in the close's transaction, with what a bill is read by.
      const [record] = await host.jobPasses(t, s);
      expect(await passesEnded(s)).toEqual([
        expect.objectContaining({
          passId: record!.id,
          runId: started.runId,
          instance: 'ep-1',
          definitionVersion: 1,
          runtime: 'node24',
          instanceType: 'lite',
          startedAt: record!.startedAt,
          endedAt: record!.endedAt,
          outcome: 'committed',
          egress: [],
        }),
      ]);
    });

    it('fails a pass that throws on its record, and its retry reuses the step the failed pass committed', async () => {
      const s = await newScope();
      const before = encodes;
      const started = await begin(s, { episodeId: 'ep-2', failOnce: true });
      await drive(s);
      expect(await runOf(s, started.runId)).toMatchObject({ status: 'running', attempts: 1, lastError: expect.stringMatching(/encoder crashed/) });

      await drive(s);
      expect(await runOf(s, started.runId)).toMatchObject({ status: 'done', attempts: 0 });
      expect(encodes - before).toBe(1);
      // D-85: one record a pass, each closed by its own end.
      expect((await host.jobPasses(t, s)).map((p) => [p.runId, p.outcome])).toEqual([
        [started.runId, 'failed'],
        [started.runId, 'committed'],
      ]);
      expect((await passesEnded(s)).map((p) => [p.runId, p.outcome])).toEqual([
        [started.runId, 'failed'],
        [started.runId, 'committed'],
      ]);
    });

    it('seats the keys its job declares on a scope provisioned before the job, before its pass runs', async () => {
      const s = await newScope();
      // #3823 item 3: what a promote that adds the job leaves on an existing install: no seat.
      await fixture.forgetJobSeats(t, s, CONTAINER_PASS_MODULE_ID);
      const started = await begin(s, { episodeId: 'ep-3' });
      await drive(s);
      expect(await runOf(s, started.runId)).toMatchObject({ status: 'done', attempts: 0, lastError: null });
    });

    it('runs one pass at a time when its job declares maxConcurrent: 1, and defers the next without an attempt', async () => {
      const s = await newScope();
      const before = entered;
      const first = await begin(s, { episodeId: 'ep-4', hold: true });
      const second = await begin(s, { episodeId: 'ep-5', hold: true });
      // Not `drive`: the held pass would keep `settled()` waiting.
      const report = await host.runDueJobs(t, s);
      expect(report).toMatchObject({ detached: 1, deferred: 1 });
      expect(entered - before).toBe(1);
      const runs = [await runOf(s, first.runId), await runOf(s, second.runId)];
      // The one that waited is untouched but for when it is next due: no attempt, no error.
      expect(runs.filter((r) => r?.attempts === 0 && r.lastError === null && r.status === 'running')).toHaveLength(2);
      release();
      await launcher.settled();
      held = new Promise<void>((resolve) => (release = resolve));
      const statuses = [(await runOf(s, first.runId))!.status, (await runOf(s, second.runId))!.status].sort();
      expect(statuses).toEqual(['done', 'running']);
    });

    it('starts the waiting runs in the order they asked, each when a pass ends, and walks none while they wait', async () => {
      const s = await newScope();
      const a = await begin(s, { episodeId: 'ep-6', hold: true });
      const b = await begin(s, { episodeId: 'ep-7' });
      const c = await begin(s, { episodeId: 'ep-8' });
      expect(await host.runDueJobs(t, s)).toMatchObject({ detached: 1, deferred: 2 });
      // Parked for an hour, not walked each minute: a drive that comes before any pass ends finds them nothing to do.
      const waiting = async () => (await host.jobRuns(t, s)).filter((r) => r.job === CP_JOB && r.status === 'running' && r.leaseOwner === null);
      for (const r of await waiting()) expect(Date.parse(r.nextAttemptAt!) - Date.now()).toBeGreaterThan(JOB_RUN_PARK_MS - 60_000);
      expect(await host.runDueJobs(t, s)).toMatchObject({ attempted: 0 });
      // `ep-6` ends through the door: in that write, exactly one slot is free, and `ep-7` (asked before `ep-8`) is due now.
      release();
      await launcher.settled();
      held = new Promise<void>((resolve) => (release = resolve));
      expect((await runOf(s, a.runId))!.status).toBe('done');
      const parkedFor = async (id: string) => Date.parse((await runOf(s, id))!.nextAttemptAt!) > Date.now();
      expect([await parkedFor(b.runId), await parkedFor(c.runId)]).toEqual([false, true]);
      // No clock moved. `ep-7` runs, and its end makes `ep-8` due.
      expect(await drive(s)).toMatchObject({ detached: 1, deferred: 0 });
      expect((await runOf(s, b.runId))!.status).toBe('done');
      expect(await runOf(s, c.runId)).toMatchObject({ status: 'running', attempts: 0, lastError: null });
      expect(await drive(s)).toMatchObject({ detached: 1 });
      expect((await runOf(s, c.runId))!.status).toBe('done');
    });

    it('frees a slot in the write that ends a failed pass too, and gives it to the run it retries before one asked later', async () => {
      const s = await newScope();
      const x = await begin(s, { episodeId: 'ep-9', failOnce: true });
      const y = await begin(s, { episodeId: 'ep-10' });
      expect(await drive(s)).toMatchObject({ detached: 1, deferred: 1 });
      // `ep-9` failed through the door and retries at once: it is due and asked first, so `ep-10` is not released.
      expect(await runOf(s, x.runId)).toMatchObject({ status: 'running', attempts: 1 });
      expect(Date.parse((await runOf(s, y.runId))!.nextAttemptAt!)).toBeGreaterThan(Date.now());
      expect(await drive(s)).toMatchObject({ detached: 1 });
      expect((await runOf(s, x.runId))!.status).toBe('done');
      expect(Date.parse((await runOf(s, y.runId))!.nextAttemptAt!)).toBeLessThanOrEqual(Date.now());
      await drive(s);
      expect((await runOf(s, y.runId))!.status).toBe('done');
    });

    it('frees a slot in the write that ends a pass for good, on a failure no retry follows', async () => {
      const s = await newScope();
      const x = await begin(s, { episodeId: 'ep-11', failAlways: true });
      const y = await begin(s, { episodeId: 'ep-12' });
      expect(await drive(s)).toMatchObject({ detached: 1, deferred: 1 });
      // Each failure leaves `ep-11` due and first in line, so `ep-12` waits: the slot is the retry's.
      for (let attempt = 1; attempt < 3; attempt += 1) {
        expect(await runOf(s, x.runId)).toMatchObject({ status: 'running', attempts: attempt });
        expect(Date.parse((await runOf(s, y.runId))!.nextAttemptAt!)).toBeGreaterThan(Date.now());
        await drive(s);
      }
      // The third failure exhausts the run. Nothing else frees the slot for `ep-12`: that write does.
      expect(await runOf(s, x.runId)).toMatchObject({ status: 'failed' });
      expect(Date.parse((await runOf(s, y.runId))!.nextAttemptAt!)).toBeLessThanOrEqual(Date.now());
      await drive(s);
      expect((await runOf(s, y.runId))!.status).toBe('done');
    });

    it('finds a slot no end reported, in the look before the next drive, and starts the waiting run before its hour', async () => {
      const s = await newScope();
      const a = await begin(s, { episodeId: 'ep-13', hold: true });
      const b = await begin(s, { episodeId: 'ep-14' });
      expect(await host.runDueJobs(t, s)).toMatchObject({ detached: 1, deferred: 1 });
      // `ep-13`'s container is gone: its run is over and nothing wrote that end, so `ep-14` is still parked for the hour.
      await fixture.abandonRun(t, s, a.runId);
      expect(Date.parse((await runOf(s, b.runId))!.nextAttemptAt!)).toBeGreaterThan(Date.now() + JOB_RUN_PARK_MS - 60_000);
      // The scope's look at its free slots, before the drive, is what makes `ep-14` due and lets this drive take it.
      expect(await host.runDueJobs(t, s)).toMatchObject({ detached: 1 });
      release();
      await launcher.settled();
      held = new Promise<void>((resolve) => (release = resolve));
      expect((await runOf(s, b.runId))!.status).toBe('done');
    });
  });
}
