// A scope loaded from a MASKED dump, or from the dump of an app whose export predates carried objects (#2820), keeps
// its tables, indexes and triggers: the same before/after schema suite as the adapters run, with those two as paths.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { schemaCarryContractSuite } from '@substrat-run/contract-tests';
import { UNSAFE_allowAllChecker } from '@substrat-run/kernel';
import { maskDump } from '../src/mask.js';
import { VerticalClient } from '../src/vertical-client.js';
import { createPseudonymizer } from '../src/pseudonymize.js';

schemaCarryContractSuite(
  'a masked dump',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-masked-schema-'));
    const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
    return {
      host,
      cleanup: async () => {
        await host.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  },
  [
    [
      'a restore in place from its own masked dump',
      async (host, staff, t, s) => {
        const dump = await host.admin.exportScope(staff, t, s);
        await host.restoreScope(staff, t, s, { ...dump, tables: await maskDump(dump.tables, await createPseudonymizer('salt')) });
        return s;
      },
    ],
    [
      "a restore in place from an older app's dump, its objects read back by the platform",
      async (host, staff, t, s) => {
        const dump = await host.admin.exportScope(staff, t, s);
        // The app answers as one did before #2820: no table names its objects, and the query still runs.
        const app = new VerticalClient({
          platformSecret: 'secret',
          fetch: async (url, init) => {
            if (new URL(String(url)).pathname === '/internal/export') {
              return Response.json(dump.tables.map(({ objects: _, ...table }) => table));
            }
            const { sql } = JSON.parse(String(init?.body)) as { sql: string };
            return Response.json(await host.admin.queryScope(staff, t, s, { sql }));
          },
        });
        await host.restoreScope(staff, t, s, { ...dump, tables: await app.exportScope(s) });
        return s;
      },
    ],
    [
      "a restore in place from the dump of an app that carried indexes and triggers but not views, its views read back by the platform",
      async (host, staff, t, s) => {
        const dump = await host.admin.exportScope(staff, t, s);
        const app = new VerticalClient({
          platformSecret: 'secret',
          fetch: async (url, init) => {
            if (new URL(String(url)).pathname === '/internal/export') {
              return Response.json(dump.tables.map(({ objectKinds: _, ...table }) => (table.objects ? { ...table, objects: table.objects.filter((o) => o.type !== 'view') } : table)));
            }
            const { sql } = JSON.parse(String(init?.body)) as { sql: string };
            return Response.json(await host.admin.queryScope(staff, t, s, { sql }));
          },
        });
        await host.restoreScope(staff, t, s, { ...dump, tables: await app.exportScope(s) });
        return s;
      },
    ],
  ],
);
