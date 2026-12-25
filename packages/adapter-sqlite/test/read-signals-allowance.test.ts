/**
 * What a person's asks cost the per-minute row allowance (#4580): the rows the answers show, not the
 * rows a run read to find them. A list of 300 rows whose page shows 5 reads 300 and shows 5. Charged by
 * rows read, a person on a 60-row allowance was refused at their second ask; charged by rows shown,
 * they get twelve.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { moduleManifest, platformActorId, principalId, scopeId as scopeIdOf, tenantId as tenantIdOf } from '@substrat-run/contracts';
import { READ_SIGNAL_LIMITS, ulid, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import { testOperations } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

type Ctx = Parameters<OperationHandler<never, unknown>>[0];
const handler = (fn: (ctx: Ctx, input?: never) => Promise<unknown>) => fn as unknown as OperationHandler<never, unknown>;

const shownMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@test/shown',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'shown',
  }),
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE shown_rows (id INTEGER PRIMARY KEY);' }],
  ...testOperations({
    'shown/fill': handler(async (ctx) => {
      ctx.sql.exec('WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 300) INSERT INTO shown_rows SELECT x FROM n');
    }),
    // Looks at every row to find the five it shows.
    'shown/page': handler(async (ctx, input?: never) => {
      const rows = ctx.sql.query<{ id: number }>('SELECT id FROM shown_rows ORDER BY id');
      return { entries: rows.slice(0, (input as { limit?: number } | undefined)?.limit ?? 5), nextCursor: null };
    }),
    // Looks at every row and answers something that is no list.
    'shown/count': handler(async (ctx) => ({ n: ctx.sql.query<{ id: number }>('SELECT id FROM shown_rows').length })),
    // Looks at every row, then fails.
    'shown/boom': handler(async (ctx) => {
      ctx.sql.query('SELECT id FROM shown_rows');
      throw new Error('boom');
    }),
  }),
};

const dir = mkdtempSync(join(tmpdir(), 'substrat-allowance-'));
const wide = mkdtempSync(join(tmpdir(), 'substrat-allowance-read-'));
// Rows shown are never the limit here: only the ceiling on rows looked at is small.
const readHost = new SqliteScopeHost({ dir: wide, readSignals: true, readSignalLimits: { ...READ_SIGNAL_LIMITS, personRowsReadPerMinute: 1_000 } });
const host = new SqliteScopeHost({ dir, readSignals: true, readSignalLimits: { ...READ_SIGNAL_LIMITS, personRowsPerMinute: 60 } });
afterAll(async () => {
  await host.close();
  await readHost.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(wide, { recursive: true, force: true });
});

const registered = new Set<SqliteScopeHost>();

/** A scope on `h` with 300 rows, and a stub of a fresh person on it. */
async function scopeOn(h: SqliteScopeHost) {
  const staff = platformActorId.parse(ulid());
  const t = tenantIdOf.parse(ulid());
  const s = scopeIdOf.parse(ulid());
  if (!registered.has(h)) h.registerModule(shownMod);
  registered.add(h);
  await h.admin.createTenant(staff, { id: t, slug: `allowance-${t.slice(-6).toLowerCase()}`, name: 'Allowance' });
  await h.admin.grantEntitlement(staff, t, 'shown');
  await h.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'shown-vertical' });
  await h.admin.activateScope(staff, t, s);
  const stub = await h.getScope(principalId.parse(ulid()), t, s);
  await stub.invoke('shown/fill', {});
  return stub;
}

// Each asks 300 rows looked at and shows at most five, one, or one for a failure. The ceiling is 1 000,
// the host counts 300 an ask, so four are answered and the fifth is refused, whatever the answer shows.
it.each([
  ['a page of one', 'shown/page', { limit: 1 }],
  ['a small page', 'shown/page', { limit: 5 }],
  ['an answer that is no list', 'shown/count', undefined],
  ['an error', 'shown/boom', undefined],
])('bounds the rows looked at whatever the answer shows: %s (#4580)', async (_name, operation, input) => {
  const stub = await scopeOn(readHost);
  let answered = 0;
  let refused: string | null = null;
  for (; answered < 20 && refused === null; answered++) {
    refused = await stub.readTogether!([{ id: `r${answered}`, operation, ...(input ? { input } : {}) }]).then(
      () => null,
      (e: unknown) => (e as { code?: string }).code ?? 'failed',
    );
  }
  expect({ refused, answered: answered - 1 }).toEqual({ refused: 'rate_limited', answered: 4 });
});

it('charges the rows a page shows, and refuses when those are spent', async () => {
  const staff = platformActorId.parse(ulid());
  const alice = principalId.parse(ulid());
  const t = tenantIdOf.parse(ulid());
  const s = scopeIdOf.parse(ulid());
  if (!registered.has(host)) host.registerModule(shownMod);
  registered.add(host);
  await host.admin.createTenant(staff, { id: t, slug: `allowance-${t.slice(-6).toLowerCase()}`, name: 'Allowance' });
  await host.admin.grantEntitlement(staff, t, 'shown');
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'shown-vertical' });
  await host.admin.activateScope(staff, t, s);
  const stub = await host.getScope(alice, t, s);
  await stub.invoke('shown/fill', {});

  let answered = 0;
  for (; answered < 20; answered++) {
    const failed = await stub.readTogether!([{ id: `r${answered}`, operation: 'shown/page' }]).then(
      () => null,
      (e: unknown) => (e as { code?: string }).code ?? 'failed',
    );
    if (failed) {
      expect(failed).toBe('rate_limited');
      break;
    }
  }
  expect(answered).toBe(12);
});
