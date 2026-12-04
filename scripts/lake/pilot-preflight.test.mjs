// #3472: the rules the broker-to-lake pilot's preflight judges a tenant and app by (`pilot-preflight.mjs`).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DELIVERY_LAKE_BINDING, bindingsOf, judgePreflight, lakeRemedy, parseBindings, pickScope, preflightExitCode, ulidTime } from './pilot-preflight.mjs';

const WEEK = 7 * 86_400_000;
const STREAM_SINCE = '2026-12-03T17:48:46.000Z';
// Minted 2026-12-02T09:00:00.000Z, before STREAM_SINCE.
const OLD_VERSION = '01M8TZPVM00000000000000000';
const INSTALL = 'scope-install';
const ARCHIVE = 'scope-archive';

const scopeRow = (over = {}) => ({
  scopeId: INSTALL,
  status: 'active',
  kind: 'scope',
  primary: true,
  mode: 'live',
  platformBroker: true,
  configured: { environment: 'prod', intents: { path: 'broker' }, lake: { path: 'drain', why: 'lake-not-switched' } },
  errors: [],
  ...over,
});
const comparison = (events, intents = 0, scopeId = INSTALL) => ({ truncated: false, filter: { scopeId }, event: { compared: events }, intent: { compared: intents } });

/** The pilot pair as production read it before the lake switch: live, lake on the drain, served before the stream. */
const today = () => ({
  tenantId: 'tenant-a',
  app: 'acme/app',
  windowMs: WEEK,
  streamSince: STREAM_SINCE,
  readiness: {
    scopes: [
      scopeRow(),
      scopeRow({ scopeId: ARCHIVE, kind: 'archive', primary: false, mode: 'off', configured: { environment: null, intents: { path: 'drain' }, lake: { path: 'drain' } } }),
    ],
  },
  records: { [INSTALL]: { servingRef: 'acme-app', verticalVersionId: OLD_VERSION } },
  comparisons: { [INSTALL]: comparison(1, 8) },
  flow: { declaredEvents: [{ type: 'app.thing-exported', direction: 'emits' }, { type: 'app.thing-created', direction: 'emits' }] },
});
const itemOf = (v, id) => v.items.find((i) => i.id === id);

test("today's pair: the lake switch and a serve are owed, the archive is not considered, the event's own steps are told apart", () => {
  const v = judgePreflight(today());
  assert.equal(v.outcome, 'owed');
  assert.equal(preflightExitCode(v.outcome), 1);
  assert.deepEqual(
    { scopeId: v.facts.scopeId, considered: v.facts.considered, skipped: v.facts.skipped, servingRef: v.facts.servingRef, uploaded: v.facts.versionUploadedAt },
    { scopeId: INSTALL, considered: 1, skipped: 1, servingRef: 'acme-app', uploaded: '2026-12-02T09:00:00.000Z' },
  );
  assert.deepEqual(v.steps.map((s) => [s.id, s.state, s.forEvent]), [
    ['lake', 'owed', true],
    ['delivery-binding', 'owed', false],
    ['event', 'unread', true],
  ]);
  assert.match(itemOf(v, 'lake').says, /add tenant-a:acme\/app to DELIVERY_BROKER_LAKE/);
  assert.match(itemOf(v, 'event').says, /app\.thing-exported, app\.thing-created/);
  assert.equal(itemOf(v, 'quiet').state, 'met');
});

test('every switch on, the owner’s bindings read showing the stream, and a declared event: ready', () => {
  const input = today();
  input.readiness.scopes[0].configured.lake = { path: 'broker' };
  input.bindings = bindingsOf({ result: [{ name: 'SCOPE', type: 'durable_object_namespace' }, { name: DELIVERY_LAKE_BINDING, type: 'pipelines' }] });
  input.eventType = 'app.thing-exported';
  const v = judgePreflight(input);
  assert.deepEqual(v.steps, []);
  assert.equal(v.outcome, 'ready');
  assert.equal(preflightExitCode(v.outcome), 0);
});

test('a bindings read without the stream is owed even when the upload was after it; no read and a later upload is unread', () => {
  const input = today();
  input.bindings = bindingsOf([{ name: 'SCOPE', type: 'durable_object_namespace' }]);
  input.streamSince = '2026-12-01T00:00:00.000Z';
  assert.equal(itemOf(judgePreflight(input), 'delivery-binding').state, 'owed');
  delete input.bindings;
  assert.equal(itemOf(judgePreflight(input), 'delivery-binding').state, 'unread');
});

