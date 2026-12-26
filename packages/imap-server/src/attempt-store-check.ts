import type { AttemptChange, AttemptRow, AttemptStore } from './login-limit.js';

/**
 * Holds an app's `AttemptStore` to its contract, so a careless one fails here rather than letting
 * attempts through: one row per change and in order, decay that a clock running behind never
 * reverses, the clamp to 0 and the ceiling, `reset`, the known mark, holds and their expiry, rows
 * gone once they expire, and atomicity under parallel calls. `make` is called once per property with
 * a fresh, empty store. Throws an Error naming the first property that does not hold.
 */
export async function checkAttemptStore(make: () => AttemptStore | Promise<AttemptStore>): Promise<void> {
  const T = 1_000_000;
  const D = 1_000;
  const c = (key: string, extra: Partial<AttemptChange> = {}): AttemptChange => ({ key, add: 0, decayMs: D, ceiling: 10, create: true, ...extra });
  const fail = (what: string, got: unknown): never => {
    throw new Error(`attempt store: ${what} (got ${JSON.stringify(got)})`);
  };
  const score = (row: AttemptRow | null | undefined) => (row ? row.score : null);

  {
    const s = await make();
    const rows = await s.add([c('a', { add: 1 }), c('b', { add: 2 }), c('c', { add: 3, create: false })], T);
    if (!Array.isArray(rows) || rows.length !== 3) fail('one row per change', rows);
    if (score(rows[0]) !== 1 || score(rows[1]) !== 2 || rows[2] !== null) fail('rows in the order of the changes, null for an absent key not made', rows);
  }
  {
    const s = await make();
    await s.add([c('a', { add: 4 })], T);
    const later = score((await s.add([c('a')], T + D))[0]);
    if (later !== 3) fail('decay of one per decayMs', later);
    const behind = score((await s.add([c('a')], T - 10 * D))[0]);
    if (behind === null || behind > 4) fail('a clock behind the row never raises its score', behind);
  }
  {
    const s = await make();
    const high = score((await s.add([c('a', { add: 100 })], T))[0]);
    if (high !== 10) fail('a score held at its ceiling', high);
    const reset = score((await s.add([c('a', { reset: true, add: 1 })], T))[0]);
    if (reset !== 1) fail('reset before add', reset);
    const low = score((await s.add([c('a', { add: -5 })], T))[0]);
    if (low !== 0) fail('a score never below 0', low);
  }
  {
    const s = await make();
    await s.add([c('a', { add: 2 })], T);
    const gone = (await s.add([c('a', { create: false })], T + 2 * D))[0];
    if (gone !== null) fail('a row gone once its score has decayed', gone);
  }
  {
    const s = await make();
    const marked = (await s.add([c('a', { markMs: 5 * D })], T))[0];
    if (!marked?.known) fail('a known mark', marked);
    const still = (await s.add([c('a', { create: false })], T + 4 * D))[0];
    if (!still?.known || still.score !== 0) fail('a mark that outlives a score of 0', still);
    const over = (await s.add([c('a', { create: false })], T + 5 * D))[0];
    if (over !== null) fail('a mark that runs out', over);
  }
  {
    const s = await make();
    const hold = (id: string) => c('a', { hold: { id, ttlMs: 2 * D, max: 2, atMost: 9 } });
    const first = await s.add([hold('1'), hold('2'), hold('3')], T);
    const got = first.map((r) => `${r?.held}/${r?.holds}`);
    if (got.join() !== 'true/1,true/2,false/2') fail('at most `max` holds, each answering how many are held', got);
    const again = (await s.add([c('a', { release: '1' }), hold('4')], T))[1];
    if (!again?.held) fail('a released hold makes room', again);
    const expired = (await s.add([hold('5')], T + 2 * D))[0];
    if (!expired?.held) fail('holds that expire make room', expired);
    const none = (await s.add([c('a', { add: 1 })], T))[0];
    if (none?.held !== false) fail('held is false when no hold was asked', none);
  }
  {
    const s = await make();
    const room = (id: string) => c('r', { hold: { id, ttlMs: D, max: 5, atMost: 2 } });
    await s.add([c('r', { add: 2 })], T);
    const got = (await s.add([room('1'), room('2')], T)).map((r) => `${r?.held}/${r?.holds}`);
    if (got.join() !== 'true/1,false/1') fail('a hold granted only while the score and the holds leave room', got);
    const none = (await s.add([c('n', { hold: { id: 'x', ttlMs: D, max: 5, atMost: -1 } })], T))[0];
    const after = (await s.add([c('n', { create: false })], T))[0];
    if (none !== null || after !== null) fail('a hold not granted makes no row', [none, after]);
  }
  {
    const s = await make();
    const rows = await Promise.all(Array.from({ length: 50 }, () => s.add([c('a', { add: 1, ceiling: 100 })], T)));
    const scores = rows.map((r) => score(r[0])).sort((x, y) => (x ?? 0) - (y ?? 0));
    if (scores.join() !== Array.from({ length: 50 }, (_, i) => i + 1).join()) fail('each change applied atomically under parallel calls', scores);
    const holds = await Promise.all(Array.from({ length: 10 }, (_, i) => s.add([c('h', { hold: { id: String(i), ttlMs: D, max: 3, atMost: 9 } })], T)));
    const granted = holds.filter((r) => r[0]?.held).length;
    if (granted !== 3) fail('holds granted atomically under parallel calls', granted);
  }
}
