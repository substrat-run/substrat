import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import {
  SOURCE_CREDENTIAL_GENERATION_KEY,
  connectionId,
  platformActorId,
  scopeId,
  sourceBindingModeKey,
  tenantId,
  verticalConnectorBindingKey,
  verticalConnectorDeclaration,
  type ConnectionId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import {
  SERVICE_TOKEN_HEADER,
  connectionTakesUploads,
  createControlPlaneApi,
  listSourceBindingFolders,
  mintTenantToken,
  raiseCredentialGeneration,
  tenantTokenAuth,
  verticalConnectorReadsOf,
  type SourceBindingModeOptions,
} from '../src/index.js';

/**
 * #4315 (rfc §25): the list of a connection's bound folders, for the team's Integrations page. It answers each
 * scope, when its folder was bound and its mode as it applies now, from the connection's stored state alone, and
 * never the folder's name or a binding option, which come from what the app supplied.
 */
const actor = platformActorId.parse(ulid());
const FOLDER = 'clients/Acme Placeholder Client';
const BOUND_AT = '2026-12-01T00:00:00.000Z';
const SET_AT = '2026-12-02T00:00:00.000Z';

describe("a connection's bound folders, over HTTP (rfc §25)", () => {
  let dir: string;
  let host: SqliteScopeHost;
  let t: TenantId;
  let conn: ConnectionId;
  const scopes: ScopeId[] = [];
  const auth = { authenticate: async () => null, authenticateTenantService: tenantTokenAuth('tenant-secret', actor), tenantTokenSecret: 'tenant-secret' };
  // The list reads one of the door's seams, whether the connector takes uploads; the others are given only so the
  // route is served, as where uploads are on.
  const modesTaking = (takes: boolean) =>
    ({ uploader: async () => ({ ok: false, why: 'unsupported' }), now: () => Date.now(), takesUploads: async () => takes }) as unknown as SourceBindingModeOptions;
  const modes = modesTaking(true);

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
      takesUploads: true,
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

  it('lists no folder for a connector that takes no uploads, whatever was stored for its folders', async () => {
    const plane = createControlPlaneApi({ host, ...auth, sourceBindingModes: () => modesTaking(false) });
    expect(await (await list(plane)).json()).toEqual({ connectionId: conn, takesUploads: false, folders: [], total: 0 });
  });

  it('answers at most the cap, sorted by scope, and how many folders there are in all', async () => {
    // The cap is an option so the boundary is shown on the three folders already bound, not on 201 planted ones.
    const body = await listSourceBindingFolders(host, actor, { tenantId: t, connectionId: conn }, { takesUploads: async () => true, max: 2 });
    expect([body.folders.map((f) => f.scopeId), body.total]).toEqual([[scopes[0], scopes[1]], 3]);
  });
  it("takes a connector's uploads only where its serving version declares an upload and a signing presign", async () => {
    const nowhere = { hosts: [] };
    const signed = { as: 'sigv4' } as const;
    const base = {
      provider: 'acme.files', label: 'Files', description: '', grants: [], events: [], sweeps: false, binds: true, dispatches: false,
      fields: [
        { key: 'read', label: 'Read key', secret: true, sentTo: nowhere },
        { key: 'id', label: 'Key id', secret: true, sentTo: nowhere, injectAs: signed },
        { key: 'key', label: 'Key', secret: true, sentTo: nowhere, injectAs: signed },
        { key: 'zone', label: 'Zone', secret: false },
      ],
    };
    const presign = { scheme: 's3-sigv4', urlStyle: 'path', signing: { accessKeyId: 'id', secretAccessKey: 'key', region: 'zone' } };
    const limits = { singlePutMaxBytes: 1 << 30, partMinBytes: 5 << 20, partMaxBytes: 1 << 30, maxParts: 100, maxObjectBytes: 1 << 30, uniformParts: false };
    // A connector that binds folders and syncs them, with no upload, beside one that takes uploads.
    const takes = async (slug: string, declaration: object) => {
      const v = ulid();
      await host.admin.registerVertical(actor, { slug, name: slug, source: 'cli' });
      await host.admin.publishVersion(actor, {
        id: v, verticalSlug: slug, version: `1.0.${v.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
        deploymentRef: `${slug}-v`, manifestJson: JSON.stringify({ connectors: [verticalConnectorDeclaration.parse(declaration)] }),
      });
      await host.admin.setVerticalServing(actor, slug, { versionId: v, ref: `${slug}-serving`, doClasses: [], migrationTag: 'v1' });
      const c = connectionId.parse(ulid());
      await host.admin.createConnection(actor, { id: c, tenantId: t, vertical: slug, provider: 'acme.files', label: slug, secret: { token: 'v1' }, createdBy: 'P1' });
      const connection = (await host.admin.listConnections(actor, { tenantId: t })).find((x) => x.id === c)!;
      return connectionTakesUploads(verticalConnectorReadsOf(host, actor), connection);
    };
    expect([
      await takes('files-sync', { ...base, presign }),
      await takes('files-upload', { ...base, presign, upload: { limits, conditionalCreate: true } }),
    ]).toEqual([false, true]);
  });
});
