/**
 * Contract suite for the values a scope's dump carries: each kind SQLite stores comes back from a
 * restore, a copy and a snapshot as the value it was, bytes as bytes, an infinite real as one and a large integer to its last
 * digit, and the same when the dump was written as JSON in between, as a backup and an exported file are.
 * The fixture is `dumpValuesMod`.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { jsonDump, platformActorId, principalId, scopeDump, scopeId, tenantId, type ScopeDump, type ScopeId } from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { dumpValuesMod } from './dump-values.js';

export function dumpValuesContractSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`every value a scope stores comes back from a copy of it: ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    let s: ScopeId;
    let dump: ScopeDump;
    let held: unknown;
    const t = tenantId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    const anyone = principalId.parse(ulid());
    const read = async (id: ScopeId) => (await host.getScope(anyone, t, id)).invoke('val/read', undefined);

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(dumpValuesMod);
      await host.admin.createTenant(staff, { id: t, slug: `dv-${t.toLowerCase()}`, name: 'Dump values' });
      await host.admin.grantEntitlement(staff, t, 'dump-values');
      s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'dump-values' });
      await host.admin.activateScope(staff, t, s);
      await (await host.getScope(anyone, t, s)).invoke('val/fill', undefined);
      held = await read(s);
      dump = await host.admin.exportScope(staff, t, s);
    });
    afterAll(async () => {
      await fixture.cleanup();
    });

    it('the read tells bytes, text, reals, integers and null apart', () => {
      expect(held).toMatchObject([
        [
          { free: `blob:3:X'00FF07'`, n: 'integer:16:9007199254740991', t: expect.stringMatching(/^text:/) },
          { free: `blob:0:X''`, body: `blob:0:X''` },
          { free: 'null::NULL' },
          { free: expect.stringMatching(/^real:/) },
          { body: expect.stringMatching(/^blob:70000:/) },
          { free: expect.stringMatching(/^text:/), r: 'real:3:5.0' },
          { free: 'integer:16:9007199254740995', body: 'integer:16:9007199254740993', n: 'integer:16:9007199254740993' },
          { free: 'real:3:5.0', body: 'real:3:5.5', n: 'integer:19:9223372036854775807' },
          { free: 'integer:20:-9223372036854775808', body: 'real:3:5.0', n: 'integer:20:-9223372036854775808' },
        ],
        [{ k: 'real:3:6.5', v: 'real:3:6.0' }, { k: 'integer:16:9007199254740993', v: 'integer:16:9007199254740993' }, { k: `text:4:${'text'.split('').map((c) => c.charCodeAt(0).toString(16)).join('')}` }, { k: `blob:0:X''` }, { k: `blob:1:X'01'` }],
      ]);
    });

    it.each<[string, (d: ScopeDump) => ScopeDump]>([
      ['as it was read', (d) => d],
      ['written as JSON and read back', (d) => scopeDump.parse(JSON.parse(JSON.stringify(jsonDump(d))))],
    ])('a dump %s restores in place, and into another scope, every value as it was', async (_how, through) => {
      await host.restoreScope(staff, t, s, through(dump));
      expect(await read(s)).toEqual(held);
      const copy = scopeId.parse(ulid());
      await host.importScope(staff, { tenantId: t, scopeId: copy }, through(dump));
      await host.admin.activateScope(staff, t, copy);
      expect(await read(copy)).toEqual(held);
    });

    it("a restore's admin row records the empty cells a person accepted as NULL, and one without that word none", async () => {
      const acceptEmptyCells = { reason: `the only copy left ${ulid()}`, cells: [{ table: 'val_items', column: 'body', cells: 2 }] };
      await host.restoreScope(staff, t, s, dump, { acceptEmptyCells });
      await host.restoreScope(staff, t, s, dump);
      const rows = (await host.admin.auditLog(staff, { scopeId: s })).filter((r) => r.action === 'restoreScope').map((r) => r.after as Record<string, unknown>);
      expect(rows.filter((r) => 'acceptEmptyCellsAsked' in r || 'emptyCells' in r)).toEqual([
        expect.objectContaining({ acceptEmptyCellsAsked: acceptEmptyCells.reason, emptyCells: acceptEmptyCells.cells }),
      ]);
    });

    it('a snapshot holds every value as it was', async () => {
      expect(await read(await host.snapshotScope(staff, t, s))).toEqual(held);
    });
  });
}
