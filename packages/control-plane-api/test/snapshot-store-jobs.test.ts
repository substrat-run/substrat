import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { snapshotStoreJobAdmission, snapshotStoreJobStarts } from '../src/snapshot-store-jobs.js';

/** `SNAPSHOT_STORE_JOBS` (#2854): exact tenant and app pairs start a snapshot in a job; nothing else does. */
describe('which snapshots may start in a store job', () => {
  const t = ulid();
  const u = ulid();

  it('unset, blank or off admits no tenant and no app', () => {
    for (const setting of [undefined, '', '  ', 'off']) {
      expect(snapshotStoreJobAdmission(setting)).toEqual({ state: 'off' });
      expect(snapshotStoreJobStarts(setting)(t, 'snapdocs')).toBe(false);
    }
  });

  it('admits exactly the pairs it names: not the tenant’s other apps, nor the app under another tenant', () => {
    const starts = snapshotStoreJobStarts(` ${t}:snapdocs , ${u}:other `);
    expect(starts(t, 'snapdocs')).toBe(true);
    expect(starts(u, 'other')).toBe(true);
    expect(starts(t, 'other')).toBe(false);
    expect(starts(u, 'snapdocs')).toBe(false);
  });

  it('refuses the whole value when any entry is not an exact pair, so its valid pairs start nothing, and warns once per value', () => {
    for (const setting of ['all', t, `${t}:snapdocs,all`, `${t}:snapdocs,${u}`, `${t}:snapdocs:x`, `${t}:Not A Slug`, 'tenant:snapdocs', `${t}:snapdocs,`, 7]) {
      expect(snapshotStoreJobAdmission(setting)).toMatchObject({ state: 'refused' });
      const warnings: string[] = [];
      const starts = snapshotStoreJobStarts(setting, (message) => warnings.push(message));
      snapshotStoreJobStarts(setting, (message) => warnings.push(message));
      expect(starts(t, 'snapdocs')).toBe(false);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/^SNAPSHOT_STORE_JOBS: /);
    }
  });
});
