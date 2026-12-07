import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  errorCodeOf,
  moduleManifest,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type PrincipalId,
} from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';

/**
 * The attachment surface end-to-end on the pure adapter (#473) — `attachmentTargets`
 * consumed at last. The pure adapter runs the WHOLE kernel path in-process (permission
 * gate, metadata fact, spine event, bytes to the per-tenant directory store), so this is
 * where the design is proven; the Cloudflare adapter mirrors it against faked R2.
 */
describe('attachment surface (pure adapter)', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  const DOC_READ = permissionKey.parse('doc:read');
  const DOC_WRITE = permissionKey.parse('doc:write');

  // A module declaring an attachment target with distinct read/write gates.
  const docMod = {
    manifest: moduleManifest.parse({
      id: '@test/doc',
      version: '1.0.0',
      kernelContract: '^0.0.1',
      permissions: [
        { key: 'doc:read', description: 'read a doc and its attachments' },
        { key: 'doc:write', description: 'attach to / detach from a doc' },
      ],
      events: {
        emits: [
          { type: 'attachment.added', schemaVersion: 1 },
          { type: 'attachment.removed', schemaVersion: 1 },
        ],
        consumes: [],
      },
      migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
      attachmentTargets: [
        { entityType: 'doc', readPermission: 'doc:read', writePermission: 'doc:write' },
        // Declared at and one past the entity-type bound (#2519), so the bound is what refuses.
        { entityType: 'e'.repeat(128), readPermission: 'doc:read', writePermission: 'doc:write' },
        { entityType: 'e'.repeat(129), readPermission: 'doc:read', writePermission: 'doc:write' },
      ],
      entitlementKey: 'doc',
    }),
  };

  const world = async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-attach-'));
    const host = new SqliteScopeHost({
      dir,
      secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(5)),
    });
    host.registerModule(docMod);
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const editor: PrincipalId = principalId.parse(ulid()); // holds doc:read + doc:write
    const reader: PrincipalId = principalId.parse(ulid()); // holds doc:read only
    const stranger: PrincipalId = principalId.parse(ulid()); // holds nothing

    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'doc');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'docs' });
    await host.admin.activateScope(staff, t, s);
    await host.admin.defineRole(staff, t, { key: 'editor', permissions: [DOC_READ, DOC_WRITE], source: 'vertical' });
    await host.admin.defineRole(staff, t, { key: 'viewer', permissions: [DOC_READ], source: 'vertical' });
    await host.admin.assignRole(staff, { principalId: editor, roleKey: 'editor', node: { tenantId: t, scopeId: s } });
    await host.admin.assignRole(staff, { principalId: reader, roleKey: 'viewer', node: { tenantId: t, scopeId: s } });
    await host.provisionBlobStore(staff, { tenantId: t, vertical: 'docs', binding: 'ATTACHMENTS' });
    return { host, staff, t, s, editor, reader, stranger };
  };

  const bytes = (s: string) => new TextEncoder().encode(s);

  it('refuses a blob store under an unknown tenant not_found and a non-active one conflict (#113)', async () => {
    const { host, staff, t } = await world();
    const refusal = (tenant: string) =>
      host
        .provisionBlobStore(staff, { tenantId: tenantId.parse(tenant), vertical: 'docs', binding: 'OTHER' })
        .then(() => undefined, (e: unknown) => e);
    const unknown = await refusal(ulid());
    expect(errorCodeOf(unknown)).toBe('not_found');
    expect((unknown as Error).message).toMatch(/blob store under unknown tenant/);
    await host.admin.setTenantStatus(staff, t, 'suspended');
    const inactive = await refusal(t);
    expect(errorCodeOf(inactive)).toBe('conflict');
    expect((inactive as Error).message).toMatch(/blob store under non-active tenant \(status: suspended\)/);
  });

  it('uploads, lists, and opens an attachment with byte fidelity', async () => {
    const { host, t, s, editor } = await world();
    const att = await host.attachments(editor, t, s);
    const rec = await att.upload({
      entity: { entityType: 'doc', entityId: 'd1' },
      filename: 'before.jpg',
      contentType: 'image/jpeg',
      visibility: 'internal',
      body: bytes('the photo bytes'),
    });
    expect(rec.filename).toBe('before.jpg');
    expect(rec.size).toBe(bytes('the photo bytes').byteLength);
    expect(rec.sha256).toMatch(/^[0-9a-f]{64}$/);

    const listed = await att.list({ entityType: 'doc', entityId: 'd1' });
    expect(listed.map((r) => r.id)).toEqual([rec.id]);

    const opened = await att.open(rec.id);
    expect(opened).not.toBeNull();
    expect(new TextDecoder().decode(opened!.body)).toBe('the photo bytes');
    expect(opened!.contentType).toBe('image/jpeg');
  });

  // #2519: the connector read returns the record AND the type, and the client trusts the record's.
  // That holds only while the stored object carries the type the row does, even for a type no
  // header could carry.
  it('opens an attachment with the content type its record holds, whatever the type', async () => {
    const { host, t, s, editor } = await world();
    const att = await host.attachments(editor, t, s);
    for (const contentType of ['image/jpeg', 'text/plain; name="\u2013"', ' application/pdf ']) {
      const rec = await att.upload({
        entity: { entityType: 'doc', entityId: 'd1' },
        filename: 'x.bin',
        contentType,
        visibility: 'internal',
        body: bytes('b'),
      });
      const opened = await att.open(rec.id);
      expect(rec.contentType).toBe(contentType);
      expect(opened!.contentType).toBe(rec.contentType);
      expect(opened!.record.contentType).toBe(rec.contentType);
    }
  });

  // #2519: every door that stores an attachment is judged by one schema, so a record the read-back
  // header could not carry is refused before a byte is written, and the twin at the bound lands.
  it.each([
    ['filename', { filename: 'f'.repeat(513) }, /filename/],
    ['content type', { contentType: 'c'.repeat(256) }, /contentType/],
    ['entity type', { entity: { entityType: 'e'.repeat(129), entityId: 'd1' } }, /entityType/],
    ['entity id', { entity: { entityType: 'doc', entityId: 'd'.repeat(256) } }, /entityId/],
  ])('refuses an upload whose %s is over its bound, and stores nothing', async (_name, over, field) => {
    const { host, t, s, editor } = await world();
    const att = await host.attachments(editor, t, s);
    const fields = {
      entity: { entityType: 'doc', entityId: 'd1' },
      filename: 'ok.jpg',
      contentType: 'image/jpeg',
      visibility: 'internal' as const,
      body: bytes('b'),
    };
    // The bound's own refusal: it names the field, so it is not any other failure.
    await expect(att.upload({ ...fields, ...over })).rejects.toThrow(field);
    expect(await att.list({ entityType: 'doc', entityId: 'd1' })).toEqual([]);
    // The twin at the bound lands, for the same declared targets.
    const atBound = await att.upload({
      ...fields,
      entity: { entityType: 'e'.repeat(128), entityId: 'd'.repeat(255) },
      filename: 'f'.repeat(512),
      contentType: 'c'.repeat(255),
    });
    expect(atBound.filename).toHaveLength(512);
    expect(atBound.entity.entityType).toHaveLength(128);
  });

  // The creator is the acting principal, so its bound is reached through a principal id that is
  // over it (a cast, since the brand is a ULID in practice): the same judge, the same refusal.
  it('refuses an upload by a creator over its bound, and stores nothing', async () => {
    const { host, staff, t, s } = await world();
    const fields = {
      entity: { entityType: 'doc', entityId: 'd1' },
      filename: 'ok.jpg',
      contentType: 'image/jpeg',
      visibility: 'internal' as const,
      body: bytes('b'),
    };
    const as = async (length: number) => {
      const who = 'p'.repeat(length) as PrincipalId;
      await host.admin.assignRole(staff, { principalId: who, roleKey: 'editor', node: { tenantId: t, scopeId: s } });
      return host.attachments(who, t, s);
    };
    // Named by its field. Without the bound the upload still fails, later and for another reason
    // (an event actor must be a ULID), so only the bound's own refusal matches. No twin lands here:
    // a creator through this door is always a 26-character id; the contracts test holds the bound.
    await expect((await as(129)).upload(fields)).rejects.toThrow(/createdBy/);
  });

  // #1575: a host refuses, when it is built, an extractor declaration it could not honour.
  it('refuses at construction an extractor whose input bound is not a positive integer', () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-att-bad-'));
    try {
      expect(
        () =>
          new SqliteScopeHost({
            dir,
            attachmentExtractors: [
              { name: 'x', maxInputBytes: Number.NaN, accepts: () => true, extract: async () => ({ text: '' }) },
            ],
          }),
      ).toThrow(/positive integer/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // #1575, K-43: this harness passes no extractors, which is a valid host — every upload says so.
  it('records every upload unsupported, with the reason, on a host given no extractors', async () => {
    const { host, staff, t, s, editor } = await world();
    const rec = await (await host.attachments(editor, t, s)).upload({
      entity: { entityType: 'doc', entityId: 'd1' },
      filename: 'note.txt',
      contentType: 'text/plain',
      visibility: 'internal',
      body: bytes('the quokka memo'),
    });
    while ((await host.runDueJobs(t, s, { limit: 100 })).attempted > 0);
    const row = await host.admin.queryScope(staff, t, s, {
      sql: `SELECT status, detail, body FROM _substrat_search__attachment_text WHERE attachment_id = '${rec.id}'`,
    });
    expect(row.rows).toEqual([['unsupported', "no extractor for content type 'text/plain'", null]]);
    expect(await (await host.attachments(editor, t, s)).search('quokka')).toEqual([]);
  });

  it('opens bytes for a registered system module only after its read grant', async () => {
    const { host, staff, t, s, editor } = await world();
    const rec = await (await host.attachments(editor, t, s)).upload({
      entity: { entityType: 'doc', entityId: 'd1' },
      filename: 'note.txt',
      contentType: 'text/plain',
      visibility: 'internal',
      body: bytes('system reads this'),
    });
    const moduleId = docMod.manifest.id;
    const system = await host.getSystemAttachments(moduleId, t, s);
    await expect(system.open(rec.id)).rejects.toThrow();
    await host.admin.grantToSystem(staff, {
      moduleId,
      permission: DOC_READ,
      node: { tenantId: t, scopeId: s },
      grantedBy: staff,
    });
    expect(new TextDecoder().decode((await system.open(rec.id))!.body)).toBe('system reads this');
  });

  it('gates reads and writes by the declared target permission', async () => {
    const { host, t, s, editor, reader, stranger } = await world();
    const rec = await (await host.attachments(editor, t, s)).upload({
      entity: { entityType: 'doc', entityId: 'd1' },
      filename: 'note.txt',
      contentType: 'text/plain',
      visibility: 'internal',
      body: bytes('hello'),
    });

    // A viewer (doc:read only) may list and open, but not upload or remove.
    const viewer = await host.attachments(reader, t, s);
    await expect(viewer.list({ entityType: 'doc', entityId: 'd1' })).resolves.toHaveLength(1);
    await expect(viewer.open(rec.id)).resolves.not.toBeNull();
    await expect(
      viewer.upload({
        entity: { entityType: 'doc', entityId: 'd1' },
        filename: 'x',
        contentType: 'text/plain',
        visibility: 'internal',
        body: bytes('x'),
      }),
    ).rejects.toThrow();
    await expect(viewer.remove(rec.id)).rejects.toThrow();

    // A stranger (no grant) may not even read.
    const outsider = await host.attachments(stranger, t, s);
    await expect(outsider.list({ entityType: 'doc', entityId: 'd1' })).rejects.toThrow();
    await expect(outsider.open(rec.id)).rejects.toThrow();
  });

  it('rolls the upload back on a refused write — no orphaned object survives', async () => {
    const { host, staff, t, s, reader } = await world();
    const att = await host.attachments(reader, t, s); // doc:read only, so upload is refused
    await expect(
      att.upload({
        entity: { entityType: 'doc', entityId: 'd1' },
        filename: 'x.txt',
        contentType: 'text/plain',
        visibility: 'internal',
        body: bytes('x'),
      }),
    ).rejects.toThrow();
    // The compensating delete ran: the store's backing directory holds no object files for
    // this scope (an empty leftover directory is fine — bytes are what must be gone).
    const [store] = await host.admin.listBlobStores(staff, { vertical: 'docs' });
    const objectsRoot = join(dir!, store!.ref, 'scope', s);
    const files: string[] = [];
    const walk = (d: string) => {
      if (!existsSync(d)) return;
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name));
        else files.push(e.name);
      }
    };
    walk(objectsRoot);
    expect(files).toEqual([]);
  });

  it('keeps a committed row and its bytes when the drain after the commit fails (#2311)', async () => {
    const { host, t, s, editor } = await world();
    const att = await host.attachments(editor, t, s);
    // The post-commit tail throws: the refusal-compensation must not reach the bytes of a
    // row that is already committed. Its twin above: a refused write still deletes them.
    (host as unknown as { dispatch: () => Promise<void> }).dispatch = async () => {
      throw new Error('drain failed after commit');
    };
    const rec = await att.upload({
      entity: { entityType: 'doc', entityId: 'd1' },
      filename: 'kept.txt',
      contentType: 'text/plain',
      visibility: 'internal',
      body: bytes('kept bytes'),
    });
    expect((await att.list({ entityType: 'doc', entityId: 'd1' })).map((r) => r.id)).toEqual([rec.id]);
    expect(new TextDecoder().decode((await att.open(rec.id))!.body)).toBe('kept bytes');
  });

  it('removes an attachment: row gone, bytes gone, list empty', async () => {
    const { host, t, s, editor } = await world();
    const att = await host.attachments(editor, t, s);
    const rec = await att.upload({
      entity: { entityType: 'doc', entityId: 'd1' },
      filename: 'gone.txt',
      contentType: 'text/plain',
      visibility: 'customer',
      body: bytes('remove me'),
    });
    const removed = await att.remove(rec.id);
    expect(removed?.id).toBe(rec.id);
    await expect(att.list({ entityType: 'doc', entityId: 'd1' })).resolves.toEqual([]);
    await expect(att.open(rec.id)).resolves.toBeNull();
  });

  it('refuses an undeclared entity type', async () => {
    const { host, t, s, editor } = await world();
    const att = await host.attachments(editor, t, s);
    await expect(
      att.upload({
        entity: { entityType: 'widget', entityId: 'w1' },
        filename: 'x',
        contentType: 'text/plain',
        visibility: 'internal',
        body: bytes('x'),
      }),
    ).rejects.toThrow(/attachmentTargets/);
  });

  it('carries attachment metadata rows in a scope export (pull/restore/PITR follow)', async () => {
    const { host, staff, t, s, editor } = await world();
    await (await host.attachments(editor, t, s)).upload({
      entity: { entityType: 'doc', entityId: 'd1' },
      filename: 'evidence.jpg',
      contentType: 'image/jpeg',
      visibility: 'internal',
      body: bytes('bytes'),
    });
    const dump = await host.admin.exportScope(staff, t, s);
    const table = dump.tables.find((tbl) => tbl.name === '_substrat_attachments');
    expect(table).toBeDefined();
    expect(table!.rows).toHaveLength(1);
  });

  // -- a connection as the uploader (#476): getConnectorAttachments -----------
  //
  // A signing connector fetches the sealed PDF and must land it into the scope, but
  // it is a connection, not a person. This is the mirror of getConnectorScope for
  // bytes: the same surface, gated on the connection's own grants.

  const withConnection = async (opts: { grantWrite: boolean }) => {
    const world0 = await world();
    const connId = ulid();
    await world0.host.admin.createConnection(world0.staff, {
      id: connId as never,
      tenantId: world0.t,
      vertical: 'docs',
      provider: 'signer',
      label: 'signer',
      secret: { token: 'x' },
    });
    if (opts.grantWrite) {
      // The write key ONLY — mirrors granting a Scrive connection `protocol:attach`
      // and nothing else, so it can land bytes but not browse the scope's attachments.
      await world0.host.admin.grantToConnection(world0.staff, {
        connectionId: connId,
        permission: DOC_WRITE,
        node: { tenantId: world0.t, scopeId: world0.s },
        grantedBy: world0.staff,
      });
    }
    return { ...world0, connId };
  };

  it('lets a granted connection upload as itself, attributed to the connection', async () => {
    const { host, t, s, editor, connId } = await withConnection({ grantWrite: true });
    const att = await host.getConnectorAttachments(connId as never, s);
    const rec = await att.upload({
      entity: { entityType: 'doc', entityId: 'd1' },
      filename: 'sealed.pdf',
      contentType: 'application/pdf',
      visibility: 'customer',
      body: bytes('the sealed bytes'),
    });
    // createdBy is the connection id, not a laundered principal.
    expect(rec.createdBy).toBe(connId);

    // The bytes and row really landed: a principal with read sees them.
    const opened = await (await host.attachments(editor, t, s)).open(rec.id);
    expect(opened).not.toBeNull();
    expect(new TextDecoder().decode(opened!.body)).toBe('the sealed bytes');
  });

  it('refuses a connection that was never granted the write key (fail closed)', async () => {
    const { host, s, connId } = await withConnection({ grantWrite: false });
    const att = await host.getConnectorAttachments(connId as never, s);
    await expect(
      att.upload({
        entity: { entityType: 'doc', entityId: 'd1' },
        filename: 'x.pdf',
        contentType: 'application/pdf',
        visibility: 'internal',
        body: bytes('x'),
      }),
    ).rejects.toThrow();
  });

  it('refuses a scope the connection is not for', async () => {
    const { host, staff, t, connId } = await withConnection({ grantWrite: true });
    const otherScope = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: otherScope, vertical: 'other' });
    await host.admin.activateScope(staff, t, otherScope);
    await expect(host.getConnectorAttachments(connId as never, otherScope)).rejects.toThrow(
      /is for app|unknown scope/,
    );
  });

  it('fails closed when no blob store is provisioned for the vertical', async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-attach-'));
    const host = new SqliteScopeHost({
      dir,
      secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(5)),
    });
    host.registerModule(docMod);
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const editor = principalId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'doc');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'docs' });
    await host.admin.activateScope(staff, t, s);
    // No provisionBlobStore call.
    await expect(host.attachments(editor, t, s)).rejects.toThrow(/no blob store provisioned/);
  });
});
