import { DurableObject } from 'cloudflare:workers';

/**
 * Segments (broker RFC §5.1–5.2, Track C): can a read wait outside the scope's queue and keep
 * K-6's guarantees? One script, run in local workerd through miniflare:
 *
 * - `ScopeDO` runs every operation the way `packages/adapter-cloudflare/src/scope-do.ts` does: on a
 *   per-scope `OperationQueue` (copied from `serialization.ts`), inside
 *   `ctx.storage.transaction(async …)`. A segment is exactly one such queued transaction.
 * - `RemoteDO` stands for another app or an outside service. A call can be HELD until the driver
 *   releases it, so every ordering below comes from a handshake, never from a timer.
 * - The default `fetch` is the driver: it runs the checks inside workerd and answers JSON.
 */

/** Copied from `packages/adapter-cloudflare/src/serialization.ts`. */
class OperationQueue {
  tail = Promise.resolve();
  enqueue(op) {
    const result = this.tail.then(op);
    this.tail = result.catch(() => undefined);
    return result;
  }
}

class Refused extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const tick = (ms = 2) => new Promise((r) => setTimeout(r, ms));

export class RemoteDO extends DurableObject {
  waiting = new Map();
  served = 0;

  async answer({ key, holdId, delayMs }) {
    this.served++;
    if (holdId) await new Promise((r) => this.waiting.set(holdId, r));
    if (delayMs) await tick(delayMs);
    return { key, remote: `R(${key})` };
  }
  held() {
    return [...this.waiting.keys()];
  }
  release(holdId) {
    const r = this.waiting.get(holdId);
    this.waiting.delete(holdId);
    r?.();
    return Boolean(r);
  }
  servedCount() {
    return this.served;
  }
}

export class ScopeDO extends DurableObject {
  queue = new OperationQueue();

