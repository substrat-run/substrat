import { describe, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId, type AdminLogEntry } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { issuerRewindOverview, type IssuerRewindDeps } from '../src/issuer-rewind.js';

/** The overview's to-do list says from when the log it read is whole, when the rewind is older than the log's window. */
const DAY = 86_400_000;
const actor = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());
const s = scopeId.parse(ulid());
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

function overviewOf(openSince: string, adminLogWindowDays?: number) {
  const point = { id: 'p1', takenAt: openSince };
  const intent = { id: ulid(), actor, action: 'rewindIssuer', tenantId: t, scopeId: s, vertical: null, before: null, causedBy: null, onBehalfOf: null, at: openSince,
    after: { change: 'rewind', operationId: 'R1', phase: 'intent', point, undo: point, note: 'n' } } as unknown as AdminLogEntry;
  const applied = { ...intent, id: ulid(), after: { ...(intent.after as object), phase: 'applied' } } as unknown as AdminLogEntry;
  const deps = {
    actor, tenantId: t, scopeId: s,
    admin: {
      auditLog: async (_a: unknown, f: { action?: string | string[] }) => (Array.isArray(f.action) && f.action.includes('rewindIssuer') ? [applied, intent] : []),
      listTenants: async () => [],
    },
    issuer: { issuerRewindState: async () => ({ points: [], open: [] }) },
    ...(adminLogWindowDays !== undefined ? { adminLogWindowDays } : {}),
  } as unknown as IssuerRewindDeps;
  return issuerRewindOverview(deps);
}

describe('the rewind overview against the admin log window', () => {
  it('names the time the list is whole from when the rewind is older than the window, and not otherwise', async () => {
    const old = await overviewOf(ago(60), 40);
    expect(old.todo!.since).toBe(old.rewinds[0]!.point.takenAt);
    expect(Date.parse(old.todo!.wholeFrom!)).toBeGreaterThan(Date.now() - 41 * DAY);
    expect(Date.parse(old.todo!.wholeFrom!)).toBeLessThan(Date.now() - 39 * DAY);
    // Inside the window, or where the log is not pruned, the list is whole and says nothing.
    expect((await overviewOf(ago(10), 40)).todo).not.toHaveProperty('wholeFrom');
    expect((await overviewOf(ago(60))).todo).not.toHaveProperty('wholeFrom');
  });
});
