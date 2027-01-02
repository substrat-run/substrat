/**
 * Track B, step B (broker RFC §6.2, #3466): what staff read of a broker that opens shut, and what is done to
 * its rows before it answers again. When it is shut, and who may ask for what, is `broker-mover.ts`'s.
 *
 * A broker is shut around a point-in-time recovery of its object: the way back for one whose move into the
 * facet turned out wrong. A recovery brings back rows that were erased since, so nothing may answer, deliver
 * or be read from them before every erasure has run again. The same holds for a mark of a move so old that it
 * may have come back with a recovery nobody announced.
 */
import { BrokerStore, type BrokerCountDay, type BrokerErasureTarget } from '@substrat-run/kernel';
import { BROKER_PAGE_BYTES, brokerSqlOver, type BrokerCursor, type BrokerFacts, type BrokerPage, type BrokerSource } from './broker-move.js';
import { tableExists } from './table-exists.js';

/** What the facet holds that a recovery of the object does not bring along. Ids, instants and numbers only: no content. */
export interface BrokerFacetLeaves {
  /** The numbering, the lake's included: a recovered object continues above it. */
  readonly counters: BrokerFacts['counters'];
  /** Every subject erased in the facet. */
  readonly erased: readonly BrokerErasureTarget[];
  /** The ids of the messages it took since the switch and still holds. Nobody puts them back. */
  readonly taken: readonly string[];
  /** Its daily counts from the day of the switch on. */
  readonly counts: readonly BrokerCountDay[];
}

/** What call 1 answers with, for the platform's own record. */
export interface BrokerShutReport extends BrokerFacetLeaves {
  /** When it was shut, which `put back` names. */
  readonly since: number;
  /** Where "put back" goes. */
  readonly bookmark: string;
  /** Where "undo" goes: the object as it stands, shut, before anything is put back. */
  readonly undo: string;
}

async function* rowsOf(facet: BrokerSource, table: string): AsyncGenerator<Record<string, SqlStorageValue>> {
  for (let at: BrokerCursor | null = { table, after: 0 }; at?.table === table; ) {
    const page: BrokerPage = await facet.page(at, BROKER_PAGE_BYTES);
    for (const row of page.rows) yield Object.fromEntries(page.columns.map((c, i) => [c, row[i]!]));
    at = page.next;
  }
}

/** Through the calls every facet of a move has, so one of an older version answers too. */
export async function facetLeaves(facet: BrokerSource, switchedAt: number): Promise<BrokerFacetLeaves> {
  const { counters } = await facet.facts();
  const erased: BrokerErasureTarget[] = [];
  for await (const r of rowsOf(facet, 'broker_erased_subjects')) {
    erased.push({ tenantId: String(r.tenant_id), scopeId: String(r.scope_id), subjectId: String(r.subject_id), at: String(r.erased_at) });
  }
  const taken: string[] = [];
  for await (const r of rowsOf(facet, 'broker_messages')) if (Number(r.received_at) >= switchedAt) taken.push(String(r.id));
  const since = new Date(switchedAt).toISOString().slice(0, 10);
  const counts: BrokerCountDay[] = [];
  for await (const r of rowsOf(facet, 'broker_count_days')) {
    if (String(r.day) < since) continue;
    counts.push({
      day: String(r.day), tenantId: String(r.tenant_id), scopeId: String(r.scope_id), channel: String(r.channel) as BrokerCountDay['channel'],
      receiver: String(r.receiver), outcome: String(r.outcome) as BrokerCountDay['outcome'], n: Number(r.n), shipped: Number(r.shipped_n),
    });
  }
  return { counters, erased, taken, counts };
}

export interface BrokerScopeRef {
  readonly tenantId: string;
  readonly scopeId: string;
}

/** Where a scope is named beside what may hold a person's content, by table. */
const SCOPES_IN: Readonly<Record<string, string>> = {
  broker_marks: 'SELECT tenant_id AS t, scope_id AS s FROM broker_marks',
  broker_messages: 'SELECT tenant_id AS t, scope_id AS s FROM broker_messages',
  broker_relay_outgoing: 'SELECT tenant_id AS t, scope_id AS s FROM broker_relay_outgoing',
  broker_waits: 'SELECT tenant_id AS t, scope_id AS s FROM broker_waits',
  broker_relay_inbox: `SELECT json_extract(envelope_body, '$.tenantId') AS t, json_extract(envelope_body, '$.target.scopeId') AS s FROM broker_relay_inbox`,
};

/** Every scope the object's own rows name: whose erasures have to run before it answers. Reads only. */
export function scopesNamed(sql: SqlStorage): BrokerScopeRef[] {
  const found = new Map<string, BrokerScopeRef>();
  for (const [table, query] of Object.entries(SCOPES_IN)) {
    if (!tableExists(sql, table)) continue;
    for (const r of sql.exec<{ t: string | null; s: string | null }>(`SELECT DISTINCT t, s FROM (${query}) WHERE t IS NOT NULL AND s IS NOT NULL`)) {
      found.set(`${r.t}/${r.s}`, { tenantId: r.t!, scopeId: r.s! });
    }
  }
  return [...found.values()];
}

/** What "open again" is given. All of it is read by the platform; none of it is the person's to say. */
export interface BrokerReopening {
  readonly erasures: readonly BrokerErasureTarget[];
  /** The facet's numbering as call 1 read it. Empty where no call 1 was made. */
  readonly counters: BrokerFacts['counters'];
  /** The facet's daily counts, as call 1 read them. */
  readonly counts?: readonly BrokerCountDay[];
}

/** Every erasure over the object's rows, and its numbering and daily counts no lower than the facet's. Again and again does no harm. */
export function readyRows(storage: DurableObjectStorage, given: BrokerReopening): void {
  // Without a receiver the store runs the schema's steps and owes nobody anything.
  const store = new BrokerStore(brokerSqlOver(storage), { subscriptions: [] });
  storage.transactionSync(() => {
    for (const target of given.erasures) store.eraseSubject(target);
    store.carryCounts(given.counts ?? [], Date.now());
    for (const { name, seq } of given.counters) {
      const at = storage.sql.exec<{ seq: number }>('SELECT seq FROM sqlite_sequence WHERE name = ?', name).toArray()[0]?.seq;
      if (at === undefined) storage.sql.exec('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)', name, seq);
      else if (at < seq) storage.sql.exec('UPDATE sqlite_sequence SET seq = ? WHERE name = ?', seq, name);
    }
  });
}