  constructor(ctx, env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v INTEGER NOT NULL)');
    sql.exec('CREATE TABLE IF NOT EXISTS grants (principal TEXT PRIMARY KEY)');
    sql.exec("INSERT OR IGNORE INTO grants VALUES ('alice')");
    for (const k of ['x', 'y', 'n', 'a', 'b']) sql.exec('INSERT OR IGNORE INTO kv VALUES (?, 0)', k);
  }

  // ── The kernel's two primitives ──────────────────────────────────────────────────────

  /** One segment: a queued transaction, the production shape of a whole operation today. */
  segment(fn) {
    return this.queue.enqueue(() => this.ctx.storage.transaction(async () => fn()));
  }

  /** The scope's revision: SQLite's per-connection count of rows changed. */
  rev() {
    return this.ctx.storage.sql.exec('SELECT total_changes() AS n').one().n;
  }

  get(k) {
    return this.ctx.storage.sql.exec('SELECT v FROM kv WHERE k = ?', k).one().v;
  }
  set(k, v) {
    this.ctx.storage.sql.exec('UPDATE kv SET v = ? WHERE k = ?', v, k);
  }
  check(principal) {
    const row = this.ctx.storage.sql.exec('SELECT 1 FROM grants WHERE principal = ?', principal).toArray();
    if (row.length === 0) throw new Refused(403, 'forbidden');
  }
  remote() {
    return this.env.REMOTE.get(this.env.REMOTE.idFromName(this.ctx.id.name ?? 'remote'));
  }

  // ── Writes: whole operations, as today ───────────────────────────────────────────────

  /** x and y move together in one operation, with a non-storage await between them. */
  setXY(n) {
    return this.segment(async () => {
      this.set('x', n);
      await tick();
      this.set('y', n);
      return { n };
    });
  }
  setY(n) {
    return this.segment(() => (this.set('y', n), { n }));
  }
  /** The K-6 contract test's shape: read, await, write. Loses updates without serialization. */
  slowIncrement() {
    return this.segment(async () => {
      const n = this.get('n');
      await tick();
      this.set('n', n + 1);
      return n + 1;
    });
  }
  /** a and b move together; the operation throws half of the time after moving a. */
  pairBump(fail) {
    return this.segment(async () => {
      this.set('a', this.get('a') + 1);
      await tick();
      if (fail) throw new Error('pair-bump failed after its first write');
      this.set('b', this.get('b') + 1);
      return null;
    });
  }
  revoke(principal) {
    return this.segment(() => {
      this.ctx.storage.sql.exec('DELETE FROM grants WHERE principal = ?', principal);
      return null;
    });
  }
  kvPut() {
    return this.segment(async () => {
      await this.ctx.storage.put('k', Math.random());
      return null;
    });
  }
  rolledBack() {
    return this.segment(() => {
      this.set('x', 999);
      throw new Error('roll me back');
    });
  }
  state() {
    return this.segment(() => ({ x: this.get('x'), y: this.get('y'), n: this.get('n'), a: this.get('a'), b: this.get('b') }));
  }
  /** The revision before and after `op`, read in its own segments. */
  async revAround(op, ...args) {
    const before = await this.segment(() => this.rev());
    await this[op](...args).catch(() => undefined);
    const after = await this.segment(() => this.rev());
    return { before, after, moved: after !== before };
  }

  // ── Reads ────────────────────────────────────────────────────────────────────────────

  /** Today: the remote is awaited inside the read's queue slot and its transaction. */
  async readWhole({ principal, holdId, delayMs }) {
    return this.answer(() =>
      this.segment(async () => {
        this.check(principal);
        const x = this.get('x');
        const y = this.get('y');
        const r = await this.remote().answer({ key: `for-${x}`, holdId, delayMs });
        return { x, y, remote: r.remote };
      }),
    );
  }

  /** RFC §5.2 "local, then outward": one local segment, then the wait outside the queue. */
  async readLocalThenOutward({ principal, holdId, delayMs }) {
    return this.answer(async () => {
      const local = await this.segment(() => {
        this.check(principal);
        return { x: this.get('x'), y: this.get('y'), a: this.get('a'), b: this.get('b') };
      });
      const r = await this.remote().answer({ key: `for-${local.x}`, holdId, delayMs });
      return { ...local, remote: r.remote };
    });
  }

  /**
   * RFC §5.2 "local, outward, local". Segment 1 checks, reads x and takes the revision; the
   * remote is asked about x outside the queue; segment 2 compares the revision and reads y. A
   * moved revision reruns the local parts, reusing cached remote answers, at most three times;
   * then all local parts run in one queue slot from the cache alone, or answer a retryable 409.
   * `revCheck: false` is the negative control: the same read with no comparison. `mergeMs` is
   * work done on the remote answer outside the queue before segment 2.
   */
  async readLocalOutwardLocal({ principal, holdIds = [], revCheck = true, mergeMs = 0 }) {
    return this.answer(async () => {
      const cache = new Map();
      const remote = this.remote();
      for (let attempt = 0; attempt <= 3; attempt++) {
        const s1 = await this.segment(() => {
          this.check(principal);
          return { x: this.get('x'), rev: this.rev() };
        });
        const key = `for-${s1.x}`;
        if (!cache.has(key)) cache.set(key, await remote.answer({ key, holdId: holdIds[attempt] }));
        // Work done on the answer outside the queue before segment 2 (a merge, a parse).
        if (mergeMs) await tick(mergeMs);
        const s2 = await this.segment(() => {
          if (revCheck && this.rev() !== s1.rev) return null;
          return { x: s1.x, y: this.get('y'), remote: cache.get(key).remote };
        });
        if (s2) return { ...s2, path: 'segments', attempts: attempt + 1 };
      }
      return this.segment(() => {
        this.check(principal);
        const x = this.get('x');
        const hit = cache.get(`for-${x}`);
        if (!hit) throw new Refused(409, 'retry: the remote answer the rerun needs is not cached');
        return { x, y: this.get('y'), remote: hit.remote, path: 'one-slot', attempts: 5 };
      });
    });
  }

  /**
   * A read that asks another scope (RFC §5.2's cycle): at depth 0 a local read; otherwise a local
   * read, then the peer's read at depth − 1. `whole` awaits the peer inside its queued
   * transaction, as an operation would today; `segments` awaits it after its local segment.
   */
  async readPeer({ mode, peer, depth }) {
    const me = this.ctx.id.name;
    const local = () => ({ scope: me, x: this.get('x') });
    if (depth === 0) return this.segment(local);
    const ask = () => this.env.SCOPE.get(this.env.SCOPE.idFromName(peer)).readPeer({ mode, peer: me, depth: depth - 1 });
    if (mode === 'whole') {
      return this.segment(async () => ({ ...local(), peer: await ask() }));
    }
    const mine = await this.segment(local);
    return { ...mine, peer: await ask() };
  }

  async answer(fn) {
    try {
      return { status: 200, body: await fn() };
    } catch (e) {
      if (e instanceof Refused) return { status: e.status, code: e.code };
      return { status: 500, code: String(e?.message ?? e) };
    }
  }
}

