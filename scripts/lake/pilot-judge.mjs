/**
 * #3472: the judge behind `scripts/lake-pilot-check.mjs` — the queries it runs and the verdicts it
 * reaches, with no I/O, so the rules a person signs off a pilot against are tested on their own
 * (`pilot-judge.test.mjs`). The protocol that uses them is `docs/architecture/broker-lake-pilot.md`.
 *
 * Every number below is the code's, named where it lives, so a change there is a change here:
 *
 * - `BROKER_LIVE_HOLD_MS` (apps/control-plane/src/delivery-broker-switch.ts): for a scope whose lake
 *   its broker owns, every drain that is not the broker's own ask leaves an event younger than this
 *   alone, and the `*\/15` pass hands the scope to its drain object and ships nothing for it. So an
 *   event stamped shipped sooner than this after commit, in a scope configured as the broker's, was
 *   shipped on the broker's ask.
 * - `SHADOW_GRACE_MS` (packages/kernel/src/broker-shadow.ts): the comparison counts a message only
 *   once it is this old.
 * - The lake's roll interval (`rollIntervalSeconds`, scripts/lake/lakes.mjs): a row is queryable up
 *   to five minutes after the stream took it. One more minute is allowed for the sink's commit.
 */

export const BROKER_LIVE_HOLD_MS = 10 * 60_000;
export const SHADOW_GRACE_MS = 20 * 60_000;
export const LAKE_VISIBLE_AFTER_MS = 6 * 60_000;
/** "Within seconds of commit" (#3472's done-when), as a number: one lake-receiver attempt watches ~15.5 s. */
export const SHIP_TARGET_MS = 60_000;
/** How far back the delivery-events table is looked at for any row of the app at all. */
export const DELIVERY_STREAM_LOOKBACK_MS = 14 * 86_400_000;

/** The lake gateway's literal alphabet (`LAKE_LITERAL`, packages/contracts/src/lake.ts): no quote, so no escaping. */
const LAKE_LITERAL = /^[A-Za-z0-9._:/@+-]{1,200}$/;

function literal(value) {
  if (typeof value !== 'string' || !LAKE_LITERAL.test(value)) {
    throw new Error(`not a lake literal (letters, digits and . _ : / @ + - only): ${JSON.stringify(value)}`);
  }
  return `'${value}'`;
}

/**
 * The four reads, each a closed shape with the tenant first. None selects `subject_id` itself, and
 * the payload is read only to judge its shape: the caller prints neither.
 */
export function pilotQueries({ tenantId, scopeId, app, eventId, since, now }) {
  const t = literal(tenantId);
  const from = literal(since);
  const out = {
    // The scope's events since the trial began, envelope only: how the controlled event is found.
    scopeEvents:
      `SELECT id, type, occurred_at FROM kernel.events WHERE tenant_id = ${t} AND scope_id = ${literal(scopeId)} ` +
      `AND occurred_at >= ${from} ORDER BY id LIMIT 6`,
    // Any delivery event of the app in the lookback: whether the delivery-events stream is fed at all.
    appDeliveryEvents:
      `SELECT seq FROM kernel.broker_deliveries WHERE tenant_id = ${t} AND app = ${literal(app)} ` +
      `AND at >= ${literal(new Date(now - DELIVERY_STREAM_LOOKBACK_MS).toISOString())} LIMIT 1`,
  };
  if (eventId !== undefined) {
    const e = literal(eventId);
    // Every copy of the event: one is the pass, two is a duplicate ship.
    out.eventRows =
      `SELECT id, tenant_id, scope_id, pii_class, (subject_id IS NOT NULL) AS has_subject, payload, occurred_at ` +
      `FROM kernel.events WHERE tenant_id = ${t} AND id = ${e} AND occurred_at >= ${from} LIMIT 10`;
    // The broker's delivery events for this message (its id is the event's): a retry, a pause, a dead letter.
    out.messageDeliveryEvents =
      `SELECT seq, at, receiver, step, outcome, attempts, status, wait_ms FROM kernel.broker_deliveries ` +
      `WHERE tenant_id = ${t} AND message_id = ${e} AND at >= ${from} ORDER BY seq LIMIT 50`;
  }
  return out;
}

/** The controlled event among the scope's events since the trial began: the one named, or the only one. */
export function pickEvent(scopeEvents, eventId) {
  if (eventId !== undefined) return { eventId, others: scopeEvents.filter((r) => r.id !== eventId).length };
  if (scopeEvents.length === 1) return { eventId: String(scopeEvents[0].id), others: 0 };
  return { eventId: undefined, others: scopeEvents.length };
}

const parseJson = (v) => {
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
};

/** A payload's shape, never its content: `sealed`, `null`, or `clear` (anything else). */
export function payloadShape(raw) {
  const v = parseJson(raw);
  if (v === null || v === undefined) return 'null';
  if (typeof v !== 'object' || Object.keys(v).length !== 1 || !Object.hasOwn(v, '__sealed')) return 'clear';
  const s = v.__sealed;
  // Match the strict `lakeSealedPayload` contract, including fields beside the ciphertext.
  const sealed = s && typeof s === 'object' && Object.keys(s).length === 2
    && Object.hasOwn(s, 'keyId') && typeof s.keyId === 'string' && s.keyId.length > 0
    && Object.hasOwn(s, 'ciphertext') && typeof s.ciphertext === 'string' && s.ciphertext.length > 0;
  return sealed ? 'sealed' : 'clear';
}

