#!/usr/bin/env tsx
/**
 * An opt-in load harness for the read signals (#4580, RFC live-client §8: "one list open in 200 tabs,
 * ten writes a second"). It is not part of any gate and no workflow runs it: `pnpm load:read-signals`.
 *
 * It mints its own people (a ULID each, no account anywhere), opens `PEOPLE × TABS` signal sockets on one
 * scope of the node host, each watching one list page, then writes `WRITES_PER_SECOND` rows a second for
 * `SECONDS` and reports what a person was charged for it: the rows their answers showed against the rows
 * the scope read to give them, the allowance spent, and the asks refused. The node host counts rows
 * returned, not rows a Durable Object scans, so the figure it measures is the allowance's, not the
 * hosted scope's own cost. Set `PERSON_ROWS_PER_MINUTE` to try a smaller allowance.
 *
 * `PEOPLE=2 TABS=100 LIST_ROWS=1100 PAGE=20 WRITES_PER_SECOND=10 SECONDS=10 pnpm load:read-signals`
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { moduleManifest, platformActorId, principalId, scopeId as scopeIdOf, tenantId as tenantIdOf } from '../packages/contracts/dist/index.js';
import { isAcceptedReadSignals, READ_SIGNAL_LIMITS, ulid, type ModuleRegistration, type OperationHandler } from '../packages/kernel/dist/index.js';
import { testOperations } from '../packages/contract-tests/dist/index.js';
import { SqliteScopeHost } from '../packages/adapter-sqlite/dist/index.js';

const num = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const PEOPLE = num('PEOPLE', 2);
const TABS = num('TABS', 100);
const LIST_ROWS = num('LIST_ROWS', 1100);
const PAGE = num('PAGE', 20);
const WRITES = num('WRITES_PER_SECOND', 10);
const SECONDS = num('SECONDS', 10);
const ALLOWANCE = num('PERSON_ROWS_PER_MINUTE', READ_SIGNAL_LIMITS.personRowsPerMinute);

type Ctx = Parameters<OperationHandler<never, unknown>>[0];
const op = (fn: (ctx: Ctx, input: never) => Promise<unknown>) => fn as unknown as OperationHandler<never, unknown>;
const mod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@load/items', version: '1.0.0', kernelContract: '^0.0.1', permissions: [], events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' }, attachmentTargets: [], entitlementKey: 'items',
  }),
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE load_items (id INTEGER PRIMARY KEY AUTOINCREMENT);' }],
  ...testOperations({
    'items/add': op(async (ctx, input: { n: number }) => {
      for (let i = 0; i < input.n; i++) ctx.sql.exec('INSERT INTO load_items DEFAULT VALUES');
    }),
    // The list as a page of `PAGE` rows that also counts its whole self, as `total: true` does.
    'items/list': op(async (ctx) => {
      const all = ctx.sql.query<{ id: number }>('SELECT id FROM load_items ORDER BY id');
      return { entries: all.slice(0, PAGE), nextCursor: null, total: all.length };
    }),
  }),
};

const dir = mkdtempSync(join(tmpdir(), 'substrat-load-'));
const host = new SqliteScopeHost({ dir, readSignals: true, readSignalLimits: { ...READ_SIGNAL_LIMITS, personRowsPerMinute: ALLOWANCE, socketsPerPerson: TABS } });
try {
  const staff = platformActorId.parse(ulid());
  const t = tenantIdOf.parse(ulid());
  const s = scopeIdOf.parse(ulid());
  host.registerModule(mod);
  await host.admin.createTenant(staff, { id: t, slug: 'load', name: 'Load' });
  await host.admin.grantEntitlement(staff, t, 'items');
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'load' });
  await host.admin.activateScope(staff, t, s);
  const writer = await host.getScope(principalId.parse(ulid()), t, s);
  await writer.invoke('items/add', { n: LIST_ROWS });

  const counts = { sockets: 0, stale: 0, refused: 0, answered: 0 };
  const people = Array.from({ length: PEOPLE }, () => principalId.parse(ulid()));
  for (const person of people) {
    const stub = await host.getScope(person, t, s);
    for (let tab = 0; tab < TABS; tab++) {
      const accepted = await stub.watchReads!({ headers: new Headers({ upgrade: 'websocket' }) }, { 'items/list': { paged: false, takesInput: false } });
      if (!isAcceptedReadSignals(accepted)) { counts.refused++; continue; }
      const channel = accepted.attach({
        send: (text) => { if ((JSON.parse(text) as { stale?: string[] }).stale) counts.stale++; },
        close: () => undefined,
      });
      channel.message(JSON.stringify({ v: 1, watch: [{ id: 'list', operation: 'items/list' }] }));
      counts.sockets++;
    }
  }

  const rereads = people.map(async (person) => {
    const stub = await host.getScope(person, t, s);
    return async () => {
      try {
        await stub.readTogether!([{ id: 'list', operation: 'items/list' }]);
        counts.answered++;
      } catch (e) {
        if ((e as { code?: string }).code === 'rate_limited') counts.refused++;
        else throw e;
      }
    };
  });
  const asks = await Promise.all(rereads);
  const writeMs: number[] = [];
  const started = Date.now();
  for (let tick = 0; tick < SECONDS * WRITES; tick++) {
    const at = Date.now();
    await writer.invoke('items/add', { n: 1 });
    writeMs.push(Date.now() - at);
    await Promise.all(asks.map((ask) => ask()));
    await new Promise((r) => setTimeout(r, Math.max(0, 1000 / WRITES - (Date.now() - at))));
  }
  writeMs.sort((a, b) => a - b);
  const seconds = (Date.now() - started) / 1000;
  const p = (q: number) => writeMs[Math.min(writeMs.length - 1, Math.floor(writeMs.length * q))]!;
  console.log(JSON.stringify({
    people: PEOPLE, tabsEach: TABS, sockets: counts.sockets, listRows: LIST_ROWS, pageShows: PAGE, allowancePerPerson: ALLOWANCE,
    seconds: Math.round(seconds), writesPerSecond: +(writeMs.length / seconds).toFixed(1), writerMs: { p50: p(0.5), p95: p(0.95) },
    staleFrames: counts.stale, rereadsAnswered: counts.answered, refusedOrClosed: counts.refused,
    shownRowsChargedPerPersonPerMinute: Math.round((counts.answered / PEOPLE) * PAGE * (60 / seconds)),
  }, null, 2));
} finally {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
}
