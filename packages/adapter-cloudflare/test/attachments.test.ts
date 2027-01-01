import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { errorCodeOf, permissionKey, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import {
  ATTACHMENT_SEARCH_OWNERS_SQL,
  ATTACHMENT_SEARCH_SQL,
  dumpMetaValue,
  LOAD_STAMP_KEY,
  ulid,
  webCryptoSecretBox,
  type AttachmentExtractor,
  type AttachmentTextState,
} from '@substrat-run/kernel';
import { defaultAttachmentExtractors } from '@substrat-run/attachment-extractors';
import { permMod } from '@substrat-run/contract-tests';
import { CloudflareScopeHost } from './test-host.js';
import type { R2BlobStores } from '../src/r2.js';
import { warmControlPlane } from './do-warmup.js';
import { WIPED_READ, WIPED_WRITE, wipedCopyMod } from './wiped-copy-module.js';

/**
 * The attachment surface on the Cloudflare host (#473): the ledger + permission gate live
 * in the real ControlPlaneDO / ScopeDO (this suite runs in workerd against them), the R2
 * bucket-management client is faked at its interface (the REST client is d1/r2 unit-level),
 * and the per-tenant bucket is an in-memory Map behind the same `R2Bucket` slice the worker
 * uses. What this proves is the coordinator lifecycle: mint-once, the permission-gated
 * upload/list/open/remove through the DO, byte fidelity, and fail-closed configuration.
 *
 * Rides the baked-in `permMod` (contract-tests) attachmentTarget on `item`
 * (read=perm:read, write=perm:use) — a DO closes over a code-time module set, so the
 * target must be one the ScopeDO already carries.
 */
describe('attachment surface (cloudflare host)', () => {
  beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

  const staff = platformActorId.parse(ulid());
  const PERM_READ = permissionKey.parse('perm:read');
  const PERM_USE = permissionKey.parse('perm:use');

  /** An in-memory `R2Bucket` — the minimal slice `r2TenantBlobStore` reaches through. */
  const fakeBucket = () => {
    const objs = new Map<string, { body: Uint8Array; contentType?: string }>();
    return {
      objs,
      bucket: {
        put: async (key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string } }) => {
          objs.set(key, { body: new Uint8Array(value), contentType: options?.httpMetadata?.contentType });
        },
        get: async (key: string) => {
          const o = objs.get(key);
          if (!o) return null;
          return {
            arrayBuffer: async () => o.body.buffer.slice(o.body.byteOffset, o.body.byteOffset + o.body.byteLength),
            httpMetadata: o.contentType ? { contentType: o.contentType } : undefined,
          };
        },
        delete: async (key: string) => {
          objs.delete(key);
        },
        list: async (options?: { prefix?: string }) => ({
          objects: [...objs.keys()].filter((k) => !options?.prefix || k.startsWith(options.prefix)).map((key) => ({ key })),
          truncated: false as const,
        }),
      },
    };
  };

  const fakeR2 = () => {
    const created: string[] = [];
    let n = 0;
    const r2: R2BlobStores = {
      create: async (name) => {
        created.push(name);
        n += 1;
        return name;
      },
      remove: async () => {},
    };
    return { r2, created, get n() { return n; } };
  };

  // K-43: the host's parsers, passed in at the composition root — `[]` is a host wired with none.
  const world = async (attachmentExtractors: readonly AttachmentExtractor[] = defaultAttachmentExtractors()) => {
    const fake = fakeR2();
    const bucket = fakeBucket();
    const host = new CloudflareScopeHost({
      scope: env.SCOPE,
      controlPlane: env.CONTROL_PLANE,
      blobStores: fake.r2,
      attachmentBuckets: () => bucket.bucket,
      attachmentExtractors,
      secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    });
    host.registerModule(permMod);
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const editor = principalId.parse(ulid()); // perm:use + perm:read
    const reader = principalId.parse(ulid()); // perm:read only
    await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
    await host.admin.grantEntitlement(staff, t, 'perm');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'docs' });
    await host.admin.activateScope(staff, t, s);
    await host.admin.defineRole(staff, t, { key: 'editor', permissions: [PERM_READ, PERM_USE], source: 'vertical' });
    await host.admin.defineRole(staff, t, { key: 'viewer', permissions: [PERM_READ], source: 'vertical' });
    await host.admin.assignRole(staff, { principalId: editor, roleKey: 'editor', node: { tenantId: t, scopeId: s } });
    await host.admin.assignRole(staff, { principalId: reader, roleKey: 'viewer', node: { tenantId: t, scopeId: s } });
    await host.provisionBlobStore(staff, { tenantId: t, vertical: 'docs', binding: 'ATTACHMENTS' });
    return { host, t, s, editor, reader, ...fake, bucket };
  };

  const bytes = (v: string) => new TextEncoder().encode(v);

  it('mints one bucket per (tenant, vertical, binding), idempotently, through the ledger', async () => {
    const { host, t, created } = await world();
    expect(created).toHaveLength(1); // provisioned once in world()
    const again = await host.provisionBlobStore(staff, { tenantId: t, vertical: 'docs', binding: 'ATTACHMENTS' });
    expect(again.kind).toBe('blob');
    expect(created).toHaveLength(1); // ledger short-circuits — no second bucket
    const ledger = await host.admin.listBlobStores(staff, { tenantId: t });
    expect(ledger).toHaveLength(1);
    expect(ledger[0]!.binding).toBe('ATTACHMENTS');
  });

  it('refuses an unknown tenant not_found and a non-active one conflict, minting nothing (#113)', async () => {
    const { host, t, created } = await world();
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
    expect(created).toHaveLength(1); // only world()'s own bucket
  });

  it('uploads → lists → opens with byte fidelity, bytes landing in R2 not the DO', async () => {
    const { host, t, s, editor, bucket } = await world();
    const att = await host.attachments(editor, t, s);
    const rec = await att.upload({
      entity: { entityType: 'item', entityId: 'i1' },
      filename: 'before.jpg',
      contentType: 'image/jpeg',
      visibility: 'internal',
      body: bytes('the photo bytes'),
    });
    // The object is in the per-tenant bucket under the scope-prefixed key.
    expect([...bucket.objs.keys()]).toEqual([`scope/${s}/att/${rec.id}`]);

    const listed = await att.list({ entityType: 'item', entityId: 'i1' });
    expect(listed.map((r) => r.id)).toEqual([rec.id]);
    const opened = await att.open(rec.id);
    expect(new TextDecoder().decode(opened!.body)).toBe('the photo bytes');
    expect(opened!.contentType).toBe('image/jpeg');
  });

  it('gates by the declared target permission (read=perm:read, write=perm:use)', async () => {
    const { host, t, s, editor, reader } = await world();
    const rec = await (await host.attachments(editor, t, s)).upload({
      entity: { entityType: 'item', entityId: 'i1' },
      filename: 'note.txt',
      contentType: 'text/plain',
      visibility: 'internal',
      body: bytes('hello'),
    });
    const viewer = await host.attachments(reader, t, s);
    await expect(viewer.list({ entityType: 'item', entityId: 'i1' })).resolves.toHaveLength(1);
    await expect(viewer.open(rec.id)).resolves.not.toBeNull();
    await expect(
      viewer.upload({
        entity: { entityType: 'item', entityId: 'i1' },
        filename: 'x',
        contentType: 'text/plain',
        visibility: 'internal',
        body: bytes('x'),
      }),
    ).rejects.toThrow();
    await expect(viewer.remove(rec.id)).rejects.toThrow();
  });

  it('keeps the throwing verbs for a coordinator from before #113: the bare sentence, no code', async () => {
    // A coordinator isolate still running older code calls the plain verbs during a deploy,
    // and reads what they always threw. The `…Reply` door answers the same refusal as data.
    const { host, t, s, editor, reader } = await world();
    const rec = await (await host.attachments(editor, t, s)).upload({
      entity: { entityType: 'item', entityId: 'i1' },
      filename: 'note.txt',
      contentType: 'text/plain',
      visibility: 'internal',
      body: bytes('hello'),
    });
    const stub = env.SCOPE.get(env.SCOPE.idFromName(s)) as unknown as {
      attachmentRemove(id: string, principal: string, tenantId: string, scopeId: string): Promise<unknown>;
      attachmentRemoveReply(
        id: string,
        principal: string,
        tenantId: string,
        scopeId: string,
      ): Promise<{ failure?: { code?: string; message: string; extensions?: Record<string, unknown> } }>;
    };
    const thrown = await stub.attachmentRemove(rec.id, reader, t, s).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe('permission denied: perm:use');
    expect(errorCodeOf(thrown)).toBeUndefined();
    // The twin: the reply door carries the code and the declared permission.
    expect((await stub.attachmentRemoveReply(rec.id, reader, t, s)).failure).toMatchObject({
      code: 'permission_denied',
      message: 'permission denied: perm:use',
      extensions: { permission: 'perm:use' },
    });
  });

  // #113 (#1722): a wiped carried copy takes no writes, and `WriteRevision` refuses one as a
  // `conflict`. The attachment verbs answer that refusal as `invoke` does on the same copy: a 409
  // with the copy's own sentence. Before they replied as data, the refusal crossed the hop with no
  // code and a vertical answered it 400. `list` writes too here: the wiped grants deny the read,
  // and recording that denial is the refused write. A module set with migrations never gets this
  // far — its first call fails closed re-applying them — hence the migration-free class.
  it('a wiped carried copy refuses an attachment write as invoke does: conflict, the moved sentence', async () => {
    const bucket = fakeBucket();
    const host = new CloudflareScopeHost({
      scope: env.WIPED_COPY_SCOPE,
      controlPlane: env.CONTROL_PLANE,
      blobStores: fakeR2().r2,
      attachmentBuckets: () => bucket.bucket,
      secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    });
    host.registerModule(wipedCopyMod);
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const editor = principalId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
    await host.admin.grantEntitlement(staff, t, 'wiped');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'docs' });
    await host.admin.activateScope(staff, t, s);
    await host.admin.defineRole(staff, t, { key: 'editor', permissions: [WIPED_READ, WIPED_WRITE], source: 'vertical' });
    await host.admin.assignRole(staff, { principalId: editor, roleKey: 'editor', node: { tenantId: t, scopeId: s } });
    await host.provisionBlobStore(staff, { tenantId: t, vertical: 'docs', binding: 'ATTACHMENTS' });
    const d1 = { entityType: 'doc', entityId: 'd1' };
    const put = async (name: string) =>
      (await host.attachments(editor, t, s)).upload({ entity: d1, filename: name, contentType: 'text/plain', visibility: 'internal', body: bytes(name) });
    // The twin: before the wipe, the same calls succeed.
    const rec = await put('before');
    await (await host.getScope(editor, t, s)).invoke('wiped/touch', { docId: 'd1' });
    // #2501: the storage gauge's read of what the rows sum to ('before' is six bytes).
    expect(await host.attachmentSizeLocal(s)).toBe(6);

    const stamp = dumpMetaValue(await host.exportScopeLocal(s), LOAD_STAMP_KEY);
    expect(await host.wipeCarriedLocal(s, stamp, { to: 'elsewhere', at: '2026-10-10T00:00:00.000Z' })).toBe(true);
    // A wiped copy is no scope this deployment holds (#2541): refused, not read as 0.
    expect(await host.attachmentSizeLocal(s).then(() => undefined, (e: unknown) => errorCodeOf(e))).toBe('conflict');
    expect(await host.databaseSizeLocal(s).then(() => undefined, (e: unknown) => errorCodeOf(e))).toBe('conflict');

    const refusalOf = (p: Promise<unknown>) =>
      p.then(
        () => undefined,
        (e: unknown) => ({ code: errorCodeOf(e), message: (e as Error).message }),
      );
    const invoked = await refusalOf((async () => (await host.getScope(editor, t, s)).invoke('wiped/touch', { docId: 'd1' }))());
    // Refused when the door opens, before anything of the call ran: the reason the router reads.
    expect(invoked).toEqual({ code: 'conflict', message: expect.stringMatching(/no longer the one served/) });
    expect(await refusalOf(put('after'))).toEqual(invoked);
    expect(await refusalOf((async () => (await host.attachments(editor, t, s)).list(d1))())).toEqual(invoked);
    // A remove is refused the same way, when the door opens: it writes nothing.
    expect(await refusalOf((async () => (await host.attachments(editor, t, s)).remove(rec.id))())).toEqual(invoked);
    // The refused upload stored no bytes; only the pre-wipe object remains.
    expect([...bucket.objs.keys()]).toEqual([`scope/${s}/att/${rec.id}`]);
  });

  it('opens bytes for a registered system module only after its read grant', async () => {
    const { host, t, s, editor } = await world();
    const rec = await (await host.attachments(editor, t, s)).upload({
      entity: { entityType: 'item', entityId: 'i1' },
      filename: 'note.txt',
      contentType: 'text/plain',
      visibility: 'internal',
      body: bytes('system reads this'),
    });
    const moduleId = permMod.manifest.id;
    const system = await host.getSystemAttachments(moduleId, t, s);
    await expect(system.open(rec.id)).rejects.toThrow();
    await host.admin.grantToSystem(staff, {
      moduleId,
      permission: PERM_READ,
      node: { tenantId: t, scopeId: s },
      grantedBy: staff,
    });
    expect(new TextDecoder().decode((await system.open(rec.id))!.body)).toBe('system reads this');
    await expect(host.getSystemAttachments('@unknown/module' as typeof moduleId, t, s)).rejects.toThrow();
  });

  it('rolls the upload back on a refused write — no orphaned object survives', async () => {
    const { host, t, s, reader, bucket } = await world();
    await expect(
      (await host.attachments(reader, t, s)).upload({
        entity: { entityType: 'item', entityId: 'i1' },
        filename: 'x',
        contentType: 'text/plain',
        visibility: 'internal',
        body: bytes('x'),
      }),
    ).rejects.toThrow();
    expect([...bucket.objs.keys()]).toEqual([]); // compensating delete ran
  });

  it('keeps a committed row and its bytes when the drain after the commit fails (#2311)', async () => {
    const { host, t, s, editor, bucket } = await world();
    const att = await host.attachments(editor, t, s);
    // The ScopeDO's post-commit tail throws. Its twin: a refused write still deletes the bytes
    // ('rolls the upload back on a refused write').
    await runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), (instance) => {
      (instance as unknown as { dispatch: () => Promise<void> }).dispatch = async () => {
        throw new Error('drain failed after commit');
      };
    });
    const rec = await att.upload({
      entity: { entityType: 'item', entityId: 'i1' },
      filename: 'kept.txt',
      contentType: 'text/plain',
      visibility: 'internal',
      body: bytes('kept bytes'),
    });
    expect((await att.list({ entityType: 'item', entityId: 'i1' })).map((r) => r.id)).toEqual([rec.id]);
    expect([...bucket.objs.keys()]).toEqual([`scope/${s}/att/${rec.id}`]);
  });

  it('keeps the bytes when the ScopeDO resets after the commit and never answers (#2311)', async () => {
    const { host, t, s, editor, bucket } = await world();
    const att = await host.attachments(editor, t, s);
    // The DO is reset in its post-commit tail: the RPC rejects with no reply, which is all the
    // host sees of a lost answer. The row did commit, so a delete here would strand it.
    await runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), (instance, state) => {
      (instance as unknown as { dispatch: () => Promise<void> }).dispatch = async () => {
        state.abort('reset after commit');
      };
    });
    await expect(
      att.upload({
        entity: { entityType: 'item', entityId: 'i1' },
        filename: 'x.txt',
        contentType: 'text/plain',
        visibility: 'internal',
        body: bytes('x'),
      }),
    ).rejects.toThrow();
    const [row] = await (await host.attachments(editor, t, s)).list({ entityType: 'item', entityId: 'i1' });
    expect(row).toBeDefined(); // committed before the reset
    expect([...bucket.objs.keys()]).toEqual([`scope/${s}/att/${row!.id}`]); // and its bytes are kept
  });

  it('removes: row gone, bytes gone, list empty', async () => {
    const { host, t, s, editor, bucket } = await world();
    const att = await host.attachments(editor, t, s);
    const rec = await att.upload({
      entity: { entityType: 'item', entityId: 'i1' },
      filename: 'gone.txt',
      contentType: 'text/plain',
      visibility: 'customer',
      body: bytes('remove me'),
    });
    await att.remove(rec.id);
    expect([...bucket.objs.keys()]).toEqual([]);
    await expect(att.list({ entityType: 'item', entityId: 'i1' })).resolves.toEqual([]);
    await expect(att.open(rec.id)).resolves.toBeNull();
  });

  // -- a connection as the uploader (#476): getConnectorAttachments -----------

  const withConnection = async (opts: { grantWrite: boolean }) => {
    const w = await world();
    const connId = ulid();
    await w.host.admin.createConnection(staff, {
      id: connId as never,
      tenantId: w.t,
      vertical: 'docs',
      provider: 'signer',
      label: 'signer',
      secret: { accessToken: 'x' },
    });
    if (opts.grantWrite) {
      await w.host.admin.grantToConnection(staff, {
        connectionId: connId,
        permission: PERM_USE, // the target's write key; the connection gets nothing else
        node: { tenantId: w.t, scopeId: w.s },
        grantedBy: staff,
      });
    }
    return { ...w, connId };
  };

  it('lets a granted connection upload as itself, bytes in R2, attributed to the connection', async () => {
    const { host, t, s, editor, bucket, connId } = await withConnection({ grantWrite: true });
    const att = await host.getConnectorAttachments(connId as never, s);
    const rec = await att.upload({
      entity: { entityType: 'item', entityId: 'i1' },
      filename: 'sealed.pdf',
      contentType: 'application/pdf',
      visibility: 'customer',
      body: bytes('the sealed bytes'),
    });
    expect(rec.createdBy).toBe(connId);
    expect([...bucket.objs.keys()]).toEqual([`scope/${s}/att/${rec.id}`]);
    // A principal with read sees the landed row + bytes.
    const opened = await (await host.attachments(editor, t, s)).open(rec.id);
    expect(new TextDecoder().decode(opened!.body)).toBe('the sealed bytes');
  });

  it('refuses a connection that was never granted the write key (fail closed)', async () => {
    const { host, s, bucket, connId } = await withConnection({ grantWrite: false });
    const att = await host.getConnectorAttachments(connId as never, s);
    await expect(
      att.upload({
        entity: { entityType: 'item', entityId: 'i1' },
        filename: 'x.pdf',
        contentType: 'application/pdf',
        visibility: 'internal',
        body: bytes('x'),
      }),
    ).rejects.toThrow();
    expect([...bucket.objs.keys()]).toEqual([]); // compensating delete ran
  });

  // -- a connection READING during a dispatch (#711): the outbound leg ---------

  /**
   * The other direction, and the one that had no coverage on this adapter until it
   * was looked for: a connector, mid-dispatch, opening the document the vertical
   * rendered so it can put those bytes in front of a signatory.
   *
   * Everything about it is different from the write above. It runs inside a
   * dispatch rather than top-level; it is authorized as the connection the handler
   * OPENED (`ctx.connection(provider)`), not one named by a caller; and it goes
   * through the real ScopeDO for the metadata and R2 for the bytes. Reading the
   * code said it worked. That is the standard that shipped two defects in this
   * change already, so here it runs.
   */
  const dispatchReading = async (opts: { grantRead: boolean }) => {
    const w = await world();
    const connId = ulid();
    await w.host.admin.createConnection(staff, {
      id: connId as never,
      tenantId: w.t,
      vertical: 'docs',
      provider: 'signer',
      label: 'signer',
      secret: { accessToken: 'x' },
    });
    if (opts.grantRead) {
      await w.host.admin.grantToConnection(staff, {
        connectionId: connId,
        permission: PERM_READ, // the target's READ key — the #711 grant
        node: { tenantId: w.t, scopeId: w.s },
        grantedBy: staff,
      });
    }
    // The vertical's own rendered document, landed by a person, on the instance.
    const rec = await (await w.host.attachments(w.editor, w.t, w.s)).upload({
      entity: { entityType: 'item', entityId: 'i1' },
      filename: 'avtal.pdf',
      contentType: 'application/pdf',
      visibility: 'customer',
      body: bytes('%PDF-1.4 the avtal'),
    });
    return { ...w, connId, rec };
  };

  /**
   * Since #726 the authority for this read is the DELIVERY, not a standing grant: the
   * event names `item/i1`, the document is on `item/i1`, and the connection holds
   * nothing at all. That is the whole of remedy (B) — see `admitByDelivery`.
   */
  it('opens the vertical’s document from inside a dispatch, as the connection it opened', async () => {
    const { host, t, s, editor, rec } = await dispatchReading({ grantRead: false });

    let seen: { body: Uint8Array; record: { filename: string } } | null = null;
    let failed: string | undefined;
    host.registerConnector(
      'signer',
      'perm.acted',
      async (ctx) => {
        try {
          // The credential the handler asks for BY NAME — and the same object the
          // read hangs off, so the two cannot name different connections.
          const conn = await ctx.connection('signer');
          seen = (await conn.openAttachment(rec.id)) as never;
        } catch (err) {
          failed = err instanceof Error ? err.message : String(err);
        }
      },
      { provider: 'signer' },
    );

    const scope = await host.getScope(editor, t, s);
    // The delivery is ABOUT the entity the document hangs off — which is what makes
    // the read admissible without any grant.
    await scope.invoke('perm/authorized-emit', {
      permission: PERM_USE,
      entity: { entityType: 'item', entityId: 'i1' },
    });
    await host.drainDue(t, s);

    expect(failed).toBeUndefined();
    expect(seen).not.toBeNull();
    expect(new TextDecoder().decode(seen!.body)).toBe('%PDF-1.4 the avtal');
    expect(seen!.record.filename).toBe('avtal.pdf');
  });

  it('refuses the dispatch-time read of an attachment the delivery does not name', async () => {
    // Fail closed, and specifically NOT null — `null` means "this scope does not
    // know that id" and tells a connector to fall back. A refusal must not be
    // mistaken for an absence, or a document the delivery never named would quietly
    // go out as the one it did.
    //
    // The connection holds the read key here, and it changes nothing: inside a
    // dispatch the delivery IS the authority, with no fallback to a standing grant —
    // which is what makes remedy (B) narrower than what it replaced rather than
    // merely different.
    const { host, t, s, editor, rec } = await dispatchReading({ grantRead: true });

    let refused: unknown = 'never ran';
    host.registerConnector(
      'signer',
      'perm.acted',
      async (ctx) => {
        const conn = await ctx.connection('signer');
        refused = await conn.openAttachment(rec.id).catch((e: unknown) => e);
      },
      { provider: 'signer' },
    );

    const scope = await host.getScope(editor, t, s);
    // A delivery about a DIFFERENT entity than the one the document is on.
    await scope.invoke('perm/authorized-emit', {
      permission: PERM_USE,
      entity: { entityType: 'item', entityId: 'i2' },
    });
    await host.drainDue(t, s);

    expect(refused).toBeInstanceOf(Error);
    expect(String(refused)).toMatch(/item\/i1/);
    expect(String(refused)).toMatch(/item\/i2/);
    // #113: a denial by its code. Its sentence names no permission, so a reader guessing from
    // the words could not tell it from any other untyped failure.
    expect(errorCodeOf(refused)).toBe('permission_denied');
  });

  it('refuses loudly when no R2 client / bucket resolver is configured', async () => {
    const bare = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const t = tenantId.parse(ulid());
    await bare.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
    await expect(
      bare.provisionBlobStore(staff, { tenantId: t, vertical: 'docs', binding: 'ATTACHMENTS' }),
    ).rejects.toThrow(/not configured/);
  });

  // #1575: a host refuses, when it is built, an extractor declaration it could not honour.
  it('refuses at construction an extractor whose input bound is not a positive integer', () => {
    expect(
      () =>
        new CloudflareScopeHost({
          scope: env.SCOPE,
          controlPlane: env.CONTROL_PLANE,
          attachmentExtractors: [
            { name: 'x', maxInputBytes: Number.NaN, accepts: () => true, extract: async () => ({ text: '' }) },
          ],
        }),
    ).toThrow(/positive integer/);
  });

  // #1575, K-43: a host wired with no extractors parses nothing — and says so for every upload.
  it('records every upload unsupported, with the reason, on a host given no extractors', async () => {
    const { host, t, s, editor } = await world([]);
    const rec = await (await host.attachments(editor, t, s)).upload({
      entity: { entityType: 'item', entityId: 'i1' },
      filename: 'note.txt',
      contentType: 'text/plain',
      visibility: 'internal',
      body: bytes('the quokka memo'),
    });
    while ((await host.runDueJobs(t, s, { limit: 100 })).attempted > 0);
    const state = await (await host.getScope(editor, t, s)).invoke<AttachmentTextState | null>('perm/attachment-text', {
      id: rec.id,
    });
    expect(state).toMatchObject({ status: 'unsupported', detail: "no extractor for content type 'text/plain'" });
    expect(await (await host.attachments(editor, t, s)).search('quokka')).toEqual([]);
  });

  /**
   * #1575: the search's two statements, planned by DO SQLite itself. The match drives from
   * the FTS index, every join is a key lookup, and the readable-owner `IN`s — a JSON array
   * of types and a row-value `IN` over JSON pairs — are each ONE list subquery built once,
   * never a correlated subquery run per matching row. The owner enumeration walks the
   * `(entity_type, entity_id)` index. A plan that scanned `_substrat_attachments` or the
   * text table whole would be a search whose cost grows with every file in the scope.
   */
  it('plans the search from the FTS index, with key lookups and uncorrelated owner lists', async () => {
    const { host, t, s, editor } = await world();
    const att = await host.attachments(editor, t, s);
    for (let i = 0; i < 5; i += 1) {
      await att.upload({
        entity: { entityType: 'item', entityId: `i${i}` },
        filename: `f${i}.txt`,
        contentType: 'text/plain',
        visibility: 'internal',
        body: bytes(`the margay ledger ${i}`),
      });
    }
    while ((await host.runDueJobs(t, s, { limit: 100 })).attempted > 0);
    const details = (rows: Record<string, unknown>[]) => rows.map((r) => String(r.detail));
    const plan = await runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), (_, state) => ({
      search: details(
        state.storage.sql
          .exec(
            `EXPLAIN QUERY PLAN ${ATTACHMENT_SEARCH_SQL}`,
            '"margay"*',
            JSON.stringify(['other']),
            JSON.stringify([['item', 'i1'], ['item', 'i3']]),
            20,
          )
          .toArray(),
      ),
      owners: details(
        state.storage.sql.exec(`EXPLAIN QUERY PLAN ${ATTACHMENT_SEARCH_OWNERS_SQL}`, JSON.stringify(['item']), 2001).toArray(),
      ),
    }));
    expect(plan.search).toContainEqual(expect.stringMatching(/^SCAN _substrat_search__attachments VIRTUAL TABLE INDEX \d+:M/));
    expect(plan.search).toContain('SEARCH t USING INTEGER PRIMARY KEY (rowid=?)');
    expect(plan.search).toContainEqual(expect.stringMatching(/^SEARCH a USING INDEX sqlite_autoindex__substrat_attachments_\d+ \(id=\?\)$/));
    expect(plan.search.filter((d) => d.startsWith('LIST SUBQUERY'))).toHaveLength(2);
    expect(plan.search.filter((d) => /CORRELATED|^SCAN (a|t)\b/.test(d))).toEqual([]);
    expect(plan.owners).toContain('SEARCH a USING INDEX _substrat_attachments_entity (entity_type=?)');
    expect(plan.owners).toContainEqual(
      expect.stringMatching(/^SEARCH t USING INDEX sqlite_autoindex__substrat_search__attachment_text_\d+ \(attachment_id=\?\)$/),
    );
    expect(plan.owners.filter((d) => /CORRELATED|^SCAN (a|t)\b/.test(d))).toEqual([]);
    // And the statement runs, answering exactly the listed owners' matches, newest first.
    const hits = await runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), (_, state) =>
      state.storage.sql
        .exec(ATTACHMENT_SEARCH_SQL, '"margay"*', JSON.stringify([]), JSON.stringify([['item', 'i1'], ['item', 'i3']]), 20)
        .toArray()
        .map((r) => r.entity_id),
    );
    expect(hits).toEqual(['i3', 'i1']);
  });
});