test('a broker that is not live, or a version with no platform broker, is owed before anything about the lake', () => {
  const input = today();
  Object.assign(input.readiness.scopes[0], { mode: 'shadow', platformBroker: false, configured: { environment: 'prod', intents: { path: 'drain', why: 'shadow-only' }, lake: { path: 'drain' } } });
  const v = judgePreflight(input);
  assert.deepEqual(v.steps.slice(0, 4).map((s) => s.id), ['live', 'intents', 'lake', 'platform-broker']);
  assert.ok(v.steps.slice(0, 4).every((s) => s.state === 'owed' && s.who === 'owner'));
});

test('the quietest primary scope is chosen, and a busy one is owed a quieter choice', () => {
  const input = today();
  input.readiness.scopes.push(scopeRow({ scopeId: 'scope-busy' }));
  input.records['scope-busy'] = { servingRef: 'acme-app', verticalVersionId: OLD_VERSION };
  input.comparisons['scope-busy'] = comparison(5000, 0, 'scope-busy');
  assert.equal(pickScope({ ...input }).chosen.row.scopeId, INSTALL);
  const busy = judgePreflight({ ...input, scopeId: 'scope-busy' });
  assert.equal(busy.facts.scopeId, 'scope-busy');
  assert.equal(itemOf(busy, 'quiet').state, 'owed');
  // A truncated comparison, or one that does not echo the scope asked for (an unfiltered, older read), is never read as quiet.
  assert.equal(itemOf(judgePreflight({ ...input, comparisons: { [INSTALL]: { ...comparison(0), truncated: true } } }), 'quiet').state, 'unread');
  assert.equal(itemOf(judgePreflight({ ...input, comparisons: { [INSTALL]: { ...comparison(0), filter: {} } } }), 'quiet').state, 'unread');
});

test('an event type the serving version does not declare is owed; no primary scope at all is owed', () => {
  assert.equal(itemOf(judgePreflight({ ...today(), eventType: 'app.unknown' }), 'event').state, 'owed');
  const none = judgePreflight({ ...today(), readiness: { scopes: [] } });
  assert.equal(none.outcome, 'owed');
  assert.deepEqual(none.steps.map((s) => s.id), ['scope']);
});

test('a ULID gives its mint time, anything else none', () => {
  assert.equal(new Date(ulidTime(OLD_VERSION)).toISOString(), '2026-12-02T09:00:00.000Z');
  assert.equal(ulidTime('t-5'), undefined);
  assert.equal(bindingsOf({ errors: [] }), undefined);
});

test("precondition 5's jq output is read: one object per line when bound, an empty file when not", () => {
  const judgeWith = (text) => itemOf(judgePreflight({ ...today(), bindings: parseBindings(text) }), 'delivery-binding').state;
  const bound = `{"name":"${DELIVERY_LAKE_BINDING}","type":"pipelines"}\n`;
  assert.deepEqual(parseBindings(bound), [{ name: DELIVERY_LAKE_BINDING, type: 'pipelines' }]);
  assert.equal(judgeWith(bound), 'met');
  assert.deepEqual(parseBindings(''), []);
  assert.equal(judgeWith(''), 'owed');
  // Two pipelines, one per line, are both read; the envelope is still read whole.
  assert.equal(parseBindings(`${bound}{"name":"OTHER","type":"pipelines"}\n`).length, 2);
  assert.equal(parseBindings(JSON.stringify({ result: [{ name: 'SCOPE', type: 'durable_object_namespace' }] })).length, 1);
  assert.equal(parseBindings('not json'), undefined);
  assert.equal(parseBindings('{"errors":[]}'), undefined);
});

test('a lake the switch already names, but the deployment cannot ship from the drain object, is not sent back to the switch', () => {
  const input = today();
  input.readiness.scopes[0].configured.lake = { path: 'drain', why: 'lake-not-shipped-from-drain-object' };
  const says = itemOf(judgePreflight(input), 'lake').says;
  assert.match(says, /deployment configuration, not the switch/);
  assert.doesNotMatch(says, /DELIVERY_BROKER_LAKE/);
  assert.match(lakeRemedy('pushed-before-broker', 'x'), /serve the app again/);
});
