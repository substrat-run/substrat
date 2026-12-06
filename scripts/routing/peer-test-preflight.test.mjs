import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as rules from './peer-test-preflight.mjs';
import { judgePeerTestPreflight, peerPreflightExitCode } from './peer-test-preflight.mjs';

const T = '01JZ0000000000000000TENANT';
const status = { enabled: true, outbox: 0, published: 12, routable: 9, refused: 1, pinned: 0, verticals: 2, peerCalls: 0 };
const scope = (id, vertical, over = {}) => ({
  id, vertical, status: 'active', kind: 'scope', forkedFrom: null, jurisdiction: 'global', verticalVersionId: `${vertical}-v1`, servingRef: `${vertical}-serving`, ...over,
});
const host = (scopeId, hostname, over = {}) => ({ hostname, scopeId, status: 'active', region: null, ...over });
const version = (vertical, calls, over = {}) => ({ id: `${vertical}-v1`, calls, deploymentRef: `${vertical}-ref`, ...over });

/** A ready world, and one change to it. */
const judge = (change = {}) =>
  judgePeerTestPreflight({
    env: 'test',
    cpUrl: 'https://cp.example',
    tenantId: T,
    apps: ['todo', 'notes'],
    tenant: { id: T, slug: 'acme', status: 'active' },
    status,
    scopes: [scope('S-TODO', 'todo'), scope('S-NOTES', 'notes')],
    hostnames: [host('S-TODO', 'todo.acme.example'), host('S-NOTES', 'notes.acme.example')],
    versions: { todo: [version('todo', ['notes'])], notes: [version('notes', ['todo'])] },
    verticals: { todo: { servingVersionId: 'todo-v1' }, notes: { servingVersionId: 'notes-v1' } },
    ...change,
  });
const stateOf = (v, id) => v.items.find((i) => i.id === id)?.state;
const owedIds = (v) => v.steps.filter((s) => !['switch', 'collect', 'drive', 'judge', 'off'].includes(s.id)).map((s) => s.id);

