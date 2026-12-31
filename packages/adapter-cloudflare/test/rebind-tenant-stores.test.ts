/**
 * An app keeps files and rows outside the scope's own store: a bucket and a database per tenant, which the directory's
 * ledger holds under the app's name. An install that keeps something there is not moved onto another app: its review
 * and the refusal name the store. Moved within its app, it reads the same ones.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moveWorld, type MoveWorld, type Node, type Stores } from './move-window-fixture.js';

const text = (body: BufferSource | Uint8Array) => new TextDecoder().decode(body as Uint8Array);
const FILES: Stores = { tenantStores: [], blobStores: [{ binding: 'ATTACHMENTS' }] };
const DATABASE: Stores = { tenantStores: [{ binding: 'SETTINGS' }], blobStores: [] };

describe("an install's tenant stores when it moves", () => {
  let w: MoveWorld;
  beforeAll(async () => { w = await moveWorld(); });
  afterAll(() => w.close());

  const attachments = async (n: Node) => (await w.hostAt(await w.refOf(n))).attachments(n.owner, n.t, n.s);
  const entity = { entityType: 'mwnote', entityId: 'first' };
  /** The tenant's own database, as the app the install runs now is handed it. */
  const database = async (n: Node) => {
    const vertical = (await w.recordOf(n)).vertical!;
    const [row] = await w.dir.admin.listTenantStores(w.staff, { tenantId: n.t, vertical });
    if (!row) throw new Error(`no SETTINGS database for this tenant in '${vertical}'`);
    return w.dir.openTenantStore({ binding: row.binding, kind: 'relational', ref: row.ref });
  };
  const stores = [
    ['an attached file', FILES, '1 attached file in ATTACHMENTS', {
      put: async (n: Node) => {
        await (await attachments(n)).upload({ entity, filename: 'photo.txt', contentType: 'text/plain', visibility: 'internal', body: new TextEncoder().encode('kept') });
      },
      read: async (n: Node) => {
        const at = await attachments(n);
        const [listed] = await at.list(entity);
        const opened = await at.open(listed!.id);
        return opened ? text(opened.body) : `the app lists ${listed!.filename} and has no file for it`;
      },
    }],
    ["a row in the tenant's own database", DATABASE, "the tenant's database SETTINGS", {
      put: async (n: Node) => void (await (await database(n)).exec('INSERT INTO settings (body) VALUES (?)', ['kept'])),
      read: async (n: Node) => (await (await database(n)).query<{ body: string }>('SELECT body FROM settings')).map((r) => r.body).join() || 'the database is empty',
    }],
  ] as const;

  it.each(stores)('onto another app: with %s it is refused before anything is copied, and the review names the store', async (_what, declared, named, { put, read }) => {
    const [from, to] = [await w.publish(['A'], 'A', declared), await w.publish(['B'], 'B', declared)];
    const n = await w.install(from, 'live');
    await put(n);
    expect(JSON.parse(await w.review(n, to))).toMatchObject({ storesNotMoved: [named] });
    const sent: string[] = [];
    w.steps.before = async ({ path, script }) => { if (script === 'B') sent.push(path); };
    const moved = await w.rebind(n, to).finally(() => delete w.steps.before);
    expect([moved.status, moved.text]).toEqual([409, expect.stringContaining(named)]);
    expect(sent).toEqual([]);
    expect((await w.recordOf(n)).vertical).toBe(from.app);
    expect(await read(n)).toBe('kept');
  });

  it('onto another app: with an attached file put there while it was copied it is refused before its route changes, and takes notes', async () => {
    const [from, to] = [await w.publish(['A'], 'A', FILES), await w.publish(['B'], 'B', FILES)];
    const n = await w.install(from, 'live');
    w.steps.before = async ({ s, act }) => {
      if (s !== n.s || act !== 'seal') return;
      delete w.steps.before;
      await stores[0][3].put(n);
    };
    const moved = await w.rebind(n, to).finally(() => delete w.steps.before);
    expect([moved.status, moved.text]).toEqual([409, expect.stringContaining('1 attached file in ATTACHMENTS')]);
    expect((await w.recordOf(n)).vertical).toBe(from.app);
    await w.save(n, 'after');
    expect(await stores[0][3].read(n)).toBe('kept');
  });

  it('onto another app: with a bucket and no file in it, it moves', async () => {
    const [from, to] = [await w.publish(['A'], 'A', FILES), await w.publish(['B'], 'B', FILES)];
    const n = await w.install(from, 'live');
    expect(JSON.parse(await w.review(n, to))).toMatchObject({ storesNotMoved: [] });
    expect((await w.rebind(n, to)).status).toBe(200);
    expect(await w.seen(n)).toEqual(['first']);
  });

  it.each(stores)('within its app: %s is there', async (_what, declared, _named, { put, read }) => {
    const n = await w.install(await w.publish(['A'], 'B', declared), 'own script');
    await put(n);
    expect((await w.adopt(n)).status).toBe(200);
    expect(await read(n)).toBe('kept');
  });
});
