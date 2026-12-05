// #3472: the rules the broker-to-lake pilot is signed off against (`pilot-judge.mjs`).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BROKER_LIVE_HOLD_MS, SHADOW_GRACE_MS, exitCodeOf, judgePilot, payloadShape, pickEvent, pilotQueries } from './pilot-judge.mjs';

const T0 = Date.parse('2026-12-04T10:00:00.000Z');
const since = '2026-12-04T09:59:00.000Z';
const SCOPE = 'scope-a';
const sealed = JSON.stringify({ __sealed: { keyId: 'k1', ciphertext: 'zz' } });

/** A pilot that went right, read 25 minutes after commit; each case changes one thing. */
const passing = () => ({
  scopeId: SCOPE,
  eventId: 'ev-1',
  since,
  now: T0 + 25 * 60_000,
  committedAt: new Date(T0).toISOString(),
  readiness: {
    scopes: [
      {
        scopeId: SCOPE,
        mode: 'live',
        platformBroker: true,
        configured: { environment: 'prod', intents: { path: 'broker' }, lake: { path: 'broker' } },
        errors: [],
      },
    ],
  },
  comparison: {
    filter: { scopeId: SCOPE, since },
    event: { compared: 1, onlyMessageId: 'ev-1', both: 1, drainOnly: 0, brokerOnly: 0, neither: 0, latencyMs: { drain: { n: 1, p50: 4_000, p95: 4_000, max: 4_000 } } },
  },
  eventRows: [{ id: 'ev-1', scope_id: SCOPE, pii_class: 'personal', has_subject: true, payload: sealed }],
  messageDeliveryEvents: [],
  appDeliveryEvents: [],
});
const verdictOf = (input, id) => judgePilot(input).checks.find((c) => c.id === id).verdict;

test('a pilot that went right passes, and the delivery stream with no row is only informational', () => {
  const v = judgePilot(passing());
  assert.equal(v.outcome, 'pass');
  assert.equal(exitCodeOf(v.outcome), 0);
  assert.equal(v.checks.find((c) => c.id === 'delivery-stream').verdict, 'unproven');
});

test('before the event, with no commit time, nothing is judged on an empty lake or comparison: exit 2', () => {
  const before = {
    ...passing(),
    eventId: undefined,
    committedAt: undefined,
    eventRows: undefined,
    messageDeliveryEvents: undefined,
    comparison: { filter: { scopeId: SCOPE, since }, event: { compared: 0, both: 0, drainOnly: 0, brokerOnly: 0, neither: 0, latencyMs: { drain: null, broker: null } } },
  };
  const v = judgePilot(before);
  assert.equal(v.checks.find((c) => c.id === 'latency').verdict, 'unproven');
  assert.equal(v.outcome, 'inconclusive');
  assert.equal(exitCodeOf(v.outcome), 2);
});

test('an event named with --event but no commit time, not in the lake yet, is not judged either: exit 2', () => {
  const named = { ...passing(), eventRows: [], committedAt: undefined, now: T0 + 60_000 };
  const v = judgePilot(named);
  assert.equal(v.checks.find((c) => c.id === 'once').verdict, 'unproven');
  assert.equal(v.checks.find((c) => c.id === 'latency').verdict, 'unproven');
  assert.equal(exitCodeOf(v.outcome), 2);
});

test('ownership fails where the lake is still the drain’s', () => {
  const input = passing();
  input.readiness.scopes[0].configured.lake = { path: 'drain', why: 'lake-not-switched' };
  const v = judgePilot(input);
  assert.equal(v.outcome, 'fail');
  assert.equal(v.checks.find((c) => c.id === 'drain-idle').verdict, 'fail');
});

test('two copies in the lake fail "once", and a scope not yet visible is pending', () => {
  const dup = passing();
  dup.eventRows = [dup.eventRows[0], dup.eventRows[0]];
  assert.equal(verdictOf(dup, 'once'), 'fail');
  const early = { ...passing(), eventRows: [], now: T0 + 60_000 };
  assert.equal(verdictOf(early, 'once'), 'pending');
  assert.equal(judgePilot(early).outcome, 'pending');
  assert.equal(verdictOf({ ...passing(), eventRows: [] }, 'once'), 'fail');
});

test('a classified payload with a subject in clear text fails; an unclassified event proves nothing', () => {
  const clear = passing();
  clear.eventRows[0].payload = JSON.stringify({ name: 'x' });
  assert.equal(verdictOf(clear, 'sealed'), 'fail');
  const none = passing();
  none.eventRows[0].pii_class = 'none';
  assert.equal(verdictOf(none, 'sealed'), 'unproven');
  assert.equal(judgePilot(none).outcome, 'inconclusive');
});

