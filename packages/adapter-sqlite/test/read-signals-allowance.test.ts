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
const handler = (fn: (ctx: Ctx) => Promise<unknown>) => fn as unknown as OperationHandler<never, unknown>;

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
    'shown/page': handler(async (ctx) => {
      const rows = ctx.sql.query<{ id: number }>('SELECT id FROM shown_rows ORDER BY id');
      return { entries: rows.slice(0, 5), nextCursor: null };
    }),
  }),
};

const dir = mkdtempSync(join(tmpdir(), 'substrat-allowance-'));
const host = new SqliteScopeHost({ dir, readSignals: true, readSignalLimits: { ...READ_SIGNAL_LIMITS, personRowsPerMinute: 60 } });
afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

it('charges the rows a page shows, and refuses when those are spent', async () => {
  const staff = platformActorId.parse(ulid());
  const alice = principalId.parse(ulid());
  const t = tenantIdOf.parse(ulid());
  const s = scopeIdOf.parse(ulid());
  host.registerModule(shownMod);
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
