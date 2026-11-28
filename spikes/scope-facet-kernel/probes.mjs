// The probe sequence, shared by run-local.mjs and probe.mjs. `call(path, query, body)` reaches the
// supervisor; `hooks.rss()` (local only) reads the runtime's resident memory.
import { ulid } from '../../packages/kernel/dist/index.js';

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const range = (xs) => (xs.length ? [Math.min(...xs), Math.max(...xs)] : null);

export async function runProbes({ call, label, sharing = 6, hooks = {} }) {
  const out = { label, at: new Date().toISOString(), checks: [], figures: {} };
  const check = (name, ok, detail) => { out.checks.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); };
  const release = `rel-${ulid().toLowerCase()}`;
  const release2 = `rel-${ulid().toLowerCase()}`;
  const t1 = ulid(), t2 = ulid();
  const s1 = ulid();
  const q = (tenant, scope, rel = release, extra = {}) => ({ tenant, scope, release: rel, ...extra });
  const timed = async (f) => { const t = performance.now(); const v = await f(); return { rtt: Math.round(performance.now() - t), v }; };

  const rss0 = hooks.rss ? await hooks.rss() : null;
  // 1. First call on a fresh loader id: load the isolate, construct the scope, migrate, seat the owner.
  const prov = await timed(() => call('/provision', q(t1, s1)));
  check('[cold] provision on a fresh (release, tenant, app) id answers', prov.v.ms !== undefined, { supervisorMs: prov.v.ms, rttMs: prov.rtt, loads: prov.v.loads });
  out.figures.coldProvisionMs = prov.v.ms;
  const first = await timed(() => call('/invoke', q(t1, s1, release, { op: 'todo/join' }), { displayName: 'Owner' }));
  await call('/invoke', q(t1, s1, release, { op: 'todo/create-list' }), { name: 'first' });
  check('[cold] first operation after provision answers', first.v.value !== undefined, { supervisorMs: first.v.ms, rttMs: first.rtt, value: first.v.value });
  out.figures.firstInvokeMs = first.v.ms;

  // 2. Warm calls.
  const warm = await call('/warm', q(t1, s1, release, { n: 20 }));
  check('[warm] 20 writes and 20 reads answer', warm.writes?.length === 20, { writesMedian: median(warm.writes), writesRange: range(warm.writes), readsMedian: median(warm.reads), readsRange: range(warm.reads) });
  out.figures.warmWriteMedianMs = median(warm.writes);
  out.figures.warmReadMedianMs = median(warm.reads);

  // 3. The facet's isolate facts.
  const p1 = await call('/probe', q(t1, s1));
  check('[env] the facet env holds only the plain value the supervisor passed', JSON.stringify(p1.envKeys) === JSON.stringify(['SUBSTRAT_VERSION_ID']), p1.envKeys);
  check('[network] fetch() throws in the facet', typeof p1.fetchThrows === 'string', p1.fetchThrows);
  out.figures.memoryUsage = p1.memory;
  console.log(`  memory as process.memoryUsage() reads it in the facet: ${JSON.stringify(p1.memory)}`);
  const p1b = await call('/probe', q(t1, s1));
  check('[isolate] one object, one id, called twice: one isolate', p1.isolate === p1b.isolate, [p1.isolate, p1b.isolate]);

  // 4. Cold start on an existing scope: a new release id (a rollout, or an isolate the runtime dropped).
  const roll = await timed(() => call('/invoke', q(t1, s1, release2, { op: 'todo/my-lists' }), {}));
  const lists = roll.v.value?.items ?? roll.v.value?.lists ?? roll.v.value;
  const p2 = await call('/probe', q(t1, s1, release2));
  check('[cold] first operation on an existing scope under a new release id answers, its rows kept', roll.v.value !== undefined && p2.todoListRows === p1.todoListRows && p1.todoListRows === 21, { supervisorMs: roll.v.ms, rttMs: roll.rtt, rowsBefore: p1.todoListRows, rowsAfter: p2.todoListRows });
  out.figures.coldExistingScopeMs = roll.v.ms;
  check('[isolate] a new release id gives a new isolate', p2.isolate !== p1.isolate, [p1.isolate, p2.isolate]);

  // 5. Several scopes of ONE tenant: their objects share the (release, tenant, app) id. Do they share an isolate?
  const shared = [p1.isolate];
  const provMs = [];
  for (let i = 1; i < sharing; i += 1) {
    const s = ulid();
    const pr = await call('/provision', q(t1, s));
    provMs.push(pr.ms);
    shared.push((await call('/probe', q(t1, s))).isolate);
  }
  const distinct = new Set(shared).size;
  out.figures.sameIdObjects = sharing;
  out.figures.sameIdDistinctIsolates = distinct;
  out.figures.sameIdLaterProvisionMs = provMs;
  console.log(`  ${sharing} objects (scopes of one tenant) under one id reached ${distinct} isolate(s); later provisions ${JSON.stringify(provMs)} ms`);
  check('[isolate] objects under one id ever share an isolate (observed, not required)', distinct < sharing, { objects: sharing, isolates: distinct });

  // 6. Another tenant never shares with the first.
  const s2 = ulid();
  await call('/provision', q(t2, s2));
  const other = (await call('/probe', q(t2, s2))).isolate;
  check('[isolate] another tenant\'s scope reaches an isolate of its own', !shared.includes(other), { other, firstTenant: [...new Set(shared)] });

  // 7. Parent and facet: is the supervisor free while its facet computes?
  const conc = await call('/concurrency', q(t1, s1, release2, { ms: 300 }));
  check('[concurrency] its own supervisor answered while its facet spun (observed)', conc.pingDoneMs < conc.spinDoneMs, conc);
  check('[concurrency] another object answered while this facet spun (control: the runtime is not one thread)', conc.otherDoneMs < conc.spinDoneMs, conc);
  out.figures.concurrency = conc;

  if (hooks.rss) {
    // 8. Resident memory per loaded isolate (local only): load N more tenants' ids, read RSS again.
    const n = 10;
    const before = await hooks.rss();
    for (let i = 0; i < n; i += 1) {
      const t = ulid(), s = ulid();
      await call('/provision', q(t, s));
    }
    const after = await hooks.rss();
    // Control: the same number of new objects under an id already loaded (one tenant's scopes).
    for (let i = 0; i < n; i += 1) await call('/provision', q(t1, ulid()));
    const afterSame = await hooks.rss();
    const r1 = (x) => Math.round(x * 10) / 10;
    out.figures.rssMB = { start: rss0, beforeN: before, afterNewIds: after, afterSameId: afterSame, perNewIdMB: r1((after - before) / n), perObjectSameIdMB: r1((afterSame - after) / n), n };
    console.log(`  workerd RSS ${before} -> ${after} MB over ${n} new ids (${out.figures.rssMB.perNewIdMB} MB each), -> ${afterSame} MB over ${n} more objects on a loaded id (${out.figures.rssMB.perObjectSameIdMB} MB each)`);
  }
  const ids = new Set([`${release}:${t1}`, `${release2}:${t1}`, `${release}:${t2}`]);
  const isolates = new Set([...shared, p2.isolate, other]);
  out.figures.loaderIdsThisRun = ids.size + (hooks.rss ? 10 : 0);
  out.figures.distinctIsolatesObserved = isolates.size;
  out.passed = out.checks.filter((c) => c.ok).length;
  out.total = out.checks.length;
  return out;
}
