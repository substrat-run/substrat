import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import {
  SOURCE_BINDING_FOLDERS_MAX,
  SOURCE_CREDENTIAL_GENERATION_KEY,
  connectionId,
  platformActorId,
  scopeId,
  sourceBindingModeKey,
  tenantId,
  verticalConnectorBindingKey,
  type ConnectionId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { SERVICE_TOKEN_HEADER, createControlPlaneApi, mintTenantToken, raiseCredentialGeneration, tenantTokenAuth, type SourceBindingModeOptions } from '../src/index.js';

/**
 * #4315 (rfc §25): the list of a connection's bound folders, for the team's Integrations page. It answers each
 * scope, when its folder was bound and its mode as it applies now, from the connection's stored state alone, and
 * never the folder's name or a binding option, which come from what the app supplied.
 */
const actor = platformActorId.parse(ulid());
const FOLDER = 'clients/Lindqvist Bygg AB';
const BOUND_AT = '2026-12-01T00:00:00.000Z';
const SET_AT = '2026-12-02T00:00:00.000Z';

describe("a connection's bound folders, over HTTP (rfc §25)", () => {
  let dir: string;
  let host: SqliteScopeHost;
  let t: TenantId;
  let conn: ConnectionId;
  const scopes: ScopeId[] = [];
  const auth = { authenticate: async () => null, authenticateTenantService: tenantTokenAuth('tenant-secret', actor), tenantTokenSecret: 'tenant-secret' };
  // The list reads none of the door's seams; a plane is given them only so the route is served, as where uploads are on.
  const modes = { uploader: async () => ({ ok: false, why: 'unsupported' }), now: () => Date.now() } as unknown as SourceBindingModeOptions;

  const bind = async (s: ScopeId, mode?: 'read' | 'read-write', generation?: number, c: ConnectionId = conn) => {
    const of = { tenantId: t };
    const root = { fileSourceRoot: { bucket: 'archive', prefix: FOLDER } };
    await host.admin.putConnectorState(c, verticalConnectorBindingKey(s), { scopeId: s, operation: 'files/land', permission: 'files:land', options: root, declared: root, boundAt: BOUND_AT }, of);
    if (mode) await host.admin.putConnectorState(c, sourceBindingModeKey(s), { mode, boundAt: BOUND_AT, setAt: SET_AT, ...(generation ? { generation } : {}) }, of);
  };
  const list = async (plane = createControlPlaneApi({ host, ...auth, sourceBindingModes: () => modes }), of = t, c: ConnectionId = conn) =>
    plane.request(`/tenants/${t}/connections/${c}/folders`, { headers: { [SERVICE_TOKEN_HEADER]: await mintTenantToken('tenant-secret', { tenantId: of }) } });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'source-binding-folders-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    t = tenantId.parse(ulid());
    conn = connectionId.parse(ulid());
    await host.admin.createTenant(actor, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.createConnection(actor, { id: conn, tenantId: t, vertical: 'files', provider: 'acme.files', label: 'Archive', secret: { token: 'v1' }, createdBy: 'P1' });
    // The connection's first key, then two folders opened for uploads under it and one left at read.
    const first = await raiseCredentialGeneration(host, conn, { tenantId: t });
    for (let i = 0; i < 3; i++) scopes.push(scopeId.parse(ulid()));
    scopes.sort();
    await bind(scopes[0]!, 'read-write', first.generation);
    await bind(scopes[1]!, 'read-write', first.generation);
    await bind(scopes[2]!);
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers each folder with its mode and nothing the app supplied, and after a new key every folder reads read', async () => {
    const before = await list();
    expect(before.status, await before.clone().text()).toBe(200);
    // The whole body, so no field can carry the folder's name or an option beside the ones asserted.
    expect(await before.json()).toEqual({
      connectionId: conn,
      folders: [
        { scopeId: scopes[0], boundAt: BOUND_AT, mode: 'read-write', setAt: SET_AT },
        { scopeId: scopes[1], boundAt: BOUND_AT, mode: 'read-write', setAt: SET_AT },
        { scopeId: scopes[2], boundAt: BOUND_AT, mode: 'read', setAt: null },
      ],
      total: 3,
    });

    await raiseCredentialGeneration(host, conn, { tenantId: t });
    const after = (await (await list()).json()) as { folders: { mode: string; setAt: string | null }[] };
    expect(after.folders.map((f) => [f.mode, f.setAt])).toEqual([['read', null], ['read', null], ['read', null]]);
    expect(await host.admin.getConnectorState(conn, SOURCE_CREDENTIAL_GENERATION_KEY, { tenantId: t })).toMatchObject({ generation: 2 });
  });

  it("refuses another tenant's credential, and is not served where uploads are off", async () => {
    const other = tenantId.parse(ulid());
    await host.admin.createTenant(actor, { id: other, slug: 'other', name: 'Other' });
    expect((await list(undefined, other)).status).toBe(403);
    expect((await list(createControlPlaneApi({ host, ...auth }))).status).toBe(404);
  });

  it(`answers at most ${SOURCE_BINDING_FOLDERS_MAX} folders and how many there are in all`, async () => {
    // A connection of its own, so the folders planted here are read by no other test.
    const many = connectionId.parse(ulid());
    await host.admin.createConnection(actor, { id: many, tenantId: t, vertical: 'files-many', provider: 'acme.files', label: 'Many', secret: { token: 'v1' }, createdBy: 'P1' });
    for (let i = 0; i < SOURCE_BINDING_FOLDERS_MAX + 2; i++) await bind(scopeId.parse(ulid()), undefined, undefined, many);
    const body = (await (await list(undefined, t, many)).json()) as { folders: unknown[]; total: number };
    expect([body.folders.length, body.total]).toEqual([SOURCE_BINDING_FOLDERS_MAX, SOURCE_BINDING_FOLDERS_MAX + 2]);
  });
});
