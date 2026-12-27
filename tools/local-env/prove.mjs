/**
 * `local-env prove`: what the environment shows, as a script that exits non-zero on the first thing it
 * cannot show. It drives the running environment from outside, over loopback, the way a person and the
 * platform would: the public port with a session from the local issuer, and the node's own
 * `/internal/*` with the platform secret (never printed).
 *
 *   1. sign in at the issuer as a named person and call operations as them, while the scope is a facet
 *   2. move the scope out of its facet (an ordinary scope), into the facet and back, under constant writes
 *   3. with `start --cluster`: stop one node (planned, then kill -9) under writes, and count what was
 *      acknowledged against what is stored
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG } from './config.mjs';
import { PERSON_OF } from './apps.mjs';

const TENANT = '01JZ00000000000000000DEV01';
const SCOPE = '01JZ00000000000000000DEV02';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const secret = () => JSON.parse(readFileSync(join(CONFIG.home, 'owner.json'), 'utf8')).secret;

function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) throw new Error(`failed: ${name}`);
}
function skip(name, why) {
  results.push({ name, ok: true, skipped: true });
  console.log(`SKIP  ${name}  (${why})`);
}

/** A cookie jar over fetch: manual redirects, so each hop of the sign-in is seen. */
function client() {
  const jar = new Map();
  const take = (res) => {
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i);
      const value = pair.slice(i + 1);
      if (/;\s*Max-Age=0/i.test(c) || value === '') jar.delete(name);
      else jar.set(name, value);
    }
  };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const call = async (url, init = {}) => {
    const res = await fetch(url, { redirect: 'manual', ...init, headers: { ...(jar.size ? { cookie: cookie() } : {}), ...(init.headers ?? {}) } });
    take(res);
    return res;
  };
  return { call, jar };
}

/** The sign-in a browser makes: the app's door, the issuer's picker (the person's link), the callback. */
async function signIn(base, sub) {
  const c = client();
  const door = await c.call(`${base}/api/auth/login?returnTo=%2F`);
  if (door.status !== 302) throw new Error(`the sign-in door answered ${door.status}`);
  const authorize = new URL(door.headers.get('location'));
  authorize.searchParams.set('sub', sub);
  const picked = await c.call(authorize.href);
  if (picked.status !== 302) throw new Error(`the issuer answered ${picked.status} to the pick of ${sub}`);
  const back = new URL(picked.headers.get('location'));
  if (back.origin !== new URL(base).origin) back.host = new URL(base).host;
  const done = await c.call(back.href);
  if (done.status !== 302 && done.status !== 200) throw new Error(`the callback answered ${done.status}`);
  return c;
}

const internal = (path, init = {}) =>
  fetch(`http://127.0.0.1:${CONFIG.nodes.a.inner}${path}`, { ...init, headers: { 'x-substrat-platform': secret(), 'content-type': 'application/json', ...(init.headers ?? {}) } });

async function scopeClass() {
  const r = await internal(`/internal/facet-move?scopeId=${SCOPE}`);
  return (await r.json()).class;
}

/** Every item of a list, by following the page links. */
async function itemsOf(c, base, listId) {
  const ids = new Set();
  let url = `${base}/api/lists/${listId}/items?limit=200`;
  while (url) {
    const res = await c.call(url);
    if (!res.ok) throw new Error(`reading the list answered ${res.status}`);
    for (const row of await res.json()) ids.add(row.id);
    const next = /<([^>]+)>\s*;\s*rel="?next"?/.exec(res.headers.get('link') ?? '');
    url = next ? new URL(next[1], base).href : null;
  }
  return ids;
}

/**
 * Constant writes: one signed-in person adding items to one list, a few at a time, through the given
 * addresses (the first that answers). `acked` is what the app answered 2xx with an id; a write that got
 * no answer is not counted, and may or may not be stored.
 */