const msOf = (v) => (typeof v === 'number' ? v : Date.parse(String(v)));
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
const check = (id, verdict, says) => ({ id, verdict, says });

/**
 * The checks, each `pass`, `fail`, `pending` (too early to tell; run again later) or `unproven`
 * (nothing can tell from here). `required` ones decide the run; the rest inform.
 *
 * Inputs are what the reads answered; a read that was not made is `undefined`:
 * - `readiness`: `GET /api/delivery-broker/retirement-readiness` for the scope.
 * - `comparison`: `GET /api/delivery-broker/comparison` with `scopeId` and `since`.
 * - `eventRows`, `messageDeliveryEvents`, `appDeliveryEvents`: the lake reads above.
 * - `committedAt`: the event's commit time, from its lake row or as the operator noted it.
 */
export function judgePilot({ scopeId, eventId, since, now, committedAt, readiness, comparison, eventRows, messageDeliveryEvents, appDeliveryEvents }) {
  const checks = [];
  const age = committedAt === undefined ? undefined : now - msOf(committedAt);

  // 1. Ownership, as configured: the switches name the pair, the version has the platform's broker,
  //    and this deployment ships the lake from the scope's drain object.
  const scope = readiness?.scopes?.find((s) => s.scopeId === scopeId);
  if (!readiness) checks.push(check('ownership', 'unproven', 'the readiness read was not made'));
  else if (!scope) checks.push(check('ownership', 'fail', `the readiness read does not list scope ${scopeId} for this tenant and app`));
  else if (!scope.configured) checks.push(check('ownership', 'fail', `a read the configuration needs failed: ${scope.errors.join('; ') || 'no reason given'}`));
  else {
    const { intents, lake } = scope.configured;
    const why = (p) => (p.path === 'broker' ? 'broker' : `${p.path} (${p.why})`);
    const ok = scope.mode === 'live' && intents.path === 'broker' && lake.path === 'broker' && scope.platformBroker === true;
    checks.push(
      check(
        'ownership',
        ok ? 'pass' : 'fail',
        `mode ${scope.mode}, platformBroker ${scope.platformBroker}, intents ${why(intents)}, lake ${why(lake)}`,
      ),
    );
  }

  // 2. Exactly one copy in the lake, in the right scope.
  if (eventId === undefined) checks.push(check('once', 'unproven', 'no event was named, and the scope does not hold exactly one since the trial began'));
  else if (!eventRows) checks.push(check('once', 'unproven', 'the lake read was not made'));
  else if (eventRows.length === 0) {
    checks.push(
      age === undefined
        ? check('once', 'unproven', 'not in the lake, and the commit time is unknown: pass --committed-at')
        : age < LAKE_VISIBLE_AFTER_MS
          ? check('once', 'pending', `not in the lake yet; the lake shows a row up to ${LAKE_VISIBLE_AFTER_MS / 60_000} min after its ship`)
          : check('once', 'fail', `not in the lake ${secs(age)} after commit`),
    );
  } else if (eventRows.length > 1) checks.push(check('once', 'fail', `${eventRows.length} copies in the lake: shipped more than once`));
  else if (eventRows[0].scope_id !== scopeId) checks.push(check('once', 'fail', `the lake row names another scope`));
  else checks.push(check('once', 'pass', 'one row in kernel.events, in the scope asked about'));

  // 3. Sealed on the way: a classified payload with a subject is a sealed cell, never clear text.
  const row = eventRows?.length === 1 ? eventRows[0] : undefined;
  if (!row) checks.push(check('sealed', 'unproven', 'needs exactly one lake row'));
  else {
    const shape = payloadShape(row.payload);
    const subject = row.has_subject === true || row.has_subject === 'true' || row.has_subject === 1;
    if (row.pii_class === 'none') {
      checks.push(check('sealed', 'unproven', 'the event is classified none, so nothing is sealed: commit an event with a subject'));
    } else if (!subject) {
      checks.push(check('sealed', shape === 'null' ? 'unproven' : 'fail', `classified ${row.pii_class} without a subject: payload ${shape} (it is dropped, not sealed)`));
    } else {
      checks.push(check('sealed', shape === 'sealed' ? 'pass' : 'fail', `classified ${row.pii_class} with a subject: payload ${shape}`));
    }
  }

  // 4. Latency, commit to stamped shipped, from the comparison (the drain's witness is `drained_at`).
  let shipMs;
  // Without a commit time an empty comparison is not evidence: the event may simply be younger than the grace.
  if (age === undefined) checks.push(check('latency', 'unproven', 'the commit time is unknown: pass --committed-at'));
  else if (age < SHADOW_GRACE_MS) {
    checks.push(check('latency', 'pending', `the comparison counts an event ${SHADOW_GRACE_MS / 60_000} min after commit; ${secs(SHADOW_GRACE_MS - age)} to go`));
  } else if (!comparison) checks.push(check('latency', 'unproven', 'the comparison read was not made'));
  else if (comparison.filter?.scopeId !== scopeId || comparison.filter?.since !== since) {
    checks.push(check('latency', 'fail', 'the comparison did not apply the requested scope and since filters'));
  } else if (comparison.truncated || comparison.unread?.length > 0) {
    checks.push(check('latency', 'unproven', 'the comparison window is incomplete'));
  } else {
    const ev = comparison.event;
    const drain = ev?.latencyMs?.drain;
    if (!ev || ev.compared === 0) checks.push(check('latency', 'fail', 'the comparison holds no event of the scope since the trial began'));
    else if (ev.compared !== 1 || eventId === undefined || ev.onlyMessageId !== eventId) {
      checks.push(check('latency', 'unproven', 'the comparison must name the controlled event as its only event'));
    }
    else if (ev.drainOnly > 0) checks.push(check('latency', 'fail', `${ev.drainOnly} event(s) shipped that the broker never recorded: the scope did not hand them off`));
    else if (ev.brokerOnly > 0 || ev.neither > 0 || !drain) checks.push(check('latency', 'fail', `${ev.brokerOnly + ev.neither} event(s) older than the grace and still not stamped shipped`));
    else if (ev.both !== 1 || drain.n !== 1 || !Number.isFinite(drain.max) || drain.max < 0) {
      checks.push(check('latency', 'unproven', 'the controlled event has no usable paired latency sample'));
    }
    else {
      shipMs = drain.max;
      checks.push(check('latency', shipMs <= SHIP_TARGET_MS ? 'pass' : 'fail', `commit to shipped: ${secs(shipMs)}, target ${secs(SHIP_TARGET_MS)}`));
    }
  }

  // 5. The drain shipped nothing: the scope is the broker's, and the ship was younger than every other driver's hold.
  const owned = checks.find((c) => c.id === 'ownership').verdict;
  if (owned !== 'pass') checks.push(check('drain-idle', owned === 'fail' ? 'fail' : 'unproven', 'needs the ownership check to pass'));
  else if (shipMs === undefined) checks.push(check('drain-idle', checks.find((c) => c.id === 'latency').verdict === 'pending' ? 'pending' : 'unproven', 'needs the latency check'));
  else {
    checks.push(
      shipMs < BROKER_LIVE_HOLD_MS
        ? check('drain-idle', 'pass', `shipped ${secs(shipMs)} after commit, inside the ${BROKER_LIVE_HOLD_MS / 60_000} min every other driver holds: the broker's ask shipped it`)
        : check('drain-idle', 'fail', `shipped ${secs(shipMs)} after commit, after the hold: a drain that is not the broker's may have shipped it`),
    );
  }

  // 6. The broker's own record of the delivery: nothing, or retries that ended; never a dead letter.
  if (!messageDeliveryEvents) checks.push(check('delivery-events', 'unproven', 'the delivery-events read was not made'));
  else {
    const dead = messageDeliveryEvents.filter((r) => r.step === 'dead-letter');
    const retries = messageDeliveryEvents.filter((r) => r.step === 'retry').length;
    if (dead.length > 0) checks.push(check('delivery-events', 'fail', `dead letter: ${dead.map((r) => `${r.receiver} ${r.outcome}`).join(', ')}`));
    else if (retries > 0) checks.push(check('delivery-events', 'pass', `${retries} retr${retries === 1 ? 'y' : 'ies'}, no dead letter: delivered late, not lost`));
    else checks.push(check('delivery-events', 'pass', 'none: delivered first time (a clean delivery writes no delivery event)'));
  }

  // 7. Informational: whether the app's delivery-events stream has ever been fed. A clean pilot writes nothing to it.
  if (!appDeliveryEvents) checks.push(check('delivery-stream', 'unproven', 'the read was not made'));
  else if (appDeliveryEvents.length > 0) checks.push(check('delivery-stream', 'pass', `the app has delivery events in the lake within ${DELIVERY_STREAM_LOOKBACK_MS / 86_400_000} days`));
  else checks.push(check('delivery-stream', 'unproven', 'no delivery event of the app in the lake yet: the binding is shown only by the script bindings read (owner step)'));

  const required = new Set(['ownership', 'once', 'sealed', 'latency', 'drain-idle', 'delivery-events']);
  for (const c of checks) c.required = required.has(c.id);
  const decided = checks.filter((c) => c.required).map((c) => c.verdict);
  const outcome = decided.includes('fail') ? 'fail' : decided.includes('pending') ? 'pending' : decided.includes('unproven') ? 'inconclusive' : 'pass';
  return { outcome, since, checks };
}

/** The process exit code for an outcome: 0 pass, 1 fail, 2 run again later or decide by hand. */
export const exitCodeOf = (outcome) => (outcome === 'pass' ? 0 : outcome === 'fail' ? 1 : 2);