test('a malformed sealed cell cannot pass the pilot', () => {
  for (const cell of [
    { keyId: 'k', ciphertext: 'c', clear: 'exposes the original value' },
    { keyId: '', ciphertext: 'c' },
    { keyId: 'k', ciphertext: '' },
  ]) {
    const input = passing();
    input.eventRows[0].payload = JSON.stringify({ __sealed: cell });
    assert.equal(payloadShape(input.eventRows[0].payload), 'clear');
    assert.equal(verdictOf(input, 'sealed'), 'fail');
    assert.equal(judgePilot(input).outcome, 'fail');
  }
});

test('latency is pending inside the grace, fails over the target, and a slow ship cannot be credited to the broker', () => {
  assert.equal(verdictOf({ ...passing(), now: T0 + SHADOW_GRACE_MS - 1 }, 'latency'), 'pending');
  const slow = passing();
  slow.comparison.event.latencyMs.drain.max = BROKER_LIVE_HOLD_MS + 1;
  assert.equal(verdictOf(slow, 'latency'), 'fail');
  assert.equal(verdictOf(slow, 'drain-idle'), 'fail');
});

test('a comparison that did not apply the filters, or saw an event the broker never recorded, fails', () => {
  const unfiltered = passing();
  delete unfiltered.comparison.filter;
  assert.equal(verdictOf(unfiltered, 'latency'), 'fail');
  const wrongSince = passing();
  wrongSince.comparison.filter.since = new Date(T0).toISOString();
  assert.equal(verdictOf(wrongSince, 'latency'), 'fail');
  const notHanded = passing();
  notHanded.comparison.event.drainOnly = 1;
  assert.equal(verdictOf(notHanded, 'latency'), 'fail');
});

test('a different event, an older report without the event id, and incomplete or multiple samples are inconclusive', () => {
  const wrong = passing();
  wrong.comparison.event.onlyMessageId = 'another-event';
  const older = passing();
  delete older.comparison.event.onlyMessageId;
  const truncated = passing();
  truncated.comparison.truncated = true;
  const unread = passing();
  unread.comparison.unread = [{ scopeId: SCOPE, error: 'unavailable' }];
  const busy = passing();
  busy.comparison.event.compared = 2;
  const invalid = passing();
  invalid.comparison.event.latencyMs.drain.max = null;
  for (const input of [wrong, older, truncated, unread, busy, invalid]) {
    const result = judgePilot(input);
    assert.equal(result.outcome, 'inconclusive');
    assert.equal(result.checks.find((c) => c.id === 'latency').verdict, 'unproven');
    assert.equal(result.checks.find((c) => c.id === 'drain-idle').verdict, 'unproven');
  }
});

test('a dead letter fails; retries that ended do not', () => {
  const dead = passing();
  dead.messageDeliveryEvents = [{ receiver: 'lake', step: 'dead-letter', outcome: 'dead' }];
  assert.equal(verdictOf(dead, 'delivery-events'), 'fail');
  const retried = passing();
  retried.messageDeliveryEvents = [{ receiver: 'lake', step: 'retry', outcome: 'scheduled' }];
  assert.equal(verdictOf(retried, 'delivery-events'), 'pass');
});

test('the controlled event is the one named, or the scope’s only one', () => {
  assert.deepEqual(pickEvent([{ id: 'a' }], undefined), { eventId: 'a', others: 0 });
  assert.deepEqual(pickEvent([{ id: 'a' }, { id: 'b' }], undefined), { eventId: undefined, others: 2 });
  assert.equal(pickEvent([{ id: 'a' }, { id: 'b' }], 'b').others, 1);
});

test('queries put the tenant first and refuse a literal outside the lake alphabet', () => {
  const q = pilotQueries({ tenantId: 't-1', scopeId: SCOPE, app: 'acme/todo', eventId: 'ev-1', since, now: T0 });
  for (const sql of Object.values(q)) assert.match(sql, /WHERE tenant_id = 't-1' AND /);
  assert.doesNotMatch(q.eventRows, /\bsubject_id\b(?! IS NOT NULL)/);
  assert.throws(() => pilotQueries({ tenantId: "t' OR 1=1 --", scopeId: SCOPE, app: 'a/b', since, now: T0 }), /not a lake literal/);
});

test('a payload shape is read without its content', () => {
  assert.equal(payloadShape(sealed), 'sealed');
  assert.equal(payloadShape({ __sealed: { keyId: 'k', ciphertext: 'c' }, extra: 1 }), 'clear');
  assert.equal(payloadShape(null), 'null');
});
