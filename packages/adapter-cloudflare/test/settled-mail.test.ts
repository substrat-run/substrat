import { env, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { platformActorId, platformRequestId, principalId, scopeId, SEND_EMAIL_KIND, tenantId } from '@substrat-run/contracts';
import { listMod } from '@substrat-run/contract-tests';
import { createUlid, ulid, UNSAFE_allowAllChecker, type SettledMailAnswer, type StoredMailMode } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * A scope's settled mail on a Durable Object: the column and the index a scope from before them gets on its
 * wake, the visit that clears by them, and the intent ids, whose floor is read at the first mint and not at the
 * wake. What a visit decides per row is the kernel's test (`settled-mail.test.ts`).
 */
const INDEX = '_substrat_platform_requests_mail';
const MAIL = { to: 'ada@example.com', subject: 'Confirm', html: '<p>capability-123</p>', text: 'capability-123' };
const OLD = '2026-01-01T00:00:00.000Z';

describe('settled mail on a Durable Object', () => {
  const staff = platformActorId.parse(ulid());
  const alice = principalId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  let host: CloudflareScopeHost;
  // A fresh stub each time: `state.abort()` poisons the one it was called through.
  const stub = () => env.SCOPE.get(env.SCOPE.idFromName(s));
  const evict = () => runInDurableObject(stub(), (_i, state) => state.abort('evicted')).catch(() => undefined);
  const sql = <T>(query: string, ...bindings: unknown[]) =>
    runInDurableObject(stub(), (_i, state) => state.storage.sql.exec(query, ...bindings).toArray() as T[]);
  const ask = async () =>
    platformRequestId.parse(await (await host.getScope(alice, t, s)).invoke<string>('platform/request', { kind: SEND_EMAIL_KIND, payload: MAIL }));
  const visit = (due: boolean, storedMail?: StoredMailMode) =>
    runInDurableObject(stub(), async (instance) =>
      (instance as unknown as {
        pruneDrainedEventsReporting(before: string, limit: number, executors: [], due: boolean, storedMail?: StoredMailMode): Promise<{ settledMail?: SettledMailAnswer }>;
      }).pruneDrainedEventsReporting(OLD, 10, [], due, storedMail).then((a) => a.settledMail));

  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
    host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, checker: UNSAFE_allowAllChecker });
    host.registerModule(listMod);
    await host.admin.createTenant(staff, { id: t, slug: `settled-mail-${ulid().toLowerCase()}`, name: 'Settled mail' });
    await host.admin.grantEntitlement(staff, t, 'list');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'list-vertical' });
    await host.admin.activateScope(staff, t, s);
  });
  afterAll(() => host.close());

  it('a scope from before the column gets it on its wake; its mail is counted, then cleared when asked, by the index', async () => {
    await sql(`DROP INDEX ${INDEX}`);
    await sql('ALTER TABLE _substrat_platform_requests DROP COLUMN mail_due');
    await sql(
      `INSERT INTO _substrat_platform_requests (id, kind, payload, requested_by, status, attempts, requested_at, settled_at)
       VALUES ('01AAAAAAAAAAAAAAAAAAAAAAAA', ?, ?, '{}', 'done', 1, ?, ?)`,
      SEND_EMAIL_KIND, JSON.stringify(MAIL), OLD, OLD,
    );
    await evict();
    const stored = () => sql<{ payload: string; mail_due: string | null }>(`SELECT payload, mail_due FROM _substrat_platform_requests WHERE id = '01AAAAAAAAAAAAAAAAAAAAAAAA'`);

    // Out of the scope's hour a visit does not look at its mail.
    expect(await visit(false, 'clear')).toBeUndefined();
    expect(await visit(true)).toBeUndefined();
    expect(await visit(true, 'count')).toMatchObject({ due: 0, stored: { mode: 'count', mails: 1, oldest: OLD } });
    expect((await stored())[0]).toEqual({ payload: JSON.stringify(MAIL), mail_due: null });
    expect(await visit(true, 'clear')).toMatchObject({ stored: { mode: 'clear', mails: 1 } });
    expect((await stored())[0]).toMatchObject({ mail_due: 'done', payload: expect.not.stringMatching(/ada@|capability/) });

    const plan = await sql<{ detail: string }>(
      `EXPLAIN QUERY PLAN SELECT id FROM _substrat_platform_requests INDEXED BY ${INDEX}
        WHERE kind IN ('send-email', 'connect-link-send') AND COALESCE(mail_due, '') < 'a' AND status != 'pending' AND mail_due <= ? ORDER BY mail_due LIMIT 1`, OLD);
    expect(plan.map((r) => r.detail).join()).toContain(`SEARCH _substrat_platform_requests USING INDEX ${INDEX}`);
  });

  it('a visit whose mail step fails still answers its prune', async () => {
    await sql(`CREATE TRIGGER mail_fault BEFORE UPDATE ON _substrat_platform_requests BEGIN SELECT RAISE(ABORT, 'a test fault'); END`);
    await sql(`INSERT INTO _substrat_platform_requests (id, kind, payload, requested_by, status, attempts, requested_at, settled_at)
       VALUES ('01AAAAAAAAAAAAAAAAAAAAAAAB', ?, ?, '{}', 'done', 1, ?, ?)`, SEND_EMAIL_KIND, JSON.stringify(MAIL), OLD, OLD);
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const answer = await runInDurableObject(stub(), (instance) =>
        (instance as unknown as { pruneDrainedEventsReporting(...a: unknown[]): Promise<unknown> }).pruneDrainedEventsReporting(OLD, 10, [], true, 'clear'));
      expect(answer).toEqual({ pruned: 0 });
      expect(said).toHaveBeenCalledTimes(1);
    } finally {
      said.mockRestore();
      await sql('DROP TRIGGER mail_fault');
    }
    expect((await sql<{ payload: string }>(`SELECT payload FROM _substrat_platform_requests WHERE id = '01AAAAAAAAAAAAAAAAAAAAAAAB'`))[0]?.payload).toBe(JSON.stringify(MAIL));
  });

  it('an intent asked after a restart sorts after every one before it, also when the clock has gone back', async () => {
    const first = await ask();
    const second = await ask();
    expect(second > first).toBe(true);
    // As written by an instance whose clock ran an hour ahead of the one that wakes next.
    const ahead = createUlid()(Date.now() + 3_600_000);
    await sql('UPDATE _substrat_platform_requests SET id = ? WHERE id = ?', ahead, second);
    await evict();
    const third = await ask();
    const fourth = await ask();
    expect(third > ahead).toBe(true);
    expect(fourth > third).toBe(true);
    // Every pending page is read on from the last id of the one before.
    const pending = await sql<{ id: string }>(`SELECT id FROM _substrat_platform_requests WHERE status = 'pending' ORDER BY id`);
    expect(pending.map((r) => r.id)).toEqual([first, ahead, third, fourth]);
  });
});