function writer(c, bases, listId, tag) {
  const acked = new Set();
  const errors = new Map();
  let attempts = 0;
  let running = true;
  let lastAck = Date.now();
  let maxGap = 0;
  const lane = async (lane) => {
    for (let n = 0; running; n += 1) {
      attempts += 1;
      for (const base of bases) {
        try {
          const res = await c.call(`${base}/api/lists/${listId}/items`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: `${tag}-${lane}-${n}` }),
            signal: AbortSignal.timeout(8000),
          });
          if (res.ok) {
            acked.add((await res.json()).id);
            const now = Date.now();
            maxGap = Math.max(maxGap, now - lastAck);
            lastAck = now;
            break;
          }
          errors.set(res.status, (errors.get(res.status) ?? 0) + 1);
        } catch (e) {
          errors.set(String(e.name), (errors.get(String(e.name)) ?? 0) + 1);
        }
      }
      await sleep(20);
    }
  };
  const lanes = [lane(0), lane(1), lane(2)];
  return {
    acked,
    async stop() {
      running = false;
      await Promise.allSettled(lanes);
      maxGap = Math.max(maxGap, Date.now() - lastAck); // an outage that runs to the end counts
      return { acked, attempts, errors: Object.fromEntries(errors), maxGapMs: maxGap };
    },
  };
}

async function untilClass(want, ms = 90_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if ((await scopeClass()) === want) return true;
    await sleep(500);
  }
  return false;
}