// ── The driver ─────────────────────────────────────────────────────────────────────────

const WINDOW_MS = 1000;
/** Whether `p` settles within the window. The window only bounds the run; no check is a latency threshold. */
async function within(p, ms = WINDOW_MS) {
  let timer;
  const t = new Promise((r) => (timer = setTimeout(() => r({ done: false }), ms)));
  const out = await Promise.race([p.then((value) => ({ done: true, value }), (error) => ({ done: true, error: String(error) })), t]);
  clearTimeout(timer);
  return out;
}

async function heldUntil(remote, ids) {
  for (let i = 0; i < 500; i++) {
    const held = await remote.held();
    if (ids.every((id) => held.includes(id))) return true;
    await tick(2);
  }
  throw new Error(`remote never held ${ids}`);
}

let runId = 0;
function fresh(env, label) {
  const name = `${label}-${Date.now()}-${runId++}`;
  return { scope: env.SCOPE.get(env.SCOPE.idFromName(name)), remote: env.REMOTE.get(env.REMOTE.idFromName(name)) };
}

const consistent = (b) => b.x === b.y && b.remote === `R(for-${b.x})`;

const CHECKS = {
  /** Baseline: today's whole-operation read holds every writer while its remote waits. */
  async 'whole-read-blocks-writers'(env) {
    const { scope, remote } = fresh(env, 'whole');
    const read = scope.readWhole({ principal: 'alice', holdId: 'h1' });
    await heldUntil(remote, ['h1']);
    const write = scope.setXY(1);
    const w = await within(write);
    await remote.release('h1');
    const r = await read;
    await write;
    return { pass: w.done === false, writeFinishedWhileHeld: w.done, read: r };
  },

  /** Local, then outward: writers run while the remote waits; the read answers one moment. */
  async 'segmented-read-lets-writers-through'(env) {
    const { scope, remote } = fresh(env, 'lo');
    await scope.setXY(1);
    const read = scope.readLocalThenOutward({ principal: 'alice', holdId: 'h1' });
    await heldUntil(remote, ['h1']);
    const w = await within(scope.setXY(2));
    const stateWhileHeld = await scope.state();
    await remote.release('h1');
    const r = await read;
    return {
      pass: w.done === true && r.status === 200 && r.body.x === 1 && consistent(r.body) && stateWhileHeld.x === 2,
      writeFinishedWhileHeld: w.done,
      read: r,
      stateWhileHeld,
    };
  },

  /**
   * K-6's own property with reads waiting outside the queue: five reads held, then ten slow
   * increments and twenty pair-bumps (half of them throwing) all at once.
   */
  async 'k6-holds-with-reads-waiting'(env) {
    const { scope, remote } = fresh(env, 'k6');
    const holds = ['r1', 'r2', 'r3', 'r4', 'r5'];
    const reads = holds.map((holdId) => scope.readLocalThenOutward({ principal: 'alice', holdId }));
    await heldUntil(remote, holds);
    const writes = Promise.all([
      ...Array.from({ length: 10 }, () => scope.slowIncrement()),
      ...Array.from({ length: 20 }, (_, i) => scope.pairBump(i % 2 === 1).catch(() => 'threw')),
    ]);
    const w = await within(writes);
    const s = await scope.state();
    const stillHeld = (await remote.held()).length;
    for (const h of holds) await remote.release(h);
    const rs = await Promise.all(reads);
    return {
      pass: w.done && s.n === 10 && s.a === 10 && s.b === 10 && stillHeld === 5 && rs.every((r) => r.status === 200 && r.body.a === r.body.b),
      writesFinishedWhileHeld: w.done,
      state: s,
      readsStillHeldWhenWritesDone: stillHeld,
      reads: rs.map((r) => r.body),
    };
  },

  /** What the revision is made of in a SQLite-backed Durable Object. */
  async 'revision-is-total-changes'(env) {
    const { scope } = fresh(env, 'rev');
    const facts = {
      pureRead: await scope.revAround('state'),
      sqlWrite: await scope.revAround('setY', 7),
      kvPut: await scope.revAround('kvPut'),
      rolledBackWrite: await scope.revAround('rolledBack'),
    };
    return { pass: !facts.pureRead.moved && facts.sqlWrite.moved, facts };
  },

  /** Local, outward, local: a write during the wait is seen, and the local parts rerun. */
  async 'lol-rerun-on-moved-revision'(env) {
    const { scope, remote } = fresh(env, 'lol');
    await scope.setXY(1);
    const read = scope.readLocalOutwardLocal({ principal: 'alice', holdIds: ['h1'] });
    await heldUntil(remote, ['h1']);
    const w = await within(scope.setXY(2));
    await remote.release('h1');
    const r = await read;
    return { pass: w.done && r.status === 200 && consistent(r.body) && r.body.attempts === 2, writeFinishedWhileHeld: w.done, read: r, remoteCalls: await remote.servedCount() };
  },

  /** Negative control: the same read with no revision comparison answers a torn result. */
  async 'lol-without-revision-tears'(env) {
    const { scope, remote } = fresh(env, 'torn');
    await scope.setXY(1);
    const read = scope.readLocalOutwardLocal({ principal: 'alice', holdIds: ['h1'], revCheck: false });
    await heldUntil(remote, ['h1']);
    await scope.setXY(2);
    await remote.release('h1');
    const r = await read;
    return { pass: r.status === 200 && !consistent(r.body), read: r };
  },

  /** A writer lands in every wait and moves the remote key each time: after three reruns, a retryable 409. */
  async 'lol-fallback-cache-miss-is-409'(env) {
    const { scope, remote } = fresh(env, 'miss');
    await scope.setXY(1);
    const ids = ['h1', 'h2', 'h3', 'h4'];
    const read = scope.readLocalOutwardLocal({ principal: 'alice', holdIds: ids });
    for (let i = 0; i < ids.length; i++) {
      await heldUntil(remote, [ids[i]]);
      await scope.setXY(10 + i);
      await remote.release(ids[i]);
    }
    const r = await read;
    return { pass: r.status === 409, read: r, remoteCalls: await remote.servedCount() };
  },

  /**
   * Observation: a writer keeps sending (one write a millisecond) while a rerun reads from the
   * cache. With no work between its segments, the rerun's two segments run back to back and the
   * first rerun answers. Passes on a consistent 200, whichever path.
   */
  async 'lol-cached-rerun-runs-back-to-back'(env) {
    const { scope, remote } = fresh(env, 'hit');
    await scope.setXY(1);
    const read = scope.readLocalOutwardLocal({ principal: 'alice', holdIds: ['h1'] });
    await heldUntil(remote, ['h1']);
    await scope.setY(5);
    // Attempts 2–4 hit the cache, so they never wait, and a writer lands between their two
    // segments only by being queued already. Keep one write always in flight (not awaited one by
    // one) so every attempt sees a moved revision and the read reaches the one-slot fallback.
    let stop = false;
    const sent = [];
    const churn = (async () => {
      let i = 0;
      while (!stop) {
        sent.push(scope.setY(100 + i++));
        await tick(1);
      }
    })();
    await remote.release('h1');
    const r = await read;
    stop = true;
    await churn;
    await Promise.all(sent);
    return { pass: r.status === 200 && r.body.remote === `R(for-${r.body.x})` && r.body.x === 1 && r.body.remote === `R(for-${r.body.x})`, read: r, remoteCalls: await remote.servedCount() };
  },

  /** The same writer, with 5 ms of merge work between the segments: every rerun sees a moved revision, and the one-slot fallback answers from the cache. */
  async 'lol-fallback-cache-hit-is-one-slot'(env) {
    const { scope, remote } = fresh(env, 'hit');
    await scope.setXY(1);
    const read = scope.readLocalOutwardLocal({ principal: 'alice', holdIds: ['h1'], mergeMs: 5 });
    await heldUntil(remote, ['h1']);
    await scope.setY(5);
    // Attempts 2–4 hit the cache, so they never wait, and a writer lands between their two
    // segments only by being queued already. Keep one write always in flight (not awaited one by
    // one) so every attempt sees a moved revision and the read reaches the one-slot fallback.
    let stop = false;
    const sent = [];
    const churn = (async () => {
      let i = 0;
      while (!stop) {
        sent.push(scope.setY(100 + i++));
        await tick(1);
      }
    })();
    await remote.release('h1');
    const r = await read;
    stop = true;
    await churn;
    await Promise.all(sent);
    return { pass: r.status === 200 && r.body.path === 'one-slot' && r.body.remote === `R(for-${r.body.x})`, read: r, remoteCalls: await remote.servedCount() };
  },

  /** A revoke during the wait: "local, then outward" answers as of segment 1; "local, outward, local" reruns and refuses. */
  async 'revoke-during-wait'(env) {
    const a = fresh(env, 'revoke-lo');
    const lo = a.scope.readLocalThenOutward({ principal: 'alice', holdId: 'h1' });
    await heldUntil(a.remote, ['h1']);
    await a.scope.revoke('alice');
    await a.remote.release('h1');
    const loR = await lo;

    const b = fresh(env, 'revoke-lol');
    const lol = b.scope.readLocalOutwardLocal({ principal: 'alice', holdIds: ['h1'] });
    await heldUntil(b.remote, ['h1']);
    await b.scope.revoke('alice');
    await b.remote.release('h1');
    const lolR = await lol;
    return { pass: loR.status === 200 && lolR.status === 403, localThenOutward: loR, localOutwardLocal: lolR };
  },

  /** A read cycle across two scopes: A asks B, whose read asks A. Whole operations deadlock; segments answer. */
  async 'read-cycle-across-scopes'(env) {
    const out = {};
    for (const mode of ['whole', 'segments']) {
      const a = `cycle-${mode}-a-${Date.now()}`;
      const b = `cycle-${mode}-b-${Date.now()}`;
      const r = await within(env.SCOPE.get(env.SCOPE.idFromName(a)).readPeer({ mode, peer: b, depth: 2 }));
      out[mode] = r.done ? { answered: true, value: r.value } : { answered: false };
    }
    return { pass: out.whole.answered === false && out.segments.answered === true, ...out };
  },

  /** Illustration only, not a check: 4 reads whose remote takes 300 ms, and 20 writes sent with them. */
  async 'writers-time-illustration'(env) {
    const out = {};
    for (const mode of ['readWhole', 'readLocalThenOutward']) {
      const { scope } = fresh(env, `time-${mode}`);
      const t0 = Date.now();
      const reads = Array.from({ length: 4 }, () => scope[mode]({ principal: 'alice', delayMs: 300 }));
      const writes = Promise.all(Array.from({ length: 20 }, (_, i) => scope.setXY(i)));
      await writes;
      const writesMs = Date.now() - t0;
      await Promise.all(reads);
      out[mode] = { writesMs, allMs: Date.now() - t0 };
    }
    return { pass: true, illustration: out };
  },
};

export default {
  async fetch(request, env) {
    const only = new URL(request.url).searchParams.get('check');
    const results = {};
    for (const [name, check] of Object.entries(CHECKS)) {
      if (only && only !== name) continue;
      try {
        results[name] = await check(env);
      } catch (e) {
        results[name] = { pass: false, error: String(e?.stack ?? e) };
      }
    }
    return Response.json(results);
  },
};
