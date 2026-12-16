/**
 * The settings fixture (D-100): a driver that takes one settings namespace, `fixture`, and holds every
 * host to the two settings operations' whole contract. The counter drivers take none and answer
 * `settings_unknown` to every namespace; this one stores documents.
 *
 * One implementation, {@link answerSettingsFixture}, over a synchronous key-value storage, runs in two
 * places: in the process as a runner ({@link settingsFixtureRunner}, which the runner suite holds to the
 * contract), and behind the platform's store entry on workerd as a driver class
 * ({@link SettingsFixtureStore}, over the object's `ctx.storage.kv`). So this module imports nothing at
 * run time: a store script bundles it alone.
 *
 * What it does, beside the settings operations:
 * - its catalog is `read` (every row of its `item` table, as `[key, n]`), `bump` (adds one to the row
 *   `bump`) and `put` (`{ key }`: writes the row `key` with 1);
 * - its dump holds two tables in every chain, `item` and `_substrat_settings` (`namespace`, `document`),
 *   one row to a page, an empty table as its heading alone, so a page never needs more room than one
 *   row; the revision counts every change to what the dump holds;
 * - a commit replaces both tables with the stage's, so a stage with no `_substrat_settings` leaves no
 *   document, a wipe removes everything, and `substrat.size` counts the documents;
 * - it holds no personal data, so an erase erases nothing, and drops a stage as every erase does.
 *
 * The settings rules: a namespace other than `fixture` is 404 `settings_unknown`; a write of the
 * stored bytes answers `changed: false`; an `ifRevision` other than the stored revision is 409
 * `settings_conflict` with the revision stored now; a document whose top level does not hold
 * `"ok": true` is 422 `settings_refused`; judged in that order. A stored document reads with the
 * `status` {@link SETTINGS_FIXTURE_STATUS}.
 */
import type { ScopeDumpTable, StoreRequest, StoreResponse } from '@substrat-run/contracts';
import type { ScopeStoreRunner } from '@substrat-run/kernel';

/** The one namespace the fixture takes. */
export const SETTINGS_FIXTURE_NAMESPACE = 'fixture';

/** The `status` a read of a stored document answers. */
export const SETTINGS_FIXTURE_STATUS = 'the fixture took this document';

/** The sentence a refused document is answered with. */
export const SETTINGS_FIXTURE_REFUSAL = 'the fixture takes a document whose top level holds "ok": true';

// contracts' STORE_SETTINGS_TABLE and STORE_STAGE_MAX_AGE_MS, written out so a store script bundles
// nothing else; test/settings-fixture-driver.test.ts holds them equal.
const SETTINGS_TABLE = '_substrat_settings';
const STAGE_MAX_AGE_MS = 6 * 3_600_000 + 3 * 30 * 60_000;

const ITEM: Omit<ScopeDumpTable, 'rows'> = { name: 'item', ddl: 'CREATE TABLE item (key TEXT PRIMARY KEY, n INTEGER NOT NULL)', columns: ['key', 'n'] };
const SETTINGS: Omit<ScopeDumpTable, 'rows'> = {
  name: SETTINGS_TABLE,
  ddl: `CREATE TABLE ${SETTINGS_TABLE} (namespace TEXT PRIMARY KEY, document TEXT NOT NULL)`,
  columns: ['namespace', 'document'],
};

/** The part of a Durable Object's synchronous storage (`ctx.storage.kv`) the fixture uses. */
export interface SettingsFixtureStorage {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
  delete(key: string): unknown;
  list(options: { prefix: string }): Iterable<[string, unknown]>;
}

// Every key the fixture writes starts so, and a wipe removes exactly these: the entry's own keys stay.
const OWN = 'fixture:';
const ITEMS = `${OWN}item:`;
const DOCUMENTS = `${OWN}settings:`;
const REVISION = `${OWN}revision`;
const STAGE = `${OWN}stage`;
const COMMITTED = `${OWN}committed`;