function tablesOf(file) {
  const r = spawnSync('sqlite3', ['-readonly', file, "SELECT name FROM sqlite_master WHERE type='table'"], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : null;
}

export async function prove() {
  const a = `http://127.0.0.1:${CONFIG.nodes.a.public}`;
  const b = `http://127.0.0.1:${CONFIG.nodes.b.public}`;
  const state = JSON.parse(readFileSync(join(CONFIG.home, 'state.json'), 'utf8') || '{}');
  if (!state.ready) throw new Error('the environment is not running: `local-env start` first');
  const clustered = state.nodes?.a?.cluster === true;
  const apps = JSON.parse(readFileSync(join(CONFIG.home, 'control.json'), 'utf8')).apps ?? [];
  if (apps.length > 0) return proveApps(apps);

  // 1. Sign in as a person and call operations as them, the scope a facet.
  if ((await scopeClass()) !== 'supervised') {
    await internal('/internal/facet-move', { method: 'POST', body: JSON.stringify({ scopeId: SCOPE }) });
    check('scope starts in its facet', await untilClass('supervised'));
  }
  const anon = await fetch(`${a}/api/lists`);
  check('no session, no answer', anon.status === 401, `status ${anon.status}`);
  const ada = await signIn(a, 'dev|ada');
  const me = await ada.call(`${a}/api/me`);
  const who = me.ok ? await me.json() : {};
  check('signed in through the local issuer', me.ok, JSON.stringify(who).slice(0, 80));
  const made = await ada.call(`${a}/api/lists`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'proof' }) });
  const list = made.ok ? await made.json() : null;
  check('operation as that person (create list)', made.ok && list?.id !== undefined, `status ${made.status}`);
  const back = await ada.call(`${a}/api/lists/${list.id}`);
  check('the person reads it back', back.ok && (await back.json()).id === list.id);
  check('the scope is served by the supervisor', (await scopeClass()) === 'supervised');
  if (!clustered) {
    // The facet's own database, on this node's disk: Todo's rows are in it and not in the object form's.
    const root = join(CONFIG.home, 'nodes', 'a');
    const sup = join(root, 'substrat-local-SupervisedScopeDO');
    const facetDb = readdirSync(sup).find((f) => /\.1\.sqlite$/.test(f));
    const inFacet = facetDb ? tablesOf(join(sup, facetDb)) : null;
    check("Todo's tables are in the facet's own database", inFacet?.includes('todo_lists') === true);
    const objectDir = join(root, 'substrat-local-ScopeDO');
    const objectTables = existsSync(objectDir) ? readdirSync(objectDir).filter((f) => /^[0-9a-f]{64}\.sqlite$/.test(f)).flatMap((f) => tablesOf(join(objectDir, f)) ?? []) : [];
    check("and in no object-form database", !objectTables.includes('todo_lists'));
  }
  const bjorn = await signIn(a, 'dev|bjorn');
  const bl = await bjorn.call(`${a}/api/lists/${list.id}`);
  check("another person is refused Ada's list", bl.status === 403 || bl.status === 404, `status ${bl.status}`);

  if (clustered) {
    skip('move into a facet and back', 'run it without --cluster: a move copies between two classes of one node');
    return failover(ada, a, b);
  }

  // 2. An ordinary scope into a facet and back, under constant writes.
  const rollback = async () => {
    // The platform retries a rollback that found the scope busy; so does this, and says what it saw.
    const seen = [];
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      const r = await internal('/internal/facet-rollback', { method: 'POST', body: JSON.stringify({ scopeId: SCOPE, tenantId: TENANT }) });
      if (r.status === 200) {
        if (seen.length) console.log(`      rollback took ${attempt} attempts; earlier answers: ${seen.join(' | ')}`);
        return 200;
      }
      seen.push(`${r.status} ${(await r.text()).slice(0, 160)}`);
      await sleep(1000);
    }
    console.log(`      rollback answers: ${seen.join(' | ')}`);
    return 0;
  };
  check('the scope is made ordinary (rolled back to its object)', (await rollback()) === 200 && (await scopeClass()) === 'object');
  const l2 = await (await ada.call(`${a}/api/lists`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'moves' }) })).json();

  const everAcked = new Set(); // every write acknowledged in either move, checked again at the end
  let w = writer(ada, [a], l2.id, 'in');
  await sleep(1500);
  const reg = await internal('/internal/facet-move', { method: 'POST', body: JSON.stringify({ scopeId: SCOPE }) });
  check('move into the facet registered', reg.ok, JSON.stringify(await reg.json()));
  check('the scope moved into its facet', await untilClass('supervised'));
  await sleep(1500);
  let out = await w.stop();
  for (const id of out.acked) everAcked.add(id);
  let stored = await itemsOf(ada, a, l2.id);
  let lost = [...out.acked].filter((id) => !stored.has(id));
  check('move in: every acknowledged write is stored', out.acked.size > 20 && lost.length === 0, `${out.acked.size} acknowledged, ${stored.size} stored, ${lost.length} lost, longest gap ${out.maxGapMs} ms, refused ${JSON.stringify(out.errors)}`);

  w = writer(ada, [a], l2.id, 'back');
  await sleep(1500);
  check('rollback under writes answered', (await rollback()) === 200);
  check('the scope is an ordinary one again', (await scopeClass()) === 'object');
  await sleep(1500);
  out = await w.stop();
  for (const id of out.acked) everAcked.add(id);
  stored = await itemsOf(ada, a, l2.id);
  lost = [...everAcked].filter((id) => !stored.has(id));
  check('move back: every acknowledged write is stored', out.acked.size > 20 && lost.length === 0, `${out.acked.size} acknowledged, ${stored.size} stored, ${lost.length} lost, longest gap ${out.maxGapMs} ms, refused ${JSON.stringify(out.errors)}`);

  skip('stop a node under writes', 'needs `local-env start --cluster` and a bucket');
  console.log(`\n${results.filter((r) => r.ok && !r.skipped).length} passed, ${results.filter((r) => r.skipped).length} skipped`);
}

