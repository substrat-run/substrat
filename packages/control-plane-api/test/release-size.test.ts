/**
 * `src/release-size.ts` (#2931): a release is measured when it is built, and one past half of what the builder accepts is a finding
 * for staff, once a day, before it is the release the builder refuses or the memory reset takes.
 */
import { describe, expect, it } from 'vitest';
import { RELEASE_BYTES_MAX, RELEASE_BYTES_WARN, platformActorId } from '@substrat-run/contracts';
import { RELEASE_SIZE_OPERATION, fileReleaseSizeFinding, releaseSizeMessageOf } from '../src/release-size.js';

const ACTOR = platformActorId.parse('01JZ00000000000000000000SV');
const MiB = 1024 * 1024;
const NOW = Date.parse('2026-12-24T10:00:00Z');

function admin() {
  const rows: { operation: string; message: string }[] = [];
  return {
    rows,
    admin: { listOpsFailures: async () => rows.map((r) => ({ ...r })) as never },
    record: (e: { operation: string; message: string }) => void rows.push({ operation: e.operation, message: e.message }),
  };
}

describe('the finding on a release\'s size', () => {
  it('is half of what the builder accepts', () => {
    expect(RELEASE_BYTES_WARN).toBe(RELEASE_BYTES_MAX / 2);
  });

  it('says the size and its share of the limit, with no name', () => {
    expect(releaseSizeMessageOf(18 * MiB, '2026-12-24')).toBe(
      '2026-12-24: a release built at 18.0 MiB, 75% of the 24 MiB the builder accepts. The builder holds each release in memory several times over, so one near the limit is the one a memory reset takes.',
    );
  });

  it('files one row for a release over the warning size, and not again that day, however large the next', async () => {
    const { rows, admin: a, record } = admin();
    const opts = { admin: a, record, actor: ACTOR, now: () => NOW };
    expect(await fileReleaseSizeFinding({ ...opts, bytes: RELEASE_BYTES_WARN + 1 })).toBe('filed');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ operation: RELEASE_SIZE_OPERATION });
    expect(await fileReleaseSizeFinding({ ...opts, bytes: RELEASE_BYTES_MAX })).toBe('already-filed');
    expect(rows).toHaveLength(1);
  });

  it('files nothing for a release at or under the warning size, or one that was not measured', async () => {
    const { rows, admin: a, record } = admin();
    const opts = { admin: a, record, actor: ACTOR, now: () => NOW };
    expect(await fileReleaseSizeFinding({ ...opts, bytes: RELEASE_BYTES_WARN })).toBe('within');
    expect(await fileReleaseSizeFinding({ ...opts, bytes: undefined })).toBe('within');
    expect(rows).toHaveLength(0);
  });
});
