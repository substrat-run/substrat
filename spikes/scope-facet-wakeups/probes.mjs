// The probe sequence, shared by the local run (run-local.mjs) and a run against a deployed script
// (probe.mjs). A FAIL or a "finding" line is a result, not a bug in the spike.
//
//   http(path, params, method) -> parsed JSON
//   socket(params) -> { send(obj|string), messages, next(pred, ms), closed(), close() }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function runProbes({ http, socket, log = console.log, idleMs = 15_000 }) {
  const tag = Math.random().toString(36).slice(2, 8);
  const obj = (name) => `spike/${tag}/${name}`;
  const x = (name, op, params = {}, method = 'POST') => http(`/x/${op}`, { object: obj(name), ...params }, method);
  const checks = [];
  const figures = {};
  const check = (q, name, pass, detail) => {
    checks.push({ q, name, pass: Boolean(pass), detail });
    log(`${pass ? 'PASS' : 'FAIL'}  [${q}] ${name}${pass ? '' : `  ${JSON.stringify(detail).slice(0, 600)}`}`);
  };
  const finding = (q, name, value) => {
    figures[`${q}: ${name}`] = value;
    log(`INFO  [${q}] ${name}: ${JSON.stringify(value).slice(0, 600)}`);
  };
  /** Poll the object's state until `pred` holds or `ms` passes. */
  const waitState = async (name, pred, ms = 4000) => {
    const end = Date.now() + ms;
    let s;
    while (Date.now() < end) {
      s = await x(name, 'state', {}, 'POST').catch((e) => ({ error: String(e) }));
      if (s?.facet && pred(s)) return { ok: true, s };
      await sleep(150);
    }
    return { ok: false, s };
  };
  const delivered = (s, id) => s.facet.outbox.some((r) => r.id === id && r.delivered);
  const hasRow = (s, id) => s.facet.items.some((r) => r.id === id);

  // ---------------- the facet's own alarm ----------------
  {
    const name = 'native';
    const w = await x(name, 'write', { mode: 'native', id: 'n1', due: '300' });
    finding('native-alarm', 'setAlarm inside the facet', { error: w.alarmError ?? w.threw ?? null, operationCommitted: !w.threw, seq: w.seq });
    const fired = await waitState(name, (s) => delivered(s, 'n1'), 3000);
    finding('native-alarm', 'facet alarm fired and delivered', fired.ok ? { by: fired.s.facet.outbox[0].by, facetRuns: fired.s.facet.runs.map((r) => r.kind), supervisorRuns: fired.s.supervisor.runs } : { facetAlarm: fired.s?.facet?.alarm, facetAlarmError: fired.s?.facet?.alarmError, supervisorRuns: fired.s?.supervisor?.runs });
    if (!w.alarmError && !w.threw) {
      const t = await x('native-rollback', 'write', { mode: 'native', id: 'nr', due: '300', throw: '1' });
      const s = await x('native-rollback', 'state');
      finding('native-alarm', 'a rolled-back transaction leaves the facet alarm', { threw: Boolean(t.threw), alarm: s.facet.alarm, row: hasRow(s, 'nr') });
    }
  }

  // ---------------- one commit: the outbox row and the alarm ----------------
  // Each case: an operation writes its outbox row in the facet, the supervisor holds the alarm, and
  // the object is reset (ctx.abort) at a chosen point. "Held" means the row was delivered by an alarm.
  const cases = [
    { name: 'naive, no crash (control)', mode: 'naive', crash: 'none', io: '0', expect: 'delivered' },
    { name: 'naive, crash after the facet commits, before setAlarm', mode: 'naive', crash: 'after-facet', io: '0', expect: 'stranded' },
    { name: 'naive, crash right after setAlarm, no outbound I/O', mode: 'naive', crash: 'after-arm', io: '0' },
    { name: 'naive, crash after setAlarm and an outbound message', mode: 'naive', crash: 'after-arm', io: '1' },
    { name: 'pre-armed, no sync, crash after the facet commits', mode: 'prearm', crash: 'after-facet', io: '0' },
    { name: 'pre-armed + sync(), crash after the facet commits', mode: 'prearm-sync', crash: 'after-facet', io: '0', expect: 'delivered' },
    { name: 'pre-armed + sync(), crash before the facet is called', mode: 'prearm-sync', crash: 'before-facet', io: '0', expect: 'harmless' },
    { name: 'pre-armed + sync(), the operation throws', mode: 'prearm-sync', crash: 'none', io: '0', throw: '1', expect: 'harmless' },
  ];
  for (const [i, c] of cases.entries()) {
    const name = `commit-${i}`;
    const id = `c${i}`;
    const w = await x(name, 'write', { mode: c.mode, crash: c.crash, io: c.io, throw: c.throw ?? '0', id, due: '300' }).catch((e) => ({ error: String(e) }));
    const r = await waitState(name, (s) => delivered(s, id) || (c.expect === 'harmless' && s.supervisor.runs.some((k) => k.startsWith('alarm-delivered'))), 3500);
    const s = r.s;
    const outcome = !s?.facet
      ? 'no state'
      : delivered(s, id)
        ? 'delivered'
        : hasRow(s, id)
          ? 'stranded: row committed, no alarm delivered it'
          : s.supervisor.runs.some((k) => k.startsWith('alarm-delivered'))
            ? 'harmless: no row, the alarm fired and found nothing'
            : 'no row, no alarm';
    const detail = { outcome, write: w, alarm: s?.supervisor?.alarm, runs: s?.supervisor?.runs };
    if (c.expect === 'delivered') check('commit', c.name, outcome === 'delivered', detail);
    else if (c.expect === 'harmless') check('commit', c.name, outcome.startsWith('harmless'), detail);
    else if (c.expect === 'stranded') check('commit', `${c.name} (the hazard, shown)`, outcome.startsWith('stranded'), detail);
    else finding('commit', c.name, outcome);
  }

  // What each way of arming costs a write, timed from outside (n = 20 each, median and max).
  for (const mode of ['naive', 'prearm', 'prearm-sync']) {
    const ms = [];
    for (let i = 0; i < 20; i += 1) {
      const t = Date.now();
      await x(`latency-${mode}`, 'write', { mode, id: `l${i}`, due: '3600000' });
      ms.push(Date.now() - t);
    }
    ms.sort((a, b) => a - b);
    finding('commit', `write latency, ${mode} (ms, median / max)`, [ms[10], ms[19]]);
  }

  // An alarm whose handler throws is retried by the runtime.
  {
    const name = 'retry';
    await x(name, 'flag', { k: 'failFirst', v: '1' });
    await x(name, 'write', { mode: 'prearm-sync', id: 'r1', due: '200' });
    const r = await waitState(name, (s) => delivered(s, 'r1'), 12_000);
    check('commit', 'an alarm whose drain throws is retried and delivers', r.ok, r.s?.supervisor?.runs);
    if (r.ok) finding('commit', 'alarm retries seen', r.s.supervisor.runs.filter((k) => k.startsWith('alarm:')));
  }

  // The alarm reaches new code: the facet is restarted under v2 between the write and the alarm.
  {
    const name = 'forward-v2';
    await x(name, 'write', { mode: 'prearm-sync', id: 'f1', due: '800' });
    await x(name, 'restart-facet', { version: 'v2' });
    const r = await waitState(name, (s) => delivered(s, 'f1'), 4000);
    const run = r.s?.facet?.runs?.find((k) => k.kind === 'drain:supervisor-alarm');
    check('forward', 'the supervisor alarm is forwarded to the facet, restarted under new code', r.ok && r.s.facet.version === 'v2', { version: r.s?.facet?.version, run });
  }

  // Two databases, not one commit: a supervisor write and a facet write, then a reset.
  for (const [order, io] of [['supervisor-first', '0'], ['facet-first', '0'], ['supervisor-first', '1'], ['facet-first', '1']]) {
    const name = `cross-${order}-${io}`;
    await x(name, 'cross', { id: 'k', order, io }).catch(() => {});
    await sleep(100);
    const s = await x(name, 'state');
    finding('cross', `${order}, outbound I/O ${io === '1' ? 'yes' : 'no'}: survived`, { supervisor: s.supervisor.rows.includes('k'), facet: hasRow(s, 'k') });
  }

  // ---------------- concurrency of the supervisor and the facet ----------------
  {
    const name = 'conc';
    await x(name, 'facet-ping');
    const timed = async (fn) => {
      const t = Date.now();
      await fn();
      return Date.now() - t;
    };
    const during = async (bg, fg) => {
      const b = bg();
      await sleep(80);
      const ms = await timed(fg);
      await b;
      return ms;
    };
    const base = await timed(() => x(name, 'ping'));
    finding('concurrency', 'supervisor ping, idle (ms)', base);
    finding('concurrency', 'supervisor ping while the facet runs 600 ms of synchronous CPU (ms)', await during(() => x(name, 'busy', { ms: '600' }), () => x(name, 'ping')));
    finding('concurrency', 'facet ping while the facet runs 600 ms of synchronous CPU (ms)', await during(() => x(name, 'busy', { ms: '600' }), () => x(name, 'facet-ping')));
    finding('concurrency', 'supervisor ping while the facet awaits a 600 ms timer (ms)', await during(() => x(name, 'slow', { ms: '600' }), () => x(name, 'ping')));
    finding('concurrency', 'facet ping while the facet awaits a 600 ms timer (ms)', await during(() => x(name, 'slow', { ms: '600' }), () => x(name, 'facet-ping')));
    const solo = await timed(() => x(name, 'busy', { ms: '400' }));
    const same = await timed(() => x(name, 'parallel', { same: '1', ms: '400' }));
    const diff = await timed(() => x(name, 'parallel', { same: '0', ms: '400' }));
    finding('concurrency', 'one facet busy 400 ms, then two facets busy 400 ms each at once, one loader id / two (ms)', { solo, sameId: same, twoIds: diff });
  }

  // ---------------- WebSockets held by the supervisor (hibernation API) ----------------
  {
    const name = 'ws';
    const a = await socket({ object: obj(name) });
    const b = await socket({ object: obj(name) });
    const n = 10;
    for (let i = 0; i < n; i += 1) b.send({ op: 'write', id: `w${i}` });
    const acks = await b.next((m) => m.filter((x) => x.ack).length >= n, 5000);
    const changes = await a.next((m) => m.filter((x) => x.change).length >= n, 5000);
    const seqs = changes.filter((m) => m.change).map((m) => m.seq);
    check('ws', `${n} writes over a socket: each acked, each change pushed to the other socket in commit order`, acks.filter((m) => m.ack).length === n && seqs.length === n && seqs.every((s, i) => i === 0 || s > seqs[i - 1]), { seqs });
    b.send({ op: 'write-throw', id: 'wt' });
    const failed = await b.next((m) => m.some((x) => x.failed === 'wt'), 3000);
    await sleep(300);
    check('ws', 'a rolled-back write is never pushed to a live reader', failed.some((x) => x.failed === 'wt') && !a.messages.some((m) => m.change === 'wt'), { failed: failed.slice(-1) });
    b.send('ping');
    const pong = await b.next((m) => m.includes('pong'), 2000);
    check('ws', 'the auto-response answers ping without waking the object', pong.includes('pong'), pong.slice(-2));
    // A rollout: the facet restarts under new code, the sockets stay with the supervisor.
    await x(name, 'restart-facet', { version: 'v2' });
    b.send({ op: 'write', id: 'after-v2' });
    const v2 = await b.next((m) => m.some((x) => x.ack === 'after-v2'), 4000);
    const ack = v2.find((x) => x.ack === 'after-v2');
    check('ws', 'sockets held by the supervisor survive a facet restart; the next message reaches the new code', ack?.version === 'v2' && !a.closed() && !b.closed(), { ack, aClosed: a.closed(), bClosed: b.closed() });
    // A reset between the facet's commit and the push: the reader catches up by its cursor.
    const lastSeq = Math.max(...a.messages.filter((m) => m.change).map((m) => m.seq));
    b.send({ op: 'write-crash', id: 'gap' });
    await sleep(800);
    finding('ws', 'after a reset of the object, sockets held by the supervisor are', { aClosed: a.closed(), bClosed: b.closed(), aCloseCode: a.closeCode?.() });
    const c = await socket({ object: obj(name) });
    c.send({ op: 'since', seq: lastSeq });
    const caught = await c.next((m) => m.some((x) => x.since !== undefined), 3000);
    const rows = caught.find((x) => x.since !== undefined)?.rows ?? [];
    check('ws', 'a commit whose push was lost in a reset is read back by the cursor (since seq)', rows.some((r) => r.id === 'gap'), { lastSeq, rows });
    // Hibernation: idle, then a message. Has the supervisor been evicted and revived?
    c.send({ op: 'who' });
    const who1 = (await c.next((m) => m.some((x) => x.who), 3000)).find((x) => x.who);
    const d = await socket({ object: obj(name) }); // a second subscriber, hibernating with c
    log(`....  idle ${idleMs} ms to let the object hibernate`);
    await sleep(idleMs);
    c.send({ op: 'who' });
    const who2 = (await c.next((m) => m.filter((x) => x.who).length >= 2, 5000)).filter((x) => x.who)[1];
    finding('ws-hibernation', `after ${idleMs} ms idle with only a hibernatable socket open`, {
      supervisorRevived: who1 && who2 ? who1.supervisor !== who2.supervisor : 'no answer',
      facetRevived: who1 && who2 ? who1.facet !== who2.facet : 'no answer',
      attachmentKept: who2?.attachment?.subscribed === who1?.attachment?.subscribed,
      socketOpen: !c.closed(),
    });
    // After the revival: a write through one socket is pushed to the other, from the rebuilt roster.
    c.send({ op: 'write', id: 'post-idle' });
    const pushed = await d.next((m) => m.some((x) => x.change === 'post-idle'), 4000);
    check('ws-hibernation', 'after the idle, a write through one socket is pushed to another socket that idled with it', pushed.some((x) => x.change === 'post-idle') && !d.closed(), { dClosed: d.closed(), last: pushed.slice(-2) });
    for (const s of [a, b, c, d]) s.close();
  }

  // ---------------- WebSockets accepted by the facet itself ----------------
  {
    const name = 'ws-facet';
    const f = await socket({ object: obj(name), owner: 'facet' });
    f.send({ op: 'write', id: 'fw' });
    const acked = await f.next((m) => m.some((x) => x.ack === 'fw'), 3000);
    const s = await x(name, 'state');
    finding('ws-facet', 'the facet accepts a socket itself', { mode: s.facet.runs.find((r) => r.kind.startsWith('facet-ws-accept'))?.kind, acked: acked.some((x) => x.ack === 'fw'), facetSockets: s.facet.sockets, supervisorSockets: s.supervisor.sockets });
    await x(name, 'restart-facet', { version: 'v2' });
    await sleep(300);
    f.send({ op: 'write', id: 'fw2' });
    const after = await f.next((m) => m.some((x) => x.ack === 'fw2'), 2500);
    finding('ws-facet', 'a socket the facet accepted, after the facet restarts', { closed: f.closed(), closeCode: f.closeCode?.(), answeredBy: after.find((x) => x.ack === 'fw2')?.version ?? 'no answer' });
    f.close();
  }

  // ---------------- the script's own isolate runs only platform code ----------------
  {
    const app = await http('/app/hello', {}, 'GET');
    check('entry', 'the app route answers from a loaded isolate', app.app === 'hello from the app', app);
    check('entry', "the app's isolate has an empty env and no network", app.seen?.envKeys?.length === 0 && app.seen?.fetch !== 'reached', app.seen);
    const iso = await http('/entry-isolate', {}, 'GET');
    check('entry', "the app's module never ran in the script's isolate (no marks, no polluted prototype, JSON.parse native)", !iso.appModuleRan && !iso.prototypePolluted && iso.jsonParseNative, iso);
    const viaRoute = await http('/api/items', { object: obj('entry'), id: 'e1', mode: 'prearm-sync' }, 'POST');
    check('entry', 'a generated route reaches the scope operation', viaRoute.seq === 1, viaRoute);
    const unknown = await http('/api/nope', { object: obj('entry') }, 'POST');
    check('entry', 'a path the route table does not hold is refused by the entry', unknown.error === 'no route', unknown);
    const net = await x('entry', 'network');
    check('entry', 'the facet has no network', net.fetch !== 'reached', net);
  }

  const failed = checks.filter((c) => !c.pass).length;
  return { tag, passed: checks.length - failed, failed, checks: checks.map(({ q, name, pass }) => ({ q, name, pass })), figures };
}
