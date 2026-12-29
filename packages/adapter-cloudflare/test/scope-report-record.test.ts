/**
 * K-74: the admin row for a scope's own delete, told over the app's door (`recordScopeReport`): a repeat writes nothing, a
 * report from the future or older than the last row is refused, and one row is written for each UTC day it is told.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { CloudflareScopeHost } from '../src/host.js';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';

const staff = platformActorId.parse(ulid());
const T = (s: string) => Date.parse(s);

describe('recordScopeReport', () => {
  const world = async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `acme-${t.slice(-8).toLowerCase()}`, name: 'Acme' });
    const s = scopeId.parse(ulid());
    const tell = (r: { at: string; upTo: number; count?: number }, now: string) =>
      host.recordScopeReport(staff, t, s, { count: r.count ?? 1, through: '2026-12-01T00:00:00.000Z', at: r.at, upTo: r.upTo }, T(now));
    return { tell };
  };

  it('writes a report once and answers the same report again as a repeat', async () => {
    const { tell } = await world();
    expect(await tell({ at: '2026-12-10T01:00:00.000Z', upTo: 1 }, '2026-12-10T02:00:00Z')).toBe('written');
    expect(await tell({ at: '2026-12-10T01:00:00.000Z', upTo: 1 }, '2026-12-10T02:01:00Z')).toBe('repeat');
  });

  it('holds one row for each day it is told: a second delete of the day is written the next day, however long after', async () => {
    const { tell } = await world();
    expect(await tell({ at: '2026-12-10T01:00:00.000Z', upTo: 1 }, '2026-12-10T02:00:00Z')).toBe('written');
    expect(await tell({ at: '2026-12-10T02:00:00.000Z', upTo: 2 }, '2026-12-10T03:00:00Z')).toBe('refused');
    // The same report, told a day on and ten days on: the scope has nothing more to delete, and still gets its row.
    expect(await tell({ at: '2026-12-10T02:00:00.000Z', upTo: 2 }, '2026-12-20T01:00:00Z')).toBe('written');
    expect(await tell({ at: '2026-12-10T02:00:00.000Z', upTo: 2 }, '2026-12-20T02:00:00Z')).toBe('repeat');
  });

  it('refuses a report from the future, one not later than the last row, and a count below one', async () => {
    const { tell } = await world();
    expect(await tell({ at: '2027-01-01T00:00:00.000Z', upTo: 3 }, '2026-12-20T01:00:00Z')).toBe('refused');
    expect(await tell({ at: '2026-12-10T01:00:00.000Z', upTo: 1, count: 0 }, '2026-12-10T02:00:00Z')).toBe('refused');
    expect(await tell({ at: '2026-12-10T01:00:00.000Z', upTo: 1 }, '2026-12-10T02:00:00Z')).toBe('written');
    expect(await tell({ at: '2026-12-09T01:00:00.000Z', upTo: 5 }, '2026-12-11T02:00:00Z')).toBe('refused');
  });

  it('writes a restored scope\'s report: a later at with a lower upTo refuses nothing by itself', async () => {
    const { tell } = await world();
    expect(await tell({ at: '2026-12-10T01:00:00.000Z', upTo: 9 }, '2026-12-10T02:00:00Z')).toBe('written');
    expect(await tell({ at: '2026-12-21T00:00:00.000Z', upTo: 1 }, '2026-12-21T01:00:00Z')).toBe('written');
  });
});
