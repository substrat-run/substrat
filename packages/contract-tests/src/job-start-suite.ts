import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  errorCodeOf,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type PrincipalId,
  type ScopeId,
} from '@substrat-run/contracts';
import { JOB_NOT_PLACED_NOTE, ulid, type JobStarted, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { JOB_START_KEY, JOB_START_MODULE_ID, jobStartMod } from './job-start-module.js';

/**
 * `ctx.jobs.start` (D-85, #3752), against both adapters: a declared job's run is started or joined
 * inside the calling operation's transaction, checked against the job's declared key as the caller,
 * and recorded with the job's definition version. A declared job no handler runs fails on its record.
 *
 * A scope per test, as in `jobRunContractSuite`: `runDueJobs` drives a whole scope.
 */
export function jobStartContractSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`ctx.jobs.start (D-85): ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t = tenantId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    const starter: PrincipalId = principalId.parse(ulid());
    const stranger: PrincipalId = principalId.parse(ulid());

    const newScope = async (): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'job-start-vertical' });
      await host.admin.activateScope(staff, t, s);
      await host.admin.grant(staff, { principalId: starter, permission: JOB_START_KEY, node: { tenantId: t, scopeId: s }, grantedBy: starter });
      return s;
    };
    const start = async (s: ScopeId, input: Record<string, unknown>, as: PrincipalId = starter) =>
      (await (await host.getScope(as, t, s)).invoke('js/start', input)) as JobStarted;
    const refusal = async (s: ScopeId, input: Record<string, unknown>, as: PrincipalId = starter) => {
      try {
        await start(s, input, as);
      } catch (err) {
        return { code: errorCodeOf(err), message: String((err as Error).message) };
      }
      throw new Error('the start was not refused');
    };

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(jobStartMod);
      host.registerJob(JOB_START_MODULE_ID as never, 'js-encode', () => ({ done: true }));
      host.registerJob(JOB_START_MODULE_ID as never, 'js-download', (pass) => {
        const { episodeId, bad } = pass.payload as { episodeId: string; bad?: boolean };
        return { done: true, cursor: { path: bad ? 7 : `eps/${episodeId}.mp3` } };
      });
      host.registerJob(JOB_START_MODULE_ID as never, 'js-transcode', () => ({ done: true }));
      host.registerJob(JOB_START_MODULE_ID as never, 'js-fetch', (pass) => ({ done: true, cursor: { path: (pass.payload as { mode: string }).mode } }));
      host.registerJob(JOB_START_MODULE_ID as never, 'js-broken', () => ({ done: true }));
      await host.admin.createTenant(staff, { id: t, slug: 'job-start', name: 'Job start' });
      await host.admin.grantEntitlement(staff, t, 'job-start');
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it('starts a run in the operation, joins it on a second start, and rolls it back with a failed operation', async () => {
      const s = await newScope();
      const first = await start(s, { job: 'js-encode', instance: 'ep-1', payload: { episodeId: 'ep-1' } });
      expect(first).toEqual({ runId: expect.any(String), joined: false, version: 2 });
      expect(await start(s, { job: 'js-encode', instance: 'ep-1', payload: { episodeId: 'ep-1' } })).toEqual({ ...first, joined: true });

      await expect(start(s, { job: 'js-encode', instance: 'ep-2', payload: { episodeId: 'ep-2' }, fail: true })).rejects.toThrow(
        /failed after its start/,
      );
      const runs = await host.jobRuns(t, s);
      expect(runs.map((r) => ({ id: r.id, instance: r.instance, payload: r.payload, version: r.definitionVersion, status: r.status }))).toEqual([
        { id: first.runId, instance: 'ep-1', payload: { episodeId: 'ep-1' }, version: 2, status: 'running' },
      ]);
    });

    it('refuses a caller without the key, a payload its schema rejects and an undeclared job, writing nothing', async () => {
      const s = await newScope();
      expect(await refusal(s, { job: 'js-encode', payload: { episodeId: 'ep-1' } }, stranger)).toMatchObject({ code: 'permission_denied' });
      expect(await refusal(s, { job: 'js-encode', payload: { episodeId: 7 } })).toMatchObject({
        code: 'validation_failed',
        message: expect.stringMatching(/episodeId/),
      });
      expect(await refusal(s, { job: 'js-unknown' })).toMatchObject({ code: 'validation_failed', message: expect.stringMatching(/not a job/) });
      expect(await host.jobRuns(t, s)).toEqual([]);
    });

    it('drives a declared run with a handler to done, fails one with none on its record, and announces each end once', async () => {
      const s = await newScope();
      const encode = await start(s, { job: 'js-encode', payload: { episodeId: 'ep-1' } });
      const orphan = await start(s, { job: 'js-orphan', payload: {} });
      const report = await host.runDueJobs(t, s);
      expect(report).toMatchObject({ completed: 1, failed: 1 });
      const runs = new Map((await host.jobRuns(t, s)).map((r) => [r.id, r]));
      expect(runs.get(encode.runId)).toMatchObject({ status: 'done' });
      expect(runs.get(orphan.runId)).toMatchObject({ status: 'failed', lastError: JOB_NOT_PLACED_NOTE, attempts: 0 });
      // D-85: each end reached the module's consumer as one `job.run-ended`, with its outcome.
      expect(await (await host.getScope(starter, t, s)).invoke('js/ended', {})).toEqual([
        { run_id: encode.runId, job: 'js-encode', status: 'done', version: 2, last_error: null },
        { run_id: orphan.runId, job: 'js-orphan', status: 'failed', version: 1, last_error: JOB_NOT_PLACED_NOTE },
      ]);
    });

    it("starts a done run's declared next job in its end's transaction, with its result as the payload, once", async () => {
      const s = await newScope();
      const download = await start(s, { job: 'js-download', instance: 'ep-1', payload: { episodeId: 'ep-1' } });
      await host.runDueJobs(t, s);
      const next = (await host.jobRuns(t, s)).filter((r) => r.job === 'js-transcode');
      expect(next.map((r) => ({ instance: r.instance, payload: r.payload, version: r.definitionVersion, status: r.status }))).toEqual([
        { instance: 'ep-1', payload: { path: 'eps/ep-1.mp3' }, version: 3, status: 'running' },
      ]);
      await host.runDueJobs(t, s);
      expect((await host.jobRuns(t, s)).map((r) => [r.job, r.status]).sort()).toEqual([
        ['js-download', 'done'],
        ['js-transcode', 'done'],
      ]);
      const ended = await (await host.getScope(starter, t, s)).invoke<{ run_id: string; job: string }[]>('js/ended', {});
      expect(ended.map((e) => e.job)).toEqual(['js-download', 'js-transcode']);
      expect(ended[0]!.run_id).toBe(download.runId);
    });

    it("fails the next run on its record when the result is not its payload, and leaves the run before it done", async () => {
      const s = await newScope();
      await start(s, { job: 'js-download', instance: 'ep-2', payload: { episodeId: 'ep-2', bad: true } });
      await host.runDueJobs(t, s);
      const runs = new Map((await host.jobRuns(t, s)).map((r) => [r.job, r]));
      expect(runs.get('js-download')).toMatchObject({ status: 'done' });
      expect(runs.get('js-transcode')).toMatchObject({
        status: 'failed',
        attempts: 0,
        instance: 'ep-2',
        lastError: expect.stringMatching(/^job_then_payload_invalid: .*path/),
      });
      // Announced as any end is, so the app's consumer sees why the chain stopped.
      const ended = await (await host.getScope(starter, t, s)).invoke<{ job: string; status: string }[]>('js/ended', {});
      expect(ended.map((e) => [e.job, e.status])).toEqual([
        ['js-download', 'done'],
        ['js-transcode', 'failed'],
      ]);
    });

    it.each([
      ['a transform that throws', 'throw', /the transform threw/],
      ['an async refine', 'async', /Encountered Promise during synchronous parse/],
    ])("keeps the run before it done when the next job's payload schema throws (%s), and fails the next on its record", async (_case, mode, why) => {
      const s = await newScope();
      await start(s, { job: 'js-fetch', instance: `f-${mode}`, payload: { mode } });
      await host.runDueJobs(t, s);
      const runs = new Map((await host.jobRuns(t, s)).map((r) => [r.job, r]));
      expect(runs.get('js-fetch')).toMatchObject({ status: 'done' });
      expect(runs.get('js-broken')).toMatchObject({
        status: 'failed',
        attempts: 0,
        lastError: expect.stringMatching(/^job_then_payload_invalid: .*the payload schema threw: /),
      });
      expect(runs.get('js-broken')!.lastError).toMatch(why);
      const ended = await (await host.getScope(starter, t, s)).invoke<{ job: string; status: string }[]>('js/ended', {});
      expect(ended.map((e) => [e.job, e.status])).toEqual([
        ['js-broken', 'failed'],
        ['js-fetch', 'done'],
      ]);
    });
  });
}
