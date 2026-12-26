import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import {
  CONNECTION_SHARES_KEY,
  connectionId,
  platformActorId,
  scopeId,
  tenantId,
  sourceBindingModeKey,
  type Connection,
  type ConnectionBindingAudit,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import type { ScopeHost } from '@substrat-run/kernel';
import {
  SERVICE_TOKEN_HEADER,
  createControlPlaneApi,
  mintTenantToken,
  readSourceBindingMode,
  setSourceBindingMode,
  tenantTokenAuth,
  type SourceBindingModeOptions,
  type SourceUploadPrepared,
} from '../src/index.js';

/**
 * #4315 (§11 Q3, Q4): the tenant's door to choose read or read-write for one bound folder. It writes
 * only the stored choice the contracts already define, audits each change, refuses a provider that
 * cannot upload, and ends the folder's open uploads before a switch back to read.
 */
const TENANT = '01JZ0000000000000000TEN001' as TenantId;
const SCOPE = '01JZ0000000000000000SCP001' as ScopeId;
const actor = platformActorId.parse('01JZ0000000000000000ACT001');
const NOW = Date.parse('2026-12-25T12:00:00Z');
const BOUND_AT = '2026-12-01T00:00:00.000Z';
const target = { tenantId: TENANT, scopeId: SCOPE, connectionId: 'conn-1' };

// The scope's own connection unless a test says otherwise: the scope's key is the rule for it.
const connection = (over: Partial<Connection> = {}): Connection =>
  ({ id: 'conn-1', tenantId: TENANT, vertical: 'files', provider: 'acme.files', status: 'active', ownerScopeId: SCOPE, externalAccountRef: null, createdBy: 'HOLDER', ...over }) as Connection;

function world(over: { conn?: Connection; prepared?: 'disconnected' | 'unsupported'; conditionalCreate?: boolean; writeFails?: boolean; noRoot?: boolean; abortFails?: boolean; shared?: boolean; landed?: boolean } = {}) {
  if (over.shared || over.landed) over = { conn: connection({ ownerScopeId: null }), ...over };
  const state = new Map<string, unknown>();
  // D-99: the tenant's connection, put on this scope's share list by the person who connected it.
  if (over.shared) state.set(CONNECTION_SHARES_KEY, { connectionId: 'conn-1', scopes: [{ scopeId: SCOPE, sharedBy: 'HOLDER', sharedAt: '2026-12-02T00:00:00.000Z' }] });
  const audit: ConnectionBindingAudit[] = [];
  const order: string[] = [];
  const host = {
    admin: {
      listConnections: async () => [over.conn ?? connection()],
      getConnectorState: async (_c: string, key: string) => state.get(key),
      putConnectorState: async (_c: string, key: string, value: unknown) => {
        if (over.writeFails) throw new Error('the directory is down');
        order.push('write');
        state.set(key, value);
      },
      // The directory's compare-and-set, as both hosts keep it: the JSON the row holds against the expected one.
      putConnectorStateFenced: async (_c: string, fence: { key: string; expected: unknown }, writes: { key: string; value: unknown }[]) => {
        if (over.writeFails) throw new Error('the directory is down');
        if (JSON.stringify(state.get(fence.key)) !== JSON.stringify(fence.expected)) return false;
        for (const w of writes) {
          order.push('write');
          state.set(w.key, w.value);
        }
        return true;
      },
      recordConnectionBindingChange: async (_a: unknown, entry: ConnectionBindingAudit) => {
        audit.push(entry);
      },
    },
  } as unknown as ScopeHost;
  const options: SourceBindingModeOptions = {
    uploader: async (): Promise<SourceUploadPrepared> => {
      if (over.prepared) return { ok: false, why: over.prepared };
      const stored = state.get(sourceBindingModeKey(SCOPE)) as { mode: 'read' | 'read-write'; boundAt: string } | undefined;
      return {
        ok: true,
        binding: { scopeId: SCOPE, operation: 'files/land', permission: 'files:land', options: over.noRoot ? {} : { fileSourceRoot: { bucket: 'archive', prefix: 'team/contracts' } }, declared: {}, boundAt: BOUND_AT } as never,
        mode: stored?.boundAt === BOUND_AT ? stored.mode : 'read',
        presign: { scheme: 's3-sigv4', urlStyle: 'path' } as never,
        upload: { conditionalCreate: over.conditionalCreate ?? true } as never,
        typedHost: 'files.example.net',
        call: (async () => ({ ok: false })) as never,
        land: async () => {},
      };
    },
    now: () => NOW,
    abortOpenUploads: async () => {
      order.push('abort');
      if (over.abortFails) throw new Error('the storage did not answer');
    },
  };
  return { host, options, state, audit, order };
}

describe('the tenant door to a bound folder’s mode', () => {
  it('reads read for a folder nobody chose for, with whether the provider refuses an overwrite itself', async () => {
    const w = world({ conditionalCreate: false });
    expect(await readSourceBindingMode(w.host, actor, target, w.options)).toEqual({
      connectionId: 'conn-1',
      scopeId: SCOPE,
      mode: 'read',
      conditionalCreate: false,
      folder: 'archive/team/contracts',
      holderOnly: false,
      mayAllowUploads: true,
      setAt: null,
    });
  });

  // A person who saw uploads fail must be able to stop them: the switch to read, and its abort, go through.
  it('reads the mode of a connection in error, and switches it to read-write and back to read, ending its uploads', async () => {
    const w = world({ conn: connection({ status: 'error' }) });
    expect(await readSourceBindingMode(w.host, actor, target, w.options)).toMatchObject({ mode: 'read' });
    await setSourceBindingMode(w.host, actor, { ...target, mode: 'read-write', changedBy: 'HOLDER' }, w.options);
    w.order.length = 0;
    await setSourceBindingMode(w.host, actor, { ...target, mode: 'read', changedBy: 'HOLDER' }, w.options);
    expect(w.order).toEqual(['write', 'abort']);
    expect(await readSourceBindingMode(w.host, actor, target, w.options)).toMatchObject({ mode: 'read' });
  });

  it('sets read-write for this very binding, audited with the mode and the person, intent then outcome', async () => {
    const w = world();
    const set = await setSourceBindingMode(w.host, actor, { ...target, mode: 'read-write', changedBy: 'P1' }, w.options);
    expect(set).toMatchObject({ mode: 'read-write', changed: true, setAt: '2026-12-25T12:00:00.000Z' });
    expect(w.state.get(sourceBindingModeKey(SCOPE))).toEqual({ mode: 'read-write', boundAt: BOUND_AT, setAt: '2026-12-25T12:00:00.000Z' });
    expect(w.audit.map((a) => a.phase)).toEqual(['intent', 'applied']);
    expect(w.audit[1]).toMatchObject({ mode: 'read-write', requestedBy: 'P1', operation: 'files/land', permission: 'files:land', connectionId: 'conn-1', scopeId: SCOPE });
    expect(w.order).toEqual(['write']);
    expect(await readSourceBindingMode(w.host, actor, target, w.options)).toMatchObject({ mode: 'read-write', setAt: '2026-12-25T12:00:00.000Z' });
  });

  it('writes read first and ends the open uploads after, on a switch back to read', async () => {
    const w = world();
    await setSourceBindingMode(w.host, actor, { ...target, mode: 'read-write', changedBy: 'P1' }, w.options);
    w.order.length = 0;
    await setSourceBindingMode(w.host, actor, { ...target, mode: 'read', changedBy: 'P1' }, w.options);
    expect(w.order).toEqual(['write', 'abort']);
    expect(w.audit.at(-1)).toMatchObject({ phase: 'applied', mode: 'read' });
  });

  // D-99, and §20 for the landing: a team connection, on the share list or bound by an every-install landing.
  it.each([
    ['shared with the scope', { shared: true }],
    ['landed in every install, on no share list', { landed: true }],
  ])('lets only the holder of a team connection %s allow uploads, and anyone permitted switch back to read', async (_name, how) => {
    const w = world(how);
    expect(await readSourceBindingMode(w.host, actor, { ...target, askedBy: 'P2' }, w.options)).toMatchObject({ holderOnly: true, mayAllowUploads: false });
    expect(await readSourceBindingMode(w.host, actor, { ...target, askedBy: 'HOLDER' }, w.options)).toMatchObject({ holderOnly: true, mayAllowUploads: true });
    // A colleague holding the scope's key is refused before anything is written or recorded.
    await expect(setSourceBindingMode(w.host, actor, { ...target, mode: 'read-write', changedBy: 'P2' }, w.options)).rejects.toMatchObject({ code: 'forbidden' });
    expect(w.order).toEqual([]);
    expect(w.audit).toEqual([]);
    await setSourceBindingMode(w.host, actor, { ...target, mode: 'read-write', changedBy: 'HOLDER' }, w.options);
    // Narrowing only: the colleague may end it.
    expect(await setSourceBindingMode(w.host, actor, { ...target, mode: 'read', changedBy: 'P2' }, w.options)).toMatchObject({ mode: 'read', changed: true });
    expect(w.order).toEqual(['write', 'write', 'abort']);
  });

  it('still switches to read when the abort throws, leaving what is open to the alarm', async () => {
    const w = world({ abortFails: true });
    await setSourceBindingMode(w.host, actor, { ...target, mode: 'read-write', changedBy: 'P1' }, w.options);
    expect(await setSourceBindingMode(w.host, actor, { ...target, mode: 'read', changedBy: 'P1' }, w.options)).toMatchObject({ mode: 'read', changed: true });
    expect(w.state.get(sourceBindingModeKey(SCOPE))).toMatchObject({ mode: 'read' });
    expect(w.audit.at(-1)).toMatchObject({ phase: 'applied', mode: 'read' });
  });

  it('writes and audits nothing for the mode the folder already has', async () => {
    const w = world();
    expect(await setSourceBindingMode(w.host, actor, { ...target, mode: 'read', changedBy: 'P1' }, w.options)).toMatchObject({ mode: 'read', changed: false });
    expect(w.audit).toEqual([]);
    expect(w.order).toEqual([]);
  });

  it('records a write that failed as failed, and answers its error', async () => {
    const w = world({ writeFails: true });
    await expect(setSourceBindingMode(w.host, actor, { ...target, mode: 'read-write', changedBy: 'P1' }, w.options)).rejects.toThrow('the directory is down');
    expect(w.audit.map((a) => a.phase)).toEqual(['intent', 'failed']);
  });

  it.each([
    ['a connector with no upload or no presign.signing (the uploader answers unsupported)', { prepared: 'unsupported' as const }, 'source_presign_unsupported'],
    ['a provider that is no vertical connector', { conn: connection({ provider: 'fortnox' }) }, 'source_presign_unsupported'],
    ['a binding with no root to build a key under', { noRoot: true }, 'source_presign_unsupported'],
    ['a folder the connection does not bind', { prepared: 'disconnected' as const }, 'source_disconnected'],
    ['a revoked connection', { conn: connection({ status: 'revoked' }) }, 'source_disconnected'],
    ['a connection whose grant lapsed', { conn: connection({ status: 'expired' }) }, 'source_disconnected'],
  ])('refuses %s, on the read and the change alike, writing nothing', async (_name, over, reason) => {
    const w = world(over);
    await expect(readSourceBindingMode(w.host, actor, target, w.options)).rejects.toMatchObject({ extensions: { reason } });
    await expect(setSourceBindingMode(w.host, actor, { ...target, mode: 'read-write', changedBy: 'P1' }, w.options)).rejects.toMatchObject({ extensions: { reason } });
    expect(w.state.size).toBe(0);
    expect(w.audit).toEqual([]);
  });
});

describe('the door over HTTP', () => {
  it("is reached with the tenant's own credential, audited on the host, refused another tenant's, and absent where uploads are off", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'source-binding-mode-'));
    const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    try {
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      const conn = connectionId.parse(ulid());
      await host.admin.createTenant(actor, { id: t, slug: 'acme', name: 'Acme' });
      // A team connection, so the person allowing uploads is the one who connected it.
      await host.admin.createConnection(actor, { id: conn, tenantId: t, vertical: 'files', provider: 'acme.files', label: 'Archive', secret: { token: 'v1' }, createdBy: 'P1' });
      const w = world({ conn: { ...connection(), id: conn, tenantId: t } });
      const options: SourceBindingModeOptions = {
        ...w.options,
        // The real directory, so the stored choice and the audit row are the host's own.
        uploader: async (c, at) => {
          const prepared = await w.options.uploader(c, at);
          if (!prepared.ok) return prepared;
          const stored = (await host.admin.getConnectorState(c.id, sourceBindingModeKey(at), { tenantId: t })) as { mode: 'read' | 'read-write'; boundAt: string } | undefined;
          return { ...prepared, mode: stored?.boundAt === BOUND_AT ? stored.mode : 'read' };
        },
      };
      const auth = { authenticate: async () => null, authenticateTenantService: tenantTokenAuth('tenant-secret', actor), tenantTokenSecret: 'tenant-secret' };
      const on = createControlPlaneApi({ host, ...auth, sourceBindingModes: () => options });
      const off = createControlPlaneApi({ host, ...auth });
      const call = async (plane: typeof on, method: string, of = t, body?: unknown) =>
        plane.request(`/tenants/${t}/connections/${conn}/bindings/${s}/mode`, {
          method,
          headers: { [SERVICE_TOKEN_HEADER]: await mintTenantToken('tenant-secret', { tenantId: of }), 'content-type': 'application/json' },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });

      expect(await (await call(on, 'GET')).json()).toMatchObject({ mode: 'read', conditionalCreate: true, folder: 'archive/team/contracts', setAt: null });
      // No change without a person to name on the audit row.
      expect((await call(on, 'PUT', t, { mode: 'read-write' })).status).toBe(400);
      const set = await call(on, 'PUT', t, { mode: 'read-write', changedBy: 'P1' });
      expect(await set.json()).toMatchObject({ mode: 'read-write', changed: true });
      expect(await (await call(on, 'GET')).json()).toMatchObject({ mode: 'read-write' });
      const rows = (await host.admin.auditLog(actor, { tenantId: t })).filter((e) => e.action === 'bindConnectionScope');
      expect(rows.map((e) => e.after)).toContainEqual(expect.objectContaining({ phase: 'applied', mode: 'read-write', requestedBy: 'P1', connectionId: conn }));

      const other = tenantId.parse(ulid());
      await host.admin.createTenant(actor, { id: other, slug: 'other', name: 'Other' });
      expect((await call(on, 'PUT', other, { mode: 'read', changedBy: 'P1' })).status).toBe(403);
      expect((await call(off, 'GET')).status).toBe(404);
      expect((await call(off, 'PUT', t, { mode: 'read', changedBy: 'P1' })).status).toBe(404);
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
