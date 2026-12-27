import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { moduleId, platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { permMod } from '@substrat-run/contract-tests';
import { JOB_RUN_PARK_MS, ulid, UNSAFE_allowAllChecker, webCryptoSecretBox, type JobRunPatch } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

/**
 * #3823: a detached pass's end reaches its scope by RPC, outside any drive. The write that ends it frees the
 * slot and makes the first waiting run due, and the scope's alarm is what drives that run: nothing else would
 * before the run's parked hour is out.
 */
describe('a write that ends a container pass and frees a slot arms the scope’s alarm for the run it released', () => {
  for (const method of ['jobRunPatch', 'jobCommitPass'] as const) {
    it(method, async () => {
      const host = new CloudflareScopeHost({
        scope: env.SCOPE, controlPlane: env.CONTROL_PLANE,
        secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
        checker: UNSAFE_allowAllChecker,
      });
      const PERM = moduleId.parse('@test/perm');
      host.registerModule(permMod);
      host.registerJob(PERM, 'walk', () => ({ done: true }));
      const staff = platformActorId.parse(ulid());
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `job-slot-${ulid().toLowerCase()}`, name: 'Job slot' });
      await host.admin.grantEntitlement(staff, t, 'perm');
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'perm-vertical' });
      try {
        await host.admin.activateScope(staff, t, s);
        const running = await host.startJobRun(t, s, { moduleId: PERM, job: 'walk', instance: 'a' });
        const waiting = await host.startJobRun(t, s, { moduleId: PERM, job: 'walk', instance: 'b' });
        const armed: number[] = [];
        const hourOn = new Date(Date.now() + JOB_RUN_PARK_MS).toISOString();
        await runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), async (instance, state) => {
          // `a` is a pass in a container that holds the slot; `b` waits, parked for its hour.
          state.storage.sql.exec(
            "UPDATE _substrat_job_runs SET lease_owner = 'container', lease_began_at = ?, next_attempt_at = NULL WHERE id = ?",
            new Date().toISOString(), running.id,
          );
          state.storage.sql.exec('UPDATE _substrat_job_runs SET queued_at = started_at, next_attempt_at = ? WHERE id = ?', hourOn, waiting.id);
          const setAlarm = state.storage.setAlarm.bind(state.storage);
          state.storage.setAlarm = async (at: number | Date, ...rest: []) => {
            armed.push(Number(at));
            return setAlarm(at, ...rest);
          };
          await state.storage.deleteAlarm();
          const now = new Date().toISOString();
          const patch: JobRunPatch = { status: 'done', cursor: null, counters: '{}', attempts: 0, lastError: null, updatedAt: now, nextAttemptAt: null, endedAt: now, releaseSlots: 1 };
          // A failed pass leaves the queue where a deferred one stays (`leavesQueue`): the run in backoff is no waiter.
          if (method === 'jobRunPatch') {
            const queued = () => state.storage.sql.exec<{ queued_at: string | null }>('SELECT queued_at FROM _substrat_job_runs WHERE id = ?', waiting.id).one().queued_at;
            const at = new Date().toISOString();
            const backoff: JobRunPatch = { status: 'running', cursor: null, counters: '{}', attempts: 1, lastError: 'failed', updatedAt: at, nextAttemptAt: hourOn, endedAt: null };
            state.storage.sql.exec("UPDATE _substrat_job_runs SET lease_owner = 'late' WHERE id = ?", waiting.id);
            await (instance as unknown as { jobRunPatch(id: string, p: JobRunPatch, o: string): Promise<boolean> }).jobRunPatch(waiting.id, { ...backoff, releaseSlots: 1 }, 'late');
            expect(queued()).not.toBeNull();
            state.storage.sql.exec("UPDATE _substrat_job_runs SET lease_owner = 'late' WHERE id = ?", waiting.id);
            await (instance as unknown as { jobRunPatch(id: string, p: JobRunPatch, o: string): Promise<boolean> }).jobRunPatch(waiting.id, { ...backoff, releaseSlots: 1, leavesQueue: true }, 'late');
            expect(queued()).toBeNull();
            state.storage.sql.exec('UPDATE _substrat_job_runs SET queued_at = started_at, next_attempt_at = ? WHERE id = ?', hourOn, waiting.id);
          }
          const end = instance as unknown as Record<typeof method, (id: string, patch: JobRunPatch, owner: string) => Promise<boolean>>;
          expect(await end[method]!(running.id, patch, 'container')).toBe(true);
          state.storage.setAlarm = setAlarm;
          // The write made `b` due ...
          const due = state.storage.sql.exec<{ next_attempt_at: string }>('SELECT next_attempt_at FROM _substrat_job_runs WHERE id = ?', waiting.id).one();
          expect(Date.parse(due.next_attempt_at)).toBeLessThanOrEqual(Date.now());
        });
        // ... and the alarm was set for now, not left for the hour.
        expect(armed.length).toBeGreaterThan(0);
        expect(Math.min(...armed)).toBeLessThanOrEqual(Date.now() + 5_000);
      } finally {
        await host.admin.archiveScope(staff, t, s);
      }
    });
  }
});
