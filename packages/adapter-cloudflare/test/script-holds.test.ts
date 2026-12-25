import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { platformActorId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox, type ScriptHolds } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';
import type { ControlPlaneDO } from '../src/control-plane-do.js';
import { offendingSteps, planned, SqlWatch } from './sql-plan-guard.js';

/**
 * #5265: the directory's read by script name, and the indexes it adds to `scopes` and the copy ledger.
 * The directory never runs `ANALYZE`, so an index on `scopes (vertical)` alone was taken over the tenant's
 * own index by every lookup of one tenant's scopes of an app: each then read every install of the app.
 */
const NOW = '2026-12-25T00:00:00.000Z';
const APP = 'acme/big';

function directory(): DurableObjectStub<ControlPlaneDO> {
  return env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`script-holds-${ulid()}`)) as DurableObjectStub<ControlPlaneDO>;
}

function tenantIn(sql: SqlStorage): string {
  const t = ulid();
  sql.exec(`INSERT INTO tenants (tenant_id, slug, name, status, created_at) VALUES (?, ?, 't', 'active', ?)`, t, `t-${t.toLowerCase()}`, NOW);
  return t;
}

function scopeIn(sql: SqlStorage, t: string, vertical: string, status: string, servingRef: string | null): string {
  const s = ulid();
  sql.exec(`INSERT INTO scopes (scope_id, tenant_id, slug, kind, name, vertical, status, serving_ref, created_at) VALUES (?, ?, ?, 'install', 'n', ?, ?, ?, ?)`,
    s, t, `s-${s.toLowerCase()}`, vertical, status, servingRef, NOW);
  return s;
}

