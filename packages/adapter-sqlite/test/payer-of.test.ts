// D-80/D-88: who pays for a tenant has two spellings, `payerOf` (TypeScript, through the host) and
// `payerSql` (a subquery for directory SQL that cannot call TypeScript, such as a trigger). They are
// held to each other here, on the same directory rows: the real `tenants` table this host writes.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { platformActorId, tenantId, type TenantId } from '@substrat-run/contracts';
import { payerOf, payerSql, ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';

const staff = platformActorId.parse(ulid());
const id = () => tenantId.parse(ulid());
let dir: string;
let host: SqliteScopeHost;
const t: Record<string, TenantId> = {};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'payer-of-'));
  host = new SqliteScopeHost({ dir });
  // name → the tenant that provisioned it. `deep` has four ancestors, one more than provisioning
  // allows, so both spellings are seen to stop at the same tenant past the bound.
  const tree: [string, string | null][] = [
    ['direct', null], ['manager', null], ['managed', 'manager'], ['nested', 'managed'],
    ['root', null], ['l1', 'root'], ['l2', 'l1'], ['l3', 'l2'], ['deep', 'l3'],
  ];
  for (const [name, parent] of tree) {
    t[name] = id();
    await host.admin.createTenant(staff, { id: t[name]!, slug: `${name}-${t[name]!.slice(-6).toLowerCase()}`, name, provisionedByTenant: parent ? t[parent]! : null });
  }
});

afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

it('gives the root of the provisioning chain, and payerSql agrees on every tenant', async () => {
  const expected: Record<string, string> = {
    direct: 'direct', manager: 'manager', managed: 'manager', nested: 'manager',
    root: 'root', l3: 'root',
    // Past the bound both stop after three ancestors; provision-tenant never builds this chain.
    deep: 'l1',
  };
  const db = new Database(join(dir, '_directory.sqlite'), { readonly: true });
  try {
    const sql = db.prepare(`SELECT ${payerSql('?')} AS payer`);
    for (const [name, payer] of Object.entries(expected)) {
      expect(await payerOf(host.admin, staff, t[name]!), name).toBe(t[payer]);
      expect((sql.get(t[name]) as { payer: string | null }).payer, name).toBe(t[payer]);
    }
    const unknown = id();
    expect(await payerOf(host.admin, staff, unknown)).toBeNull();
    expect((sql.get(unknown) as { payer: string | null }).payer).toBeNull();
  } finally {
    db.close();
  }
});
