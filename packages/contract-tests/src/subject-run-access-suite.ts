/**
 * Subject access reads the job and process runs whose declared subject is the person (kernel
 * `subject-access.ts`, source (c)), on every adapter: the run's row, what it was and how it went,
 * with its result and error marked for the controller to judge, and never another person's run or
 * a run with no declared subject. After an erasure, what is left of the run: its row, `erased`.
 *
 * Over `jobsMod`, whose runs the host starts with a declared subject (`startJobRun`'s `subject`).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  dataSubjectId,
  moduleId,
  platformActorId,
  scopeId,
  tenantId,
  type ScopeId,
  type SubjectRun,
  type SubjectScan,
  type TenantId,
} from '@substrat-run/contracts';
import { ulid, type JobPassContext, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { jobsMod } from './modules.js';

const JOBS_MODULE = moduleId.parse('@test/jobs');

interface Walked {
  runs: SubjectRun[];
  scans: SubjectScan[];
  pages: number;
}

export function subjectRunAccessContractSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`subject access reads the runs whose declared subject is the person: ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t: TenantId = tenantId.parse(ulid());
    const s: ScopeId = scopeId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    const ann = dataSubjectId.parse(ulid());
    const ben = dataSubjectId.parse(ulid());
    const ids: Record<string, string> = {};

    const walk = async (subject: string, limit?: number): Promise<Walked> => {
      const out: Walked = { runs: [], scans: [], pages: 0 };
      let cursor: string | undefined;
      do {
        const page = await host.admin.readSubject(staff, t, s, subject, { ...(cursor ? { cursor } : {}), ...(limit ? { limit } : {}) });
        out.pages += 1;
        out.runs.push(...(page.runs ?? []));
        out.scans.push(...(page.scans ?? []));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return out;
    };

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(jobsMod);
      host.registerJob(JOBS_MODULE, 'sra-summary', () => ({ cursor: { summary: 'three invoices sent' }, done: true }));
      host.registerJob(
        JOBS_MODULE,
        'sra-refused',
        (_pass: JobPassContext) => {
          throw new Error('the provider refused the address');
        },
        { maxAttempts: 1, baseDelayMs: 0 },
      );
      await host.admin.createTenant(staff, { id: t, slug: `sra-${t.toLowerCase()}`, name: 'Subject runs' });
      await host.admin.grantEntitlement(staff, t, 'jobs');
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'jobs-vertical' });
      await host.admin.activateScope(staff, t, s);
      ids['annDone'] = (await host.startJobRun(t, s, { moduleId: JOBS_MODULE, job: 'sra-summary', instance: 'ann', subject: ann })).id;
      ids['annFailed'] = (await host.startJobRun(t, s, { moduleId: JOBS_MODULE, job: 'sra-refused', instance: 'ann', subject: ann })).id;
      ids['ben'] = (await host.startJobRun(t, s, { moduleId: JOBS_MODULE, job: 'sra-summary', instance: 'ben', subject: ben })).id;
      // No declared subject: found by nobody's read.
      await host.startJobRun(t, s, { moduleId: JOBS_MODULE, job: 'sra-summary', instance: 'nobody' });
      await host.runDueJobs(t, s);
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it('lists the runs whose declared subject is the person, their result and error marked for review', async () => {
      const read = await walk(ann);
      expect(read.runs).toEqual([
        {
          id: ids['annDone'], module: JOBS_MODULE, job: 'sra-summary', instance: 'ann', status: 'done',
          startedAt: expect.any(String), endedAt: expect.any(String), result: { summary: 'three invoices sent' },
          lastError: null, erased: false, review: 'run-output',
        },
        {
          id: ids['annFailed'], module: JOBS_MODULE, job: 'sra-refused', instance: 'ann', status: 'failed',
          startedAt: expect.any(String), endedAt: expect.any(String), lastError: expect.stringContaining('the provider refused the address'),
          erased: false, review: 'run-output',
        },
      ]);
      expect(read.scans.filter((x) => x.source === 'runs').at(-1)).toEqual(expect.objectContaining({ done: true }));
    });

    it('reads the same whatever the page size', async () => {
      const whole = await walk(ann);
      const paged = await walk(ann, 1);
      expect(paged.pages).toBeGreaterThan(whole.pages);
      expect(paged.runs).toEqual(whole.runs);
    });

    it('shows an erased person what is left of their runs, marked erased, never as nothing held', async () => {
      await host.admin.shredSubject(staff, t, s, ann);
      const read = await walk(ann);
      expect(read.runs.map((r) => [r.id, r.erased, r.lastError, 'result' in r, 'review' in r])).toEqual([
        [ids['annDone'], true, null, false, false],
        [ids['annFailed'], true, null, false, false],
      ]);
      // Another person's run is untouched, and still theirs alone.
      expect((await walk(ben)).runs.map((r) => [r.id, r.erased])).toEqual([[ids['ben'], false]]);
    });
  });
}