describe('the read by script name (#5265)', () => {
  it("leaves one tenant's lookups of an app on the tenant, however many installs the app has", async () => {
    const stub = directory();
    const asking = await runInDurableObject(stub, (_i, state) => {
      const sql = state.storage.sql;
      // 400 installs of the app in other tenants, two in the asking one.
      for (let i = 0; i < 40; i++) {
        const t = tenantIn(sql);
        for (let k = 0; k < 10; k++) scopeIn(sql, t, APP, 'active', APP);
      }
      const t = tenantIn(sql);
      scopeIn(sql, t, APP, 'active', APP);
      scopeIn(sql, t, APP, 'active', APP);
      return t;
    });
    const watch = new SqlWatch();
    await watch.watch('directory', stub);
    try {
      const rows = await runInDurableObject(stub, async (instance: ControlPlaneDO, state) => {
        const sql = state.storage.sql;
        const exec = sql.exec.bind(sql);
        const cursors: { rowsRead: number }[] = [];
        sql.exec = ((q: string, ...b: unknown[]) => { const c = exec(q, ...(b as [])); cursors.push(c); return c; }) as typeof sql.exec;
        try {
          expect(await instance.homeScopeOf(asking as never, APP)).not.toBeNull();
          expect(await instance.listScopes({ tenantId: asking, vertical: APP })).toHaveLength(2);
        } finally {
          sql.exec = exec;
        }
        return cursors.reduce((n, c) => n + c.rowsRead, 0);
      });
      const { plans } = await planned(watch);
      const scopeReads = plans.filter((p) => /\bFROM scopes\b/.test(p.query) && /tenant_id = \?/.test(p.query) && /vertical = \?/.test(p.query));
      expect(scopeReads.length).toBeGreaterThanOrEqual(2);
      // `productionHomeIn` (`homeScopeOf`) and `listScopes`: searched on the tenant, never on the app alone.
      for (const p of scopeReads) expect(p.plan.join(' | '), p.query).toMatch(/SEARCH scopes USING (COVERING )?INDEX \S+ \([^)]*tenant_id=\?/);
      // Both reads together, against the 400 rows an app-wide search would read.
      expect(rows).toBeLessThan(40);
    } finally {
      watch.release();
    }
  });

  it('answers every holder of a script, each statement by script name through an index', async () => {
    const stub = directory();
    const ref = 'gone';
    await runInDurableObject(stub, (_i, state) => {
      const sql = state.storage.sql;
      const t = tenantIn(sql);
      scopeIn(sql, t, 'acme/other', 'active', ref);
      scopeIn(sql, t, 'acme/other', 'archived', ref);
      scopeIn(sql, t, 'acme/other', 'reaped', ref);
      scopeIn(sql, t, 'gone', 'suspended', null);
      const live = scopeIn(sql, t, 'acme/other', 'active', null);
      const reaped = scopeIn(sql, t, 'acme/other', 'reaped', null);
      for (const s of [live, reaped]) {
        sql.exec(`INSERT INTO scope_script_copies (tenant_id, scope_id, script_ref, move_id, state) VALUES (?, ?, ?, ?, 'done')`, t, s, ref, ulid());
      }
      sql.exec(`INSERT INTO app_environments (tenant_id, vertical, name, created_at, created_by, serving_ref) VALUES (?, 'acme/other', 'staging', ?, 'x', ?)`, tenantIn(sql), NOW, ref);
      // Rows of other scripts, which no statement may read whole to skip.
      for (let i = 0; i < 50; i++) scopeIn(sql, t, `acme/noise-${i}`, 'active', `acme-noise-${i}`);
    });
    const watch = new SqlWatch();
    await watch.watch('directory', stub);
    let holds: ScriptHolds;
    try {
      holds = await runInDurableObject(stub, (instance: ControlPlaneDO) => instance.scriptHolds({ refs: [ref], vertical: 'gone', limit: 100 }));
      const { plans } = await planned(watch);
      const reads = plans.filter((p) => /\bFROM (scopes|scope_script_copies)\b/.test(p.query));
      expect(reads.length).toBe(4);
      // Every statement by script name searches an index. The deleted app's own scopes are the one scan, as
      // every read of an app's scopes across tenants is: an index on `vertical` moves the per-tenant reads.
      const scans = reads.filter((p) => offendingSteps(p).length > 0).map((p) => p.query.replace(/\s+/g, ' '));
      expect(scans).toEqual([expect.stringMatching(/FROM scopes WHERE vertical = \? AND status <> 'reaped'/)]);
    } finally {
      watch.release();
    }
    const statuses = (pick: (s: ScriptHolds['scopes'][number]) => boolean) => holds.scopes.filter(pick).map((s) => s.status).sort();
    expect(statuses((s) => s.servingRef === ref)).toEqual(['active', 'archived']);
    expect(statuses((s) => s.vertical === 'gone')).toEqual(['suspended']);
    expect(holds.copies.map((c) => c.state)).toEqual(['done', 'done']);
    // The scope of each copy, in any status, so a reaped scope's done copy can be told from a live one's.
    expect(statuses((s) => s.servingRef === null && s.vertical === 'acme/other')).toEqual(['active', 'reaped']);
    expect(holds.environmentRefs).toEqual([ref]);
  });

  it('answers through the hosted host\'s admin, the entry the app delete uses, and refuses a full page', async () => {
    await warmControlPlane(env.CONTROL_PLANE);
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
    const staff = platformActorId.parse(ulid());
    // Names of this case alone: the directory instance is the one every hosted host in this file addresses.
    const ref = `gone-${ulid().toLowerCase()}`;
    const app = `acme/${ref}`;
    const major = `${ref}_m1`;
    await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), (_i, state) => {
      const sql = state.storage.sql;
      const t = tenantIn(sql);
      scopeIn(sql, t, 'acme/other', 'active', ref);
      scopeIn(sql, t, 'acme/other', 'archived', ref);
      scopeIn(sql, t, 'acme/other', 'reaped', ref);
      scopeIn(sql, t, app, 'suspended', null);
      const live = scopeIn(sql, t, 'acme/other', 'active', null);
      const reaped = scopeIn(sql, t, 'acme/other', 'reaped', null);
      for (const s of [live, reaped]) {
        sql.exec(`INSERT INTO scope_script_copies (tenant_id, scope_id, script_ref, move_id, state) VALUES (?, ?, ?, ?, 'done')`, t, s, ref, ulid());
      }
      sql.exec(`INSERT INTO app_environments (tenant_id, vertical, name, created_at, created_by, serving_ref) VALUES (?, 'acme/other', 'staging', ?, 'x', ?)`, tenantIn(sql), NOW, ref);
      sql.exec(`INSERT INTO app_environments (tenant_id, vertical, name, created_at, created_by, earlier_majors) VALUES (?, 'acme/else', 'staging', ?, 'x', ?)`,
        tenantIn(sql), NOW, JSON.stringify([{ major: 1, ref: major }]));
    });
    const holds = await host.admin.scriptHolds(staff, { refs: [ref, major], vertical: app, limit: 100 });
    const statuses = (pick: (s: ScriptHolds['scopes'][number]) => boolean) => holds.scopes.filter(pick).map((s) => s.status).sort();
    expect(statuses((s) => s.servingRef === ref)).toEqual(['active', 'archived']);
    expect(statuses((s) => s.vertical === app)).toEqual(['suspended']);
    expect(holds.copies.map((c) => c.state)).toEqual(['done', 'done']);
    expect(statuses((s) => s.servingRef === null && s.vertical === 'acme/other')).toEqual(['active', 'reaped']);
    expect(holds.environmentRefs.sort()).toEqual([ref, major].sort());
    // A statement answering as many rows as the page holds is refused through the same entry, never read as the whole answer.
    await expect(host.admin.scriptHolds(staff, { refs: [ref, major], vertical: app, limit: 2 })).rejects.toThrow(/2 or more/);
  });
});