test('a ready pair: every item met, and only the window steps, naming each install’s hostname', () => {
  const v = judge();
  assert.equal(v.outcome, 'ready');
  assert.equal(peerPreflightExitCode(v.outcome), 0);
  assert.deepEqual(v.items.filter((i) => i.state !== 'met'), []);
  assert.deepEqual(v.steps.map((s) => s.id), ['switch', 'collect', 'drive', 'judge', 'off']);
  const drive = v.steps.find((s) => s.id === 'drive').says;
  assert.match(drive, /todo\.acme\.example\/api\/plugins\/notes\/notes/);
  assert.match(drive, /notes\.acme\.example\/api\/lists\/<listId>\/item-notes/);
  assert.match(v.steps[0].says, /PEER_READ_MODEL --env test/);
  // The peer lines sit inside the router's PeerCalls RPC events, which a `--search` tail never
  // matches: the collection is an unfiltered tail, judged afterwards.
  const collect = v.steps.find((s) => s.id === 'collect').says;
  const command = collect.match(/`([^`]+)`/)[1];
  assert.equal(command, 'wrangler tail substrat-router-test --format json > peer.ndjson');
});

test('the publisher: off, on with nothing published, and on with nothing to publish', () => {
  const off = judge({ status: { enabled: false } });
  assert.equal(off.outcome, 'owed');
  assert.deepEqual(owedIds(off), ['publisher']);

  const stuck = judge({ status: { ...status, published: 0, outbox: 12 } });
  assert.equal(stateOf(stuck, 'publisher'), 'owed');
  assert.match(stuck.steps[0].says, /wrangler tail substrat-control-plane-test --search "route read model"/);

  // An environment with no active hostname and no served app: an empty namespace is right.
  const empty = judge({ status: { ...status, published: 0, routable: 0, refused: 0, verticals: 0 } });
  assert.equal(stateOf(empty, 'publisher'), 'met');
  assert.match(empty.items.find((i) => i.id === 'publisher').says, /nothing to publish yet/);
});

test('an install is counted only live, primary and in this tenant’s spellings', () => {
  for (const [name, notes] of [
    ['suspended', scope('S-NOTES', 'notes', { status: 'suspended' })],
    ['a fork', scope('S-NOTES', 'notes', { forkedFrom: 'S-OTHER' })],
    ['a preview', scope('S-NOTES', 'notes', { kind: 'preview' })],
    ['another team’s pinned name', scope('S-NOTES', 'other/notes')],
  ]) {
    const v = judge({ scopes: [scope('S-TODO', 'todo'), notes] });
    assert.equal(stateOf(v, 'notes: install'), 'owed', name);
    assert.match(v.steps.find((s) => s.id === 'notes: install').says, /cd demos\/notes && substrat push --promote prod/, name);
  }
  // Pinned to THIS team, as the router's spellings allow, it counts.
  const pinnedName = judge({
    scopes: [scope('S-TODO', 'todo'), scope('S-NOTES', 'acme/notes', { verticalVersionId: 'notes-v1' })],
  });
  assert.equal(stateOf(pinnedName, 'notes: install'), 'met');
});

test('an install that would keep its answers out of KV, or that nothing reaches, is owed', () => {
  for (const [name, change] of [
    ['two live installs', { scopes: [scope('S-TODO', 'todo'), scope('S-NOTES', 'notes'), scope('S-NOTES-2', 'notes')] }],
    ['residency-pinned', { scopes: [scope('S-TODO', 'todo'), scope('S-NOTES', 'notes', { jurisdiction: 'eu' })] }],
    ['a region-pinned hostname', { hostnames: [host('S-TODO', 'todo.acme.example'), host('S-NOTES', 'notes.acme.example', { region: 'eu' })] }],
    ['no active hostname', { hostnames: [host('S-TODO', 'todo.acme.example'), host('S-NOTES', 'notes.acme.example', { status: 'pending' })] }],
  ]) {
    const v = judge(change);
    assert.equal(stateOf(v, 'notes: install'), 'owed', name);
    assert.equal(stateOf(v, 'todo: install'), 'met', name);
  }
});

test('a version that does not declare the call, or has no script, is owed', () => {
  for (const [name, notes] of [
    ['no calls', [version('notes', null)]],
    ['calls another app', [version('notes', ['crm'])]],
    ['no script', [version('notes', ['todo'], { deploymentRef: null })]],
    ['not the bound version', [version('notes', ['todo'], { id: 'notes-v2' })]],
  ]) {
    const scopes = [scope('S-TODO', 'todo'), scope('S-NOTES', 'notes', name === 'no script' ? { servingRef: null } : {})];
    const v = judge({ scopes, versions: { todo: [version('todo', ['notes'])], notes } });
    assert.equal(stateOf(v, 'notes: declares'), 'owed', name);
  }
});

test('a read that failed is unread, never met, and the tenant is judged too', () => {
  const v = judge({ status: undefined, versions: { todo: undefined, notes: undefined } });
  assert.equal(v.outcome, 'unread');
  assert.equal(peerPreflightExitCode(v.outcome), 2);
  assert.equal(stateOf(v, 'publisher'), 'unread');
  assert.equal(stateOf(v, 'peer answers'), undefined);

  assert.equal(stateOf(judge({ tenant: { id: T, slug: 'acme', status: 'suspended' } }), 'tenant'), 'owed');
  assert.equal(stateOf(judge({ tenant: null }), 'tenant'), 'owed');
});

test('each environment’s steps name its own workers: production is the top-level config, with no --env', () => {
  const stuck = { status: { ...status, published: 0, outbox: 12 } };
  const off = { status: { enabled: false } };
  const says = (env, change) => judge({ env, ...change }).steps.map((s) => s.says).join('\n');
  const prod = `${says('prod', stuck)}\n${says('prod', off)}`;
  assert.match(prod, /wrangler secret put PEER_READ_MODEL`/);
  assert.match(prod, /wrangler secret delete PEER_READ_MODEL`/);
  assert.match(prod, /wrangler tail substrat-router --format json/);
  assert.match(prod, /wrangler tail substrat-control-plane --search/);
  assert.match(prod, /binds ROUTES to CF_KV_ROUTES_ID\)/);
  assert.doesNotMatch(prod, /--env|-prod\b|-test\b|_TEST/);

  const testEnv = `${says('test', stuck)}\n${says('test', off)}`;
  assert.match(testEnv, /wrangler secret put PEER_READ_MODEL --env test`/);
  assert.match(testEnv, /wrangler secret delete PEER_READ_MODEL --env test`/);
  assert.match(testEnv, /wrangler tail substrat-router-test --format json/);
  assert.match(testEnv, /wrangler tail substrat-control-plane-test --search/);
  assert.match(testEnv, /binds ROUTES to CF_KV_ROUTES_ID_TEST\)/);

  assert.throws(() => judge({ env: 'staging' }), /no worker names for environment 'staging'/);
});

test('an option given with no value is refused (exit 3), never read as absent and defaulted', () => {
  // An empty home: no stored session is read, so nothing here can reach a control plane.
  const home = mkdtempSync(join(tmpdir(), 'peer-preflight-'));
  const script = new URL('../peer-test-preflight.mjs', import.meta.url).pathname;
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, HOME: home } });
  for (const [args, named] of [
    [['--tenant', 'acme', '--env'], '--env'],
    [['--tenant', 'acme', '--cp'], '--cp'],
    [['--tenant', '--env', 'test'], '--tenant'],
    [['--tenant', 'acme', '--env='], '--env'],
  ]) {
    const r = run(...args);
    assert.equal(r.status, 3, args.join(' '));
    assert.match(r.stderr, new RegExp(`${named} needs a value`), args.join(' '));
  }
  // Absent, the default still holds: it gets as far as asking for a session.
  assert.match(run('--tenant', 'acme').stderr, /no staff session/);
});

test('a hostname read that failed leaves each install unread, never met', () => {
  const v = judge({ hostnames: undefined });
  assert.equal(stateOf(v, 'todo: install'), 'unread');
  assert.equal(stateOf(v, 'notes: install'), 'unread');
  assert.equal(v.outcome, 'unread');
  // The declared calls are still judged, and a residency pin, which needs no hostname, still owed.
  assert.equal(stateOf(v, 'notes: declares'), 'met');
  const pinnedScope = judge({ hostnames: undefined, scopes: [scope('S-TODO', 'todo'), scope('S-NOTES', 'notes', { jurisdiction: 'eu' })] });
  assert.equal(stateOf(pinnedScope, 'notes: install'), 'owed');
});

test('a declared call reaches the other install by the router’s spellings: bare reaches both, a pinned name only itself', () => {
  const pinnedNotes = [scope('S-TODO', 'todo'), scope('S-NOTES', 'acme/notes', { verticalVersionId: 'notes-v1' })];
  for (const [name, scopes, calls, state] of [
    ['bare, to a pinned install', pinnedNotes, ['notes'], 'met'],
    ['pinned, to that pinned install', pinnedNotes, ['acme/notes'], 'met'],
    ['pinned, to a bare install', undefined, ['acme/notes'], 'owed'],
    ['another team’s pin', pinnedNotes, ['other/notes'], 'owed'],
  ]) {
    const v = judge({ ...(scopes ? { scopes } : {}), versions: { todo: [version('todo', calls)], notes: [version('notes', ['todo'])] } });
    assert.equal(stateOf(v, 'todo: declares'), state, name);
  }
});

test('the calls judged are the ones its serving script runs: the serving version, or the earlier major it is on', () => {
  // Bound to v1, which declares the call; the vertical now serves v2, which does not.
  const versions = { todo: [version('todo', ['notes'])], notes: [version('notes', ['todo']), version('notes', ['crm'], { id: 'notes-v2' })] };
  const served = (notes, scopes) => judge({ versions, verticals: { todo: { servingVersionId: 'todo-v1' }, notes }, ...(scopes ? { scopes } : {}) });
  const v2 = served({ servingVersionId: 'notes-v2' });
  assert.equal(stateOf(v2, 'notes: declares'), 'owed');
  assert.match(v2.items.find((i) => i.id === 'notes: declares').says, /notes-v2/);
  // The install's script is an earlier major's, whose version declares it.
  assert.equal(stateOf(served({ servingVersionId: 'notes-v2', earlierMajors: [{ ref: 'notes-serving', versionId: 'notes-v1' }] }), 'notes: declares'), 'met');
  // No serving pointer: dispatched per version, so the bound version is the one judged.
  const perVersion = [scope('S-TODO', 'todo'), scope('S-NOTES', 'notes', { servingRef: null })];
  assert.equal(stateOf(served({ servingVersionId: 'notes-v2' }, perVersion), 'notes: declares'), 'met');
  // The vertical unread: unread, never met.
  assert.equal(stateOf(served(undefined), 'notes: declares'), 'unread');
});

test('an app’s versions are read under its live primary install’s name, never an archived one’s', () => {
  const archivedFirst = [scope('S-OLD', 'acme/notes', { status: 'archived' }), scope('S-NOTES', 'notes')];
  assert.equal(rules.registeredNameOf?.(archivedFirst, 'notes', 'acme'), 'notes');
  assert.equal(rules.registeredNameOf?.([scope('S-NOTES', 'acme/notes')], 'notes', 'acme'), 'acme/notes');
  assert.equal(rules.registeredNameOf?.(undefined, 'notes', 'acme'), 'notes');
});
