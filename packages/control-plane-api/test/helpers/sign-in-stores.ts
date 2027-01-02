import Database from 'better-sqlite3';
import { judgeMoveSeal, type LoadMarker, type MoveAwaits, type MoveSeal, type MoveSealAnswer, type MoveSealCall } from '@substrat-run/kernel';
import { identityCarry, type CarryOp, type CarryStorage, type Marks, type Tables } from '../../platform-entry/identity-carry.js';
import { signInRecordsAnswer, type SignInRecordsCalls, type SignInRecordsOp } from '../../src/sign-in-records.js';

/** The app's sign-in store, bound as a pushed manifest binds it. */
export const SIGN_IN_BINDING = { type: 'durable_object_namespace', name: 'PEOPLE', class_name: 'IdentityDO' } as const;

/** vertical-auth's tables these suites fill. The module works from what a store holds, not from a list. */
const DDL = `
  CREATE TABLE identity (scope_id TEXT NOT NULL, sub TEXT NOT NULL, principal TEXT NOT NULL, PRIMARY KEY (scope_id, sub));
  CREATE TABLE owner_of_record (scope_id TEXT PRIMARY KEY, principal TEXT NOT NULL);
  CREATE TABLE scope_config (scope_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (scope_id, key));
  CREATE TABLE site (scope_id TEXT PRIMARY KEY, slug TEXT NOT NULL, name TEXT NOT NULL);
  CREATE TABLE person_erased (scope_id TEXT NOT NULL, principal TEXT NOT NULL, PRIMARY KEY (scope_id, principal));
  CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE ended_session (kind TEXT NOT NULL, value TEXT NOT NULL, issuer TEXT NOT NULL, ended_at TEXT NOT NULL,
    recorded_at TEXT NOT NULL, PRIMARY KEY (kind, value, issuer));`;

/**
 * The sign-in stores behind fake deployments, one per script and team: real SQLite under the platform's own
 * module, answered over the wire's own shapes and parsed as the client parses them. That the routes are signed
 * and reached is `identity-carry.workerd.test.ts`.
 */
export class SignInStores {
  readonly #stores = new Map<string, Database.Database>();
  /** What an app answers in the module's place: a script uploaded before it. */
  readonly without = new Map<string, () => Response>();
  /** Scripts whose scope stores cannot be sealed. */
  readonly unsealed = new Set<string>();
  /** Of those, the ones whose stores are newer than the routes in front of them: they say that they are not shut. */
  readonly unsealedNewer = new Set<string>();
  readonly #seals = new Map<string, { seal: MoveSeal | null; loadStamp: string | null }>();
  /** Runs before a call reaches the store; a throw is the call's own. */
  before: ((ref: string, op: SignInRecordsOp, scopeId: string) => void) | undefined;
  /** Runs once the store has done what a call asked; a throw is an answer that was lost. */
  after: ((ref: string, op: SignInRecordsOp) => void) | undefined;
  /** The calls made, as `<script> <op>`. */
  readonly calls: string[] = [];
  /** Of the calls a caller gave a deadline of its own: what it gave. */
  readonly deadlines: [SignInRecordsOp, number][] = [];