interface Stage {
  readonly stageId: string;
  readonly pages: ScopeDumpTable[][];
  readonly touchedAt: number;
}

const error = (code: string, status: number, body?: unknown): StoreResponse => ({ error: { code, status, ...(body === undefined ? {} : { body }) } });
const invalid = (message: string) => error('validation_failed', 400, { message });
const stageRefused = (message: string) => error('stage_refused', 409, { message });

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const encoder = new TextEncoder();

async function revisionOf(document: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(document)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

const entries = (kv: SettingsFixtureStorage, prefix: string): [string, unknown][] =>
  [...kv.list({ prefix })].map(([key, value]) => [key.slice(prefix.length), value]);

const tablesOf = (kv: SettingsFixtureStorage): ScopeDumpTable[] => [
  { ...ITEM, rows: entries(kv, ITEMS) },
  { ...SETTINGS, rows: entries(kv, DOCUMENTS) },
];

/** Every page of the dump: one row to a page, and an empty table as its heading alone. */
const pagesOf = (tables: readonly ScopeDumpTable[]): ScopeDumpTable[][] =>
  tables.flatMap((table) => (table.rows.length === 0 ? [[table]] : table.rows.map((row) => [{ ...table, rows: [row] }])));

const moved = (kv: SettingsFixtureStorage) => kv.put(REVISION, ((kv.get(REVISION) as number | undefined) ?? 0) + 1);

/** The rows of a stage's two tables, or why it is refused. */
function stagedRows(tables: readonly ScopeDumpTable[]): { items: Map<string, number>; documents: Map<string, string> } | string {
  const items = new Map<string, number>();
  const documents = new Map<string, string>();
  for (const table of tables) {
    const into = table.name === ITEM.name ? items : table.name === SETTINGS.name ? documents : undefined;
    if (!into) return `the fixture has two tables, item and ${SETTINGS_TABLE}, not ${table.name}`;
    for (const row of table.rows) {
      const [key, value] = row;
      const valid = row.length === 2 && typeof key === 'string' && (into === items ? Number.isInteger(value) && (value as number) >= 0 : typeof value === 'string');
      if (!valid) return `a row of ${table.name} is not one the fixture wrote`;
      // A dump names each row key once: a repeat is refused, never folded.
      if (into.has(key)) return `${table.name} names ${key} twice`;
      (into as Map<string, unknown>).set(key, value);
    }
  }
  return { items, documents };
}

/** One call to one object of the fixture. `now` is the clock a stage's age is read from, in ms. */
export async function answerSettingsFixture(kv: SettingsFixtureStorage, request: StoreRequest, now: number): Promise<StoreResponse> {
  // An abandoned stage is dropped by the next call to its object: no timer.
  const held = kv.get(STAGE) as Stage | undefined;
  if (held && now - held.touchedAt > STAGE_MAX_AGE_MS) kv.delete(STAGE);
  const input: unknown = request.input;
  switch (request.operation) {
    case 'read':
      return { result: entries(kv, ITEMS) };
    case 'bump':
      kv.put(`${ITEMS}bump`, ((kv.get(`${ITEMS}bump`) as number | undefined) ?? 0) + 1);
      moved(kv);
      return { result: null };
    case 'put': {
      if (!isObject(input) || typeof input.key !== 'string' || input.key === '') return invalid('put takes { key }');
      kv.put(`${ITEMS}${input.key}`, 1);
      moved(kv);
      return { result: null };
    }
    case 'substrat.read-settings': {
      if (!isObject(input) || typeof input.namespace !== 'string') return invalid('substrat.read-settings takes { namespace }');
      if (input.namespace !== SETTINGS_FIXTURE_NAMESPACE) return error('settings_unknown', 404);
      const document = kv.get(`${DOCUMENTS}${input.namespace}`) as string | undefined;
      if (document === undefined) return { result: { document: null, revision: null } };
      return { result: { document, revision: await revisionOf(document), status: SETTINGS_FIXTURE_STATUS } };
    }
    case 'substrat.write-settings': {
      if (!isObject(input) || typeof input.namespace !== 'string' || !(typeof input.document === 'string' || input.document === null)) {
        return invalid('substrat.write-settings takes { namespace, document, ifRevision }');
      }
      const { namespace, document, ifRevision } = input;
      if (namespace !== SETTINGS_FIXTURE_NAMESPACE) return error('settings_unknown', 404);
      const key = `${DOCUMENTS}${namespace}`;
      const stored = (kv.get(key) as string | undefined) ?? null;
      const current = stored === null ? null : await revisionOf(stored);
      if (document === stored) return { result: { revision: current, changed: false } };
      if (ifRevision !== current) return error('settings_conflict', 409, { revision: current });
      if (document === null) {
        kv.delete(key);
        moved(kv);
        return { result: { revision: null, changed: true } };
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(document);
      } catch {
        parsed = undefined;
      }
      if (!isObject(parsed) || parsed.ok !== true) return error('settings_refused', 422, { message: SETTINGS_FIXTURE_REFUSAL });
      kv.put(key, document);
      moved(kv);
      return { result: { revision: await revisionOf(document), changed: true } };
    }
    case 'substrat.size': {
      const stage = kv.get(STAGE) as Stage | undefined;
      const bytes = encoder.encode(JSON.stringify([tablesOf(kv), stage?.pages ?? []])).length;
      return { result: { bytes } };
    }
    case 'substrat.selfcheck':
      return { result: { operations: ['bump', 'put', 'read'], settings: [SETTINGS_FIXTURE_NAMESPACE] } };
    case 'substrat.wipe':
      for (const [key] of [...kv.list({ prefix: OWN })]) if (key !== REVISION) kv.delete(key);
      moved(kv);
      return { result: {} };
    case 'substrat.erase':
      if (!isObject(input) || typeof input.subjectId !== 'string') return invalid('substrat.erase takes { subjectId }');
      // A stage may hold the subject: a restore racing this erase fails at its commit.
      kv.delete(STAGE);
      return { result: { erased: 0 } };
    case 'substrat.export-page': {
      if (!isObject(input) || !(input.cursor === null || typeof input.cursor === 'string')) return invalid('substrat.export-page takes { cursor, maxBytes }');
      const pages = pagesOf(tablesOf(kv));
      const at = input.cursor === null ? 0 : Number(input.cursor);
      if (!Number.isInteger(at) || at < 0 || at >= pages.length) return invalid('substrat.export-page: the cursor is not one this store gave');
      return {
        result: { tables: pages[at], next: at + 1 < pages.length ? String(at + 1) : null, revision: String((kv.get(REVISION) as number | undefined) ?? 0) },
      };
    }
    case 'substrat.stage-page': {
      if (!isObject(input) || typeof input.stageId !== 'string' || !Number.isInteger(input.seq) || !Array.isArray(input.tables)) {
        return invalid('substrat.stage-page takes { stageId, seq, tables }');
      }
      const stageId = input.stageId;
      const seq = input.seq as number;
      const tables = input.tables as ScopeDumpTable[];
      if ((kv.get(COMMITTED) as { stageId: string } | undefined)?.stageId === stageId) return stageRefused(`stage ${stageId} was committed, and an id is not used again`);
      const rows = stagedRows(tables);
      if (typeof rows === 'string') return invalid(rows);
      // Page 0 of a new stage drops any other.
      let stage = kv.get(STAGE) as Stage | undefined;
      if (seq === 0 && stage?.stageId !== stageId) stage = { stageId, pages: [], touchedAt: now };
      if (stage?.stageId !== stageId) return stageRefused(`no stage ${stageId} to add page ${seq} to`);
      if (seq < stage.pages.length) {
        kv.put(STAGE, { ...stage, touchedAt: now });
        return { result: { staged: false } };
      }
      if (seq > stage.pages.length) return invalid(`stage ${stageId} holds ${stage.pages.length} pages, not ${seq}`);
      kv.put(STAGE, { stageId, pages: [...stage.pages, tables], touchedAt: now });
      return { result: { staged: true } };
    }
    case 'substrat.commit-stage': {
      if (!isObject(input) || typeof input.stageId !== 'string') return invalid('substrat.commit-stage takes { stageId }');
      const stage = kv.get(STAGE) as Stage | undefined;
      if (stage?.stageId !== input.stageId) {
        // The stage last committed answers again with the same count, and changes nothing.
        const last = kv.get(COMMITTED) as { stageId: string; tables: number } | undefined;
        if (last?.stageId === input.stageId) return { result: { tables: last.tables } };
        return stageRefused(`no stage ${input.stageId} to commit`);
      }
      const tables = stage.pages.flat();
      const rows = stagedRows(tables);
      if (typeof rows === 'string') return invalid(rows);
      const count = new Set(tables.map((table) => table.name)).size;
      for (const [key] of [...kv.list({ prefix: ITEMS }), ...kv.list({ prefix: DOCUMENTS })]) kv.delete(key);
      for (const [key, n] of rows.items) kv.put(`${ITEMS}${key}`, n);
      for (const [namespace, document] of rows.documents) kv.put(`${DOCUMENTS}${namespace}`, document);
      kv.delete(STAGE);
      kv.put(COMMITTED, { stageId: input.stageId, tables: count });
      moved(kv);
      return { result: { tables: count } };
    }
    case 'substrat.discard-stage': {
      if (!isObject(input) || typeof input.stageId !== 'string') return invalid('substrat.discard-stage takes { stageId }');
      const dropped = (kv.get(STAGE) as Stage | undefined)?.stageId === input.stageId;
      if (dropped) kv.delete(STAGE);
      return { result: { discarded: dropped } };
    }
    default:
      return error('unknown_operation', 400);
  }
}

/** A `Map` as the fixture's storage. Values are copied in and out, as a Durable Object's storage serializes them. */
function mapStorage(map: Map<string, unknown>): SettingsFixtureStorage {
  return {
    get: (key) => structuredClone(map.get(key)),
    put: (key, value) => void map.set(key, structuredClone(value)),
    delete: (key) => map.delete(key),
    list: ({ prefix }) => [...map].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  };
}

/**
 * The fixture as a runner, in the process. The objects live on the runner, not in `start`, so a stop
 * and a start serve the same ones.
 */
export function settingsFixtureRunner(): ScopeStoreRunner {
  const objects = new Map<string, Map<string, unknown>>();
  return {
    driver: 'settings-fixture',
    async start() {},
    async stop() {},
    async invoke(address, request) {
      const id = [address.tenantId, address.vertical, address.scopeId, address.binding].join('/');
      let object = objects.get(id);
      if (!object) objects.set(id, (object = new Map()));
      return answerSettingsFixture(mapStorage(object), request, Date.now());
    },
  };
}

/**
 * The fixture as the driver class a store script's entry constructs, once per object, with the
 * object's `ctx` (D-63). The entry has verified the call; the body is the store request.
 */
export class SettingsFixtureStore {
  readonly #kv: SettingsFixtureStorage;

  constructor(ctx: { readonly storage: { readonly kv: SettingsFixtureStorage } }) {
    this.#kv = ctx.storage.kv;
  }

  async fetch(request: { text(): Promise<string> }): Promise<Response> {
    const answer = await answerSettingsFixture(this.#kv, JSON.parse(await request.text()) as StoreRequest, Date.now());
    return new Response(JSON.stringify(answer), {
      status: 'error' in answer ? answer.error.status : 200,
      headers: { 'content-type': 'application/json' },
    });
  }
}
