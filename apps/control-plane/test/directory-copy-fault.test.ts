/**
 * #3389's switch (`src/directory-copy-fault.ts`): a fault in the daily copy's by-reference read is an ops-failure
 * row, one per copy and cause, which the staff digest mails.
 */
import { describe, expect, it } from 'vitest';
import { platformActorId, substratError, type DirectoryCopyReferenceCheck } from '@substrat-run/contracts';
import {
  DIRECTORY_COPY_REFERENCE_OPERATION,
  differingTablesOf,
  directoryCopyFaultCauseOf,
  fileDirectoryCopyFault,
} from '../src/directory-copy-fault.js';

const ACTOR = platformActorId.parse('01JZ00000000000000000000SV');

function ledger() {
  const rows: { operation: string; stage: string | null; message: string }[] = [];
  return {
    rows,
    admin: {
      listOpsFailures: async () => rows.map((r) => ({ ...r })) as never,
      recordOpsFailure: async (e: { operation: string; stage?: string | null; message: string }) =>
        void rows.push({ operation: e.operation, stage: e.stage ?? null, message: e.message }),
    },
  };
}

const check = (table: string, over: Partial<DirectoryCopyReferenceCheck>): DirectoryCopyReferenceCheck => ({
  table, kind: 'append-only', snapshotRows: 10, missing: 0, changed: 0, changedColumns: {}, extra: 0, ddlChanged: false, ...over,
});

describe('a fault in the by-reference directory copy', () => {
  it('a failed read is one row for the copy however many times it is tried, and says what to do', async () => {
    const { rows, admin } = ledger();
    const file = () =>
      fileDirectoryCopyFault({ admin, actor: ACTOR, mode: 'on', day: '2026-12-27', cause: 'read-failed', detail: 'the directory ran out of memory' });
    expect(await file()).toBe(true);
    expect(await file()).toBe(false);
    expect(await file()).toBe(false);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ operation: DIRECTORY_COPY_REFERENCE_OPERATION, stage: 'read-failed' });
    expect(rows[0]!.message).toContain('directory copy of 2026-12-27 (by reference)');
    expect(rows[0]!.message).toContain('ran out of memory');
    expect(rows[0]!.message).toContain('set DIRECTORY_BACKUP_BY_REFERENCE back to off');
  });

  it('a missing referred part is a refused copy of its own cause, and a verify mismatch lists its tables in ONE row', async () => {
    const lost = substratError('conflict', 'directory table _substrat_admin_log lost 3 row(s) while this copy was read; start again');
    expect(directoryCopyFaultCauseOf(lost)).toBe('refused');
    expect(directoryCopyFaultCauseOf(substratError('conflict', 'this directory copy is gone'))).toBe('read-failed');
    expect(directoryCopyFaultCauseOf(new Error('boom'))).toBe('read-failed');

    const { rows, admin } = ledger();
    const tables = differingTablesOf([check('_substrat_admin_log', { missing: 2 }), check('vertical_version_migrations', { ddlChanged: true })]);
    await fileDirectoryCopyFault({ admin, actor: ACTOR, mode: 'verify', day: '2026-12-27', cause: 'differs', detail: tables });
    await fileDirectoryCopyFault({ admin, actor: ACTOR, mode: 'verify', day: '2026-12-27', cause: 'refused', detail: lost.message });
    expect(rows.map((r) => r.stage)).toEqual(['differs', 'refused']);
    expect(rows[0]!.message).toContain('_substrat_admin_log (2 missing, 0 changed, 0 extra), vertical_version_migrations (rebuilt)');
  });

  it('a whole copy files nothing, a new day is a new copy, and a copy read the old way files nothing either', async () => {
    const { rows, admin } = ledger();
    const f = (day: string, mode: 'off' | 'on') => fileDirectoryCopyFault({ admin, actor: ACTOR, mode, day, cause: 'read-failed', detail: 'x' });
    expect(await f('2026-12-27', 'off')).toBe(false);
    expect(await f('2026-12-27', 'on')).toBe(true);
    expect(await f('2026-12-28', 'on')).toBe(true);
    expect(rows).toHaveLength(2);
  });

  it('never throws when the ledger does', async () => {
    const admin = { listOpsFailures: async () => [], recordOpsFailure: async () => { throw new Error('down'); } };
    await expect(fileDirectoryCopyFault({ admin: admin as never, actor: ACTOR, mode: 'on', day: '2026-12-27', cause: 'differs', detail: 'x' })).resolves.toBe(false);
  });
});
