/**
 * A temporary copy's removal is armed from the write itself: the tenant a write named and the expiry it wrote,
 * not a lookup of the scope in the directory's copy. A copy that cannot say whose the scope is (the write to
 * it failed just after, or it is behind) leaves the removal armed all the same.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import type { ControlPlaneDO } from '../src/control-plane-do.js';
import type { TenantDueItem } from '../src/tenant-due-work-do.js';

const NOW = () => new Date().toISOString();
const IN_AN_HOUR = () => new Date(Date.now() + 3_600_000).toISOString();
const PREVIEW = { kind: 'preview', name: 'copy', vertical: null, storageShape: 'sqlite', jurisdiction: null, forkedFrom: null, forkedAt: null } as const;

/** The due-work namespace, as the directory hands items over: one entry per `ensure`. */
function capture() {
  const handed: { tenant: string; items: TenantDueItem[] }[] = [];
  const ns = {
    idFromName: (name: string) => name,
    get: () => ({
      ensure: async (tenant: string, items: TenantDueItem[]) => {
        handed.push({ tenant, items });
        return { held: 0, started: items.length, overdue: 0 };
      },
    }),
  };
  return { handed, ns };
}

/** The directory's copy answering that it holds no row for any scope: the lookup the arming used to depend on. */
function blind(instance: ControlPlaneDO) {
  const real = (instance as unknown as { sql: SqlStorage }).sql;
  const sql = new Proxy(real, {
    get: (target, key) => {
      if (key !== 'exec') return Reflect.get(target, key).bind?.(target) ?? Reflect.get(target, key);
      return (query: string, ...bindings: unknown[]) =>
        /^\s*SELECT tenant_id FROM scopes WHERE scope_id/.test(query) ? { toArray: () => [] } : target.exec(query, ...bindings);
    },
  });
  Object.assign(instance, { sql });
}

async function directory() {
  const cp = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`reap-armed-${ulid()}`)) as DurableObjectStub<ControlPlaneDO>;
  const tenantId = `t-${ulid()}`;
  await runInDurableObject(cp, (instance) => instance.createTenant(tenantId, `armed-${ulid().toLowerCase()}`, 'Armed', NOW()));
  return { cp, tenantId };
}

const entry = (tenantId: string, scopeId: string) =>
  ({ id: ulid(), actor: 'staff', action: 'setScopeExpiresAt', tenantId, scopeId, vertical: null, before: null, after: null, at: NOW() });

describe('a temporary copy\'s removal is armed from the write', () => {
  it('arms a provisioned copy and a moved expiry for the tenant the write named, whatever the directory\'s copy holds; a copy with no expiry arms nothing', async () => {
    const { cp, tenantId } = await directory();
    const { handed, ns } = capture();
    const [fork, kept] = [ulid(), ulid()];
    const expiresAt = IN_AN_HOUR();
    await runInDurableObject(cp, async (instance) => {
      Object.assign(instance, { env: { ...env, TENANT_DUE_WORK: ns } });
      blind(instance);
      expect(await instance.provisionScope(tenantId, fork, { ...PREVIEW, slug: 'fork', expiresAt }, NOW())).toBe(true);
      expect(await instance.provisionScope(tenantId, kept, { ...PREVIEW, slug: 'kept', expiresAt: null }, NOW())).toBe(true);
    });
    await expect.poll(() => handed.length).toBe(1);
    expect(handed).toEqual([{ tenant: tenantId, items: [{ kind: 'snapshot', unit: fork, dueAt: Date.parse(expiresAt) }] }]);

    // Its expiry moved: armed for the new time. Pinned (`null`): nothing is armed, as it was not before.
    const later = new Date(Date.parse(expiresAt) + 3_600_000).toISOString();
    await runInDurableObject(cp, async (instance) => {
      Object.assign(instance, { env: { ...env, TENANT_DUE_WORK: ns } });
      blind(instance);
      expect(await instance.setScopeExpiresAt(fork, later, entry(tenantId, fork))).toBe(true);
      expect(await instance.setScopeExpiresAt(fork, null, entry(tenantId, fork))).toBe(true);
    });
    await expect.poll(() => handed.length).toBe(2);
    expect(handed[1]).toEqual({ tenant: tenantId, items: [{ kind: 'snapshot', unit: fork, dueAt: Date.parse(later) }] });
  });

  it('arms a preview\'s deadline moved by a poll while its copy move is live', async () => {
    const { cp, tenantId } = await directory();
    const { handed, ns } = capture();
    const [preview, move] = [ulid(), ulid()];
    const first = IN_AN_HOUR();
    const next = new Date(Date.parse(first) + 3_600_000).toISOString();
    await runInDurableObject(cp, async (instance, state) => {
      expect(await instance.provisionScope(tenantId, preview, { ...PREVIEW, slug: 'poll', expiresAt: first }, NOW())).toBe(true);
      expect(await instance.recordScopeScriptCopy(tenantId, preview, 'script', move)).toBe('recorded');
      const status = String(state.storage.sql.exec('SELECT status FROM scopes WHERE scope_id = ?', preview).one()['status']);
      Object.assign(instance, { env: { ...env, TENANT_DUE_WORK: ns } });
      blind(instance);
      expect(await instance.keepAlivePendingScopeCopy(tenantId, preview, move, status, first, next, entry(tenantId, preview))).toBe(true);
    });
    await expect.poll(() => handed.filter((h) => h.items.some((i) => i.kind === 'snapshot')).length).toBe(1);
    expect(handed.find((h) => h.items.some((i) => i.kind === 'snapshot'))).toEqual(
      { tenant: tenantId, items: [{ kind: 'snapshot', unit: preview, dueAt: Date.parse(next) }] });
  });

  it('arms nothing for a scope that is not a temporary copy', async () => {
    const { cp, tenantId } = await directory();
    const { handed, ns } = capture();
    await runInDurableObject(cp, async (instance) => {
      Object.assign(instance, { env: { ...env, TENANT_DUE_WORK: ns } });
      expect(await instance.provisionScope(tenantId, ulid(), { ...PREVIEW, kind: 'app', slug: 'app', expiresAt: IN_AN_HOUR() }, NOW())).toBe(true);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(handed).toEqual([]);
  });
});
