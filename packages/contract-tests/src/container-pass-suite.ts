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
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId, type PrincipalId, type ScopeId } from '@substrat-run/contracts';
import { localContainerPasses, ulid, type JobStarted, type LocalContainerPasses, type ScopeHost } from '@substrat-run/kernel';
import { containerPass } from '@substrat-run/kernel/container-pass';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { CONTAINER_PASS_MODULE_ID, CP_ENTITY, CP_FILE, CP_JOB, CP_START, containerPassMod } from './container-pass-module.js';

const VERTICAL = 'container-pass-vertical';

export function containerPassContractSuite(
  adapterName: string,
  makeFixture: (launcher: LocalContainerPasses) => Promise<ScopeHostFixture>,
): void {
  describe(`a container-placed job pass, through the door (D-85): ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t = tenantId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    const producer: PrincipalId = principalId.parse(ulid());
    let encodes = 0;
    const crashed = new Set<string>();

    const launcher = localContainerPasses({
      jobs: {
        [CP_JOB]: {
          placement: { runtime: 'node24', instance: 'lite', passDeadlineMs: 60_000, retry: { maxAttempts: 3, baseDelayMs: 0 } },
          entry: containerPass<{ episodeId: string; sourceId: string; failOnce?: boolean }>(async (pass) => {
            const source = await pass.files.open(pass.payload.sourceId);
            const text = new TextDecoder().decode(await source.bytes());
            const upper = await pass.step('encode', async () => {
              encodes += 1;
              return text.toUpperCase();
            });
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
  });
}
