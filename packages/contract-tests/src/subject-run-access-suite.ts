/**
 * Subject access reads the job and process runs the person is in (kernel `subject-access.ts`, source
 * (c)), on every adapter. A run whose declared subject is them: its row, what it was and how it went,
 * marked for the controller to judge, with what it holds and does not show named. A run they started
 * that is about someone or something else: what ran, when, and that they started it. Never another
 * person's run or a run nobody is in. After an erasure, what is left of the run: its row, `erased`.
 *
 * Over `jobsMod`, whose runs the host starts with a declared subject (`startJobRun`'s `subject`), and
 * `processMod`, whose runs a person starts from an operation.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  dataSubjectId,
  moduleId,
  platformActorId,
  principalId,
  type PermissionKey,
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
import { PROCESS_MODULE_ID, PROCESS_START_KEY, PROCESS_WRITE_KEY, processMod } from './process-module.js';

const JOBS_MODULE = moduleId.parse('@test/jobs');

interface Walked {
  runs: SubjectRun[];
  scans: SubjectScan[];
  pages: number;
}

export function subjectRunAccessContractSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`subject access reads the runs the person is in: ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t: TenantId = tenantId.parse(ulid());
    const s: ScopeId = scopeId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    const ann = dataSubjectId.parse(ulid());
    const ben = dataSubjectId.parse(ulid());
    const ids: Record<string, string> = {};
    /** A scope where a person starts a process about a document, not about anyone. */
    const ps: ScopeId = scopeId.parse(ulid());
    const starter = principalId.parse(ulid());

    const walk = async (subject: string, limit?: number, scope: ScopeId = s): Promise<Walked> => {
      const out: Walked = { runs: [], scans: [], pages: 0 };
      let cursor: string | undefined;
      do {
        const page = await host.admin.readSubject(staff, t, scope, subject, { ...(cursor ? { cursor } : {}), ...(limit ? { limit } : {}) });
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
      host.registerModule(processMod);
      host.registerJob(PROCESS_MODULE_ID as never, 'proc-rename', () => ({ done: true }));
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

      await host.admin.grantEntitlement(staff, t, 'process');
      await host.provisionScope(staff, { tenantId: t, scopeId: ps, vertical: 'process-vertical' });
      await host.admin.activateScope(staff, t, ps);
      await host.admin.grant(staff, {
        principalId: starter, permission: PROCESS_WRITE_KEY as PermissionKey, node: { tenantId: t, scopeId: ps }, grantedBy: starter,
      });
      await host.admin.grant(staff, {
        principalId: starter, permission: PROCESS_START_KEY as PermissionKey, node: { tenantId: t, scopeId: ps }, grantedBy: starter,
      });
      const door = await host.getScope(starter, t, ps);
      await door.invoke('proc/add-doc', { docId: 'd1', title: 'A' });
      // Not driven: a run still going has no end event, so its row is the only trace.
      ids['started'] = ((await door.invoke('proc/start', { job: 'proc-rename', instance: 'i1', docId: 'd1', title: 'B' })) as { runId: string }).runId;
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it('lists the runs whose declared subject is the person, marked for review, naming what they hold and do not show', async () => {
      const read = await walk(ann);
      expect(read.runs).toEqual([
        {
          via: 'subject', id: ids['annDone'], module: JOBS_MODULE, job: 'sra-summary', instance: 'ann', status: 'done',
          startedAt: expect.any(String), endedAt: expect.any(String), result: { summary: 'three invoices sent' },
          lastError: null, erased: false, review: 'run-output', notShown: ['start-input'],
        },
        {
          via: 'subject', id: ids['annFailed'], module: JOBS_MODULE, job: 'sra-refused', instance: 'ann', status: 'failed',
          startedAt: expect.any(String), endedAt: expect.any(String), lastError: expect.stringContaining('the provider refused the address'),
          erased: false, review: 'run-output', notShown: ['start-input'],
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
      // The instance is still shown, so the entry is still marked; nothing is held that is not shown.
      expect(read.runs.map((r) => r.via === 'subject' && [r.id, r.erased, r.lastError, 'result' in r, r.review, 'notShown' in r])).toEqual([
        [ids['annDone'], true, null, false, 'run-output', false],
        [ids['annFailed'], true, null, false, 'run-output', false],
      ]);
      // Another person's run is untouched, and still theirs alone.
      expect((await walk(ben)).runs.map((r) => r.via === 'subject' && [r.id, r.erased])).toEqual([[ids['ben'], false]]);
    });

    it('lists a run the person started that is about something else: what ran, when, and none of its text', async () => {
      expect((await walk(starter, undefined, ps)).runs).toEqual([
        {
          via: 'started', id: ids['started'], module: PROCESS_MODULE_ID, job: 'proc-rename', status: 'running',
          startedAt: expect.any(String), endedAt: null,
        },
      ]);
      // An erasure clears the starter, so what is left names nobody.
      await host.admin.shredSubject(staff, t, ps, dataSubjectId.parse(starter));
      expect((await walk(starter, undefined, ps)).runs).toEqual([]);
    });
  });
}