  #of(ref: string, tenantId: string): Database.Database {
    const key = `${ref} ${tenantId}`;
    if (!this.#stores.has(key)) {
      const db = new Database(':memory:');
      db.exec(DDL);
      db.prepare("INSERT INTO config VALUES ('session_secret', ?)").run(`secret of ${ref}`);
      this.#stores.set(key, db);
    }
    return this.#stores.get(key)!;
  }

  #storage(ref: string, tenantId: string): CarryStorage {
    const db = this.#of(ref, tenantId);
    return {
      sql: {
        exec: (query, ...params) => {
          const statement = db.prepare(query);
          if (statement.reader) return statement.all(...params) as Record<string, unknown>[];
          statement.run(...params);
          return [];
        },
      },
      transactionSync: (run) => db.transaction(run)(),
    };
  }

  /** As the app itself reads and writes its store. */
  run(ref: string, tenantId: string, query: string, ...params: unknown[]): Record<string, unknown>[] {
    return [...this.#storage(ref, tenantId).sql.exec(query, ...params)];
  }

  /** An owner and a member who sign in, the sign-in choice and one more setting, and the site's own row. */
  fill(ref: string, tenantId: string, scopeId: string): void {
    for (const who of ['owner', 'member']) this.run(ref, tenantId, 'INSERT INTO identity VALUES (?, ?, ?)', scopeId, `sub|${who}`, who);
    this.run(ref, tenantId, 'INSERT INTO owner_of_record VALUES (?, ?)', scopeId, 'owner');
    this.set(ref, tenantId, scopeId, 'substrat:auth', '{"issuer":"https://issuer.example"}');
    this.set(ref, tenantId, scopeId, 'GREETING', 'hello');
    this.run(ref, tenantId, 'INSERT INTO site VALUES (?, ?, ?)', scopeId, `s-${scopeId.toLowerCase()}`, 'Desk');
  }

  set(ref: string, tenantId: string, scopeId: string, key: string, value: string): void {
    this.run(ref, tenantId, 'INSERT OR REPLACE INTO scope_config VALUES (?, ?, ?)', scopeId, key, value);
  }

  /** What the store holds for the scope: who signs in, its settings, and what its rows are. */
  async held(ref: string, tenantId: string, scopeId: string): Promise<{ people: string[]; settings: Record<string, string>; marks: Marks }> {
    const said = await identityCarry(this.#storage(ref, tenantId), 'read', { scopeId });
    if (!said.ok) throw new Error(said.detail);
    const { rows, marks } = said.value as { rows: Tables; marks: Marks };
    return {
      people: (rows['identity'] ?? []).map((r) => String(r['principal'])).sort(),
      settings: Object.fromEntries((rows['scope_config'] ?? []).map((r) => [String(r['key']), String(r['value'])])),
      marks,
    };
  }

  /** The load each store is shut from, as `<script> <scope>`. */
  readonly #awaits = new Map<string, MoveAwaits>();

  /** A move's load, or another: the store awaits the move it names, or none. */
  loaded(ref: string, scopeId: string, opts?: { awaits?: string; loadStamp?: string }): void {
    if (opts?.awaits && opts.loadStamp) this.#awaits.set(`${ref} ${scopeId}`, { moveId: opts.awaits, loadStamp: opts.loadStamp });
    else this.#awaits.delete(`${ref} ${scopeId}`);
  }

  readonly #shutSince = new Map<string, number>();

  /** The store's marker with what it awaits, which a wipe or another load has ended, and since when it is shut. `gone`: it was wiped. */
  marked(ref: string, scopeId: string, { gone, ...marker }: LoadMarker & { gone?: boolean }): LoadMarker {
    const key = `${ref} ${scopeId}`;
    const [awaits, held] = [this.#awaits.get(key), this.#seals.get(key)];
    const awaited = awaits && awaits.loadStamp === marker.loadStamp ? awaits.moveId : null;
    const left = held?.seal?.left === true && held.loadStamp === marker.loadStamp;
    if (!gone && !left && awaited === null) this.#shutSince.delete(key);
    else if (!this.#shutSince.has(key)) this.#shutSince.set(key, Date.now());
    return { ...marker, awaits: awaited, ...(this.unsealed.has(ref) && !this.unsealedNewer.has(ref) ? {} : { shutSince: this.#shutSince.get(key) ?? null }) };
  }

  /** The seal of a script's own scope stores, judged as a scope's store judges it. */
  sealsOf(ref: string, markerOf: (scopeId: string) => LoadMarker & { gone?: boolean }): { moveSeal: (scopeId: string, call: MoveSealCall) => Promise<MoveSealAnswer | 'unfenced'> } {
    return {
      moveSeal: async (scopeId, call) => {
        if (this.unsealed.has(ref)) return 'unfenced';
        const key = `${ref} ${scopeId}`;
        // A load ends what the store was held for.
        const now = markerOf(scopeId);
        const marker = this.marked(ref, scopeId, now);
        const held = this.#seals.get(key);
        const judged = judgeMoveSeal(held && held.loadStamp === marker.loadStamp ? held.seal : null, marker, call, Date.now());
        if ('refused' in judged) return judged;
        if (judged.opened) this.#awaits.delete(key);
        this.#seals.set(key, { seal: judged.seal, loadStamp: marker.loadStamp });
        this.marked(ref, scopeId, now);
        return { done: true };
      },
    };
  }

  /** Every seal's time is over. */
  sealsRunOut(): void {
    this.#seals.clear();
  }

  /** The client's method, for a fake deployment of this script. */
  of(ref: string) {
    return {
      signInRecords: async <O extends SignInRecordsOp>(op: O, tenantId: string, scopeId: string, input: SignInRecordsCalls[O], opts?: { deadlineMs?: number }) => {
        this.calls.push(`${ref} ${op}`);
        if (opts?.deadlineMs) this.deadlines.push([op, opts.deadlineMs]);
        this.before?.(ref, op, scopeId);
        const app = this.without.get(ref);
        if (app) return signInRecordsAnswer(op, app());
        // Through JSON both ways, as the wire takes them.
        const said = await identityCarry(this.#storage(ref, tenantId), op as CarryOp, JSON.parse(JSON.stringify({ tenantId, scopeId, ...input })));
        this.after?.(ref, op);
        if (said.ok) return signInRecordsAnswer(op, Response.json(said.value));
        return signInRecordsAnswer(op, new Response(JSON.stringify({ status: 409, reason: said.reason, detail: said.detail }),
          { status: 409, headers: { 'content-type': 'application/problem+json' } }));
      },
    };
  }
}