/** Two nodes on one bucket: a planned stop, then a kill -9, under writes. */
async function failover(ada, a, b) {
  const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('./local-env.mjs', import.meta.url)), ...args], { encoding: 'utf8' });
  const l = await (await ada.call(`${a}/api/lists`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'failover' }) })).json();
  const bases = [a, b];
  const everAcked = new Set(); // across rounds: nothing acknowledged in an earlier one may go missing in a later one
  const upNodes = () => JSON.parse(readFileSync(join(CONFIG.home, 'state.json'), 'utf8')).nodes;
  const waitUp = async (name) => {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const n = upNodes()[name];
      if (n?.pid) {
        try {
          const r = await fetch(`http://127.0.0.1:${CONFIG.nodes[name].public}/api/auth/login`, { redirect: 'manual', signal: AbortSignal.timeout(3000) });
          if (r.status === 302) return true;
        } catch {
          // not yet
        }
      }
      await sleep(500);
    }
    return false;
  };
  const round = async (name, verb) => {
    const w = writer(ada, bases, l.id, verb);
    await sleep(2000);
    const before = upNodes()[name]?.pid;
    const cmd = run('node', name, verb);
    check(`${verb} of node ${name} was carried out`, cmd.status === 0 && before !== undefined && /sent to/.test(cmd.stdout), (cmd.stdout + cmd.stderr).trim());
    let gone = false;
    for (let i = 0; i < 30 && !gone; i += 1) {
      await sleep(500);
      gone = upNodes()[name]?.pid === undefined;
    }
    check(`node ${name} went down`, gone);
    await sleep(45_000);
    const out = await w.stop();
    for (const id of out.acked) everAcked.add(id);
    const stored = await itemsOf(ada, bases[name === 'a' ? 1 : 0], l.id);
    const lost = [...everAcked].filter((id) => !stored.has(id));
    check(`${verb === 'kill' ? 'kill -9' : 'planned stop'} of node ${name}: every acknowledged write is stored`, out.acked.size > 20 && lost.length === 0,
      `${out.acked.size} acknowledged, ${stored.size} stored, ${lost.length} lost, longest gap ${out.maxGapMs} ms`);
    check(`writes went on after it`, out.maxGapMs < 40_000, `longest gap ${out.maxGapMs} ms`);
    run('node', name, 'start');
    check(`node ${name} rejoined`, await waitUp(name));
  };
  await round('a', 'stop');
  await round('b', 'kill');
  await round('a', 'kill');
  console.log(`\n${results.filter((r) => r.ok && !r.skipped).length} passed, ${results.filter((r) => r.skipped).length} skipped`);
}

/** `start --apps`: each app at its own name behind the platform's router, signed in at the local issuer. */
async function proveApps(apps) {
  const at = (host, path = '') => `http://${host}:${CONFIG.routerPort}${path}`;
  const nodeOf = (i) => (i === 0 ? 'a' : 'b');
  for (const [i, app] of apps.entries()) {
    const base = at(`${app}.localhost`);
    const anon = await fetch(`${base}/api/me`);
    check(`${app}.localhost answers through the router`, anon.ok && (await anon.json()).status !== undefined, `status ${anon.status}`);
    const person = await signIn(base, PERSON_OF[app]);
    const me = await person.call(`${base}/api/me`);
    const who = me.ok ? await me.json() : {};
    check(`${app}: signed in through the local issuer as ${PERSON_OF[app]}`, me.ok && who.status !== 'needs-setup', JSON.stringify(who).slice(0, 80));
    if (app === 'todo') {
      const made = await person.call(`${base}/api/lists`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'through the router' }) });
      const list = made.ok ? await made.json() : null;
      check('todo: an operation as that person (create list), read back', made.ok && (await (await person.call(`${base}/api/lists/${list.id}`)).json()).id === list.id, `status ${made.status}`);
    }
    // A request that skips the router carries no signature, and the app refuses what it did not get signed.
    const forged = await fetch(`http://127.0.0.1:${CONFIG.nodes[nodeOf(i)].inner}/api/me`, { headers: { 'x-substrat-tenant': '01JZ00000000000000000DEV01', 'x-substrat-scope': '01JZ00000000000000000DEV02', 'x-substrat-surface': 'app' } });
    check(`${app}: a forged route header with no signature is refused`, forged.status === 400, `status ${forged.status}`);
  }
  for (const host of ['nope.localhost', '127.0.0.1']) {
    const r = await fetch(at(host, '/'));
    check(`${host} has no route`, r.status === 404, `status ${r.status}`);
  }
  const v6 = await fetch(`http://[::1]:${CONFIG.routerPort}/`);
  check('the router answers on [::1] as on 127.0.0.1', v6.status === 404, `status ${v6.status}`);
  console.log(`\n${results.filter((r) => r.ok && !r.skipped).length} passed`);
}
