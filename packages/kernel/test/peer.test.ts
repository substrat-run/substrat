import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  errorCodeOf,
  moduleManifest,
  offerSpec,
  peerSpec,
  scopeId as scopeIdOf,
  tenantId as tenantIdOf,
  type ScopeId,
} from '@substrat-run/contracts';
import {
  actorOf,
  admitImport,
  admitPeer,
  applyContractBindings,
  boundOfferedKeys,
  boundMarker,
  boundContractsOfApp,
  collectOffers,
  collectPeers,
  contractBindingsToIn,
  PEER_BINDINGS_DDL,
  peerGrantsStatus,
  capPeerDeclarations,
  peerSeatCapOf,
  type PeerSeatCap,
  peerSeats,
  resolveNamedPeerScopeFrom,
  PERSON_CONTRACT_OFFER,
  resolvePeerInstanceFrom,
  samePeerVertical,
  peerVerticalSpellings,
  peerBindingName,
  peopleMasterAppIn,
  personalWithheldFrom,
  peerCallerAt,
  resolveVerticalInstanceFrom,
  seatScopeTuple,
  seatedContractsOf,
  switchPeer,
  ulid,
  withoutPersonal,
  type SwitchSql,
  type VerticalInstanceCandidate,
} from '../src/index.js';
import { idempotencySubject } from '../src/idempotency.js';

/**
 * #1706: the kernel's half of the peer door — each rule the two adapters share, executed alone,
 * so a break in one is named by the test that pins it rather than by a suite-wide red.
 */

const CALLER = 'acme/board-room';
const S = scopeIdOf.parse(ulid());
const callerScope = scopeIdOf.parse(ulid());

const fresh = (): { db: DatabaseSync; sql: SwitchSql } => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE _substrat_tuples (
    subject TEXT NOT NULL, relation TEXT NOT NULL, object TEXT NOT NULL,
    expires_at TEXT, revoked_at TEXT, PRIMARY KEY (subject, relation, object)
  )`);
  const sql: SwitchSql = {
    all: (q, ...p) => db.prepare(q).all(...p) as Record<string, unknown>[],
    run: (q, ...p) => {
      db.prepare(q).run(...p);
    },
  };
  return { db, sql };
};

const manifest = (peers: unknown) =>
  moduleManifest.parse({
    id: '@test/target',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'target',
    peers,
  });

describe('the peer declaration (#1706)', () => {
  it('a receive-only peer — `operations: []` — parses', () => {
    expect(peerSpec.parse({ vertical: CALLER, operations: [], permissions: ['doc:read'] })).toEqual({
      vertical: CALLER,
      operations: [],
      permissions: ['doc:read'],
    });
  });

  it('`permissions: []` is refused beside an operation, and is a name-only entry with none (D-89)', () => {
    expect(peerSpec.safeParse({ vertical: CALLER, operations: ['doc/list'], permissions: [] }).success).toBe(false);
    // Grants nothing and admits no call; it keeps the app's name, so a pinned caller is still read under it.
    expect(peerSpec.safeParse({ vertical: CALLER, operations: [], permissions: [] }).success).toBe(true);
  });

  it('a slug is the registry id — owner-prefixed or bare — and nothing else', () => {
    expect(peerSpec.safeParse({ vertical: 'callout', operations: [], permissions: ['a:b'] }).success).toBe(true);
    for (const bad of ['Acme/Board', 'https://crm.example', 'a/b/c', '']) {
      expect(peerSpec.safeParse({ vertical: bad, operations: [], permissions: ['a:b'] }).success).toBe(false);
    }
  });

  it('one module names a peer once; duplicates inside an entry are refused', () => {
    expect(() =>
      manifest([
        { vertical: CALLER, operations: [], permissions: ['a:b'] },
        { vertical: CALLER, operations: ['x/y'], permissions: ['a:c'] },
      ]),
    ).toThrow(/more than once/);
    expect(peerSpec.safeParse({ vertical: CALLER, operations: ['x/y', 'x/y'], permissions: ['a:b'] }).success).toBe(
      false,
    );
  });

  it('two modules naming one peer are read as their union', () => {
    const peers = collectPeers([
      { peers: [peerSpec.parse({ vertical: CALLER, operations: ['a/one'], permissions: ['a:read'] })] },
      { peers: [peerSpec.parse({ vertical: CALLER, operations: ['b/two'], permissions: ['b:read'] })] },
      {},
    ]);
    expect([...peers.get(CALLER)!.operations].sort()).toEqual(['a/one', 'b/two']);
    expect([...peers.get(CALLER)!.permissions].sort()).toEqual(['a:read', 'b:read']);
  });
});

describe('peerSeats + admitPeer (#1706)', () => {
  const peers = collectPeers([
    { peers: [peerSpec.parse({ vertical: CALLER, operations: ['doc/list'], permissions: ['doc:write', 'doc:read'] })] },
    { peers: [peerSpec.parse({ vertical: 'acme/listener', operations: [], permissions: ['doc:read'] })] },
  ]);
  const caller = { vertical: CALLER, scope: callerScope };

  it('seats one `vertical:<slug>` grant per declared key on the scope, in a stable order', () => {
    expect(peerSeats(peers, S)).toEqual([
      { subject: 'vertical:acme/board-room', relation: 'granted:doc:read', object: `scope:${S}` },
      { subject: 'vertical:acme/board-room', relation: 'granted:doc:write', object: `scope:${S}` },
      { subject: 'vertical:acme/listener', relation: 'granted:doc:read', object: `scope:${S}` },
    ]);
  });

  // D-83: a named environment's scope is seated with what its own version declares, bounded by what
  // the app's install holds: never a key the install lacks, never a peer it holds switched off or not
  // at all, and never an undeclared caller, whatever the cap names.
  it("a capped seat hands an environment only keys both declared and held by its install", () => {
    const install = [
      { vertical: CALLER, calls: 'on', held: ['doc:read'] },
      { vertical: 'acme/listener', calls: 'off', held: [] },
      { vertical: 'acme/stranger', calls: 'on', held: ['doc:read'] },
    ];
    const cap = peerSeatCapOf(install);
    expect(cap).toEqual({ [CALLER]: ['doc:read'], 'acme/stranger': ['doc:read'] });
    expect(peerSeats(peers, S, cap)).toEqual([
      { subject: 'vertical:acme/board-room', relation: 'granted:doc:read', object: `scope:${S}` },
    ]);
    expect(peerSeats(peers, S, {})).toEqual([]);
  });

  // A slug is a name a manifest picks, and a stored cap is parsed JSON: only the cap's own entry counts.
  it('reads a cap entry only as its own: a peer named `constructor` the cap leaves out holds nothing', () => {
    const named = new Map([...peers].map(([key, peer]) => [key, { ...peer, vertical: 'constructor' }]));
    for (const cap of [{}, JSON.parse('{}') as PeerSeatCap]) {
      expect(peerSeats(named, S, cap)).toEqual([]);
      expect(capPeerDeclarations(named, cap).size).toBe(0);
    }
    expect(peerSeats(named, S, { constructor: ['doc:read'] }).map((seat) => seat.relation)).toEqual(['granted:doc:read', 'granted:doc:read']);
  });

  it('admits a declared peer on an allowlisted operation, as the subject the spine records', () => {
    const { sql } = fresh();
    const subject = admitPeer(sql, peers, caller, 'doc/list');
    expect(subject).toEqual({ kind: 'vertical', id: CALLER, scope: callerScope });
    expect(actorOf(subject)).toEqual({ vertical: CALLER, scope: callerScope });
  });

  it('refuses an undeclared peer, an operation off the allowlist, and a receive-only peer’s call', () => {
    const { sql } = fresh();
    const refused = (fn: () => unknown) => {
      try {
        fn();
        return 'admitted';
      } catch (e) {
        return errorCodeOf(e);
      }
    };
    expect(refused(() => admitPeer(sql, peers, { vertical: 'acme/stranger', scope: callerScope }, 'doc/list'))).toBe(
      'forbidden',
    );
    expect(refused(() => admitPeer(sql, peers, caller, 'doc/delete'))).toBe('forbidden');
    expect(refused(() => admitPeer(sql, peers, { vertical: 'acme/listener', scope: callerScope }, 'doc/list'))).toBe(
      'forbidden',
    );
    // A DELIVERY (`null`, #1705) names no operation and meets no allowlist — receive-only included.
    expect(refused(() => admitPeer(sql, peers, { vertical: 'acme/listener', scope: callerScope }, null))).toBe(
      'admitted',
    );
  });

  it('a switched-off peer is refused at admission — and a delivery too — until restored', () => {
    const { db, sql } = fresh();
    for (const seat of peerSeats(peers, S)) {
      const st = seatScopeTuple(seat.subject, seat.relation, seat.object, null);
      db.prepare(st.sql).run(...st.params);
    }
    expect(switchPeer(sql, { vertical: CALLER, scopeId: S, to: 'off', at: '2026-09-22T00:00:00.000Z' })).toMatchObject({
      held: true,
      changed: true,
    });
    expect(() => admitPeer(sql, peers, caller, 'doc/list')).toThrow(/switched off/);
    expect(() => admitPeer(sql, peers, caller, null)).toThrow(/switched off/);
    // The seat is blocked while OFF: a re-provision writes nothing live for the peer.
    for (const seat of peerSeats(peers, S)) {
      const st = seatScopeTuple(seat.subject, seat.relation, seat.object, null);
      db.prepare(st.sql).run(...st.params);
    }
    const live = db
      .prepare(
        "SELECT relation FROM _substrat_tuples WHERE subject = ? AND substr(relation, 1, 8) = 'granted:' AND revoked_at IS NULL",
      )
      .all(`vertical:${CALLER}`);
    expect(live).toEqual([]);
    switchPeer(sql, { vertical: CALLER, scopeId: S, to: 'on', at: '2026-09-22T00:01:00.000Z' });
    expect(admitPeer(sql, peers, caller, 'doc/list')).toMatchObject({ kind: 'vertical' });
  });

  // D-89 (row 14 step 2): a batch whose only handlers here are a use's needs no peers entry.
  it.each([
    ['a declared peer runs as itself', CALLER, { peerHandled: true, useHandled: true }, 'peer'],
    ['an app only a use takes events from is vouched for, and runs as nothing of its own', 'acme/items', { peerHandled: false, useHandled: true }, 'app'],
    ['an app whose batch a `from` import would also handle pauses whole', 'acme/items', { peerHandled: true, useHandled: true }, 'paused'],
    ['an app nothing here takes events from pauses, as before', 'acme/items', { peerHandled: false, useHandled: false }, 'paused'],
  ] as const)('admitImport: %s', (_name, vertical, wants, expected) => {
    const { sql } = fresh();
    const admission = admitImport(sql, peers, { vertical, scope: callerScope }, undefined, wants);
    const got = 'paused' in admission ? 'paused' : admission.peer === null ? 'app' : 'peer';
    expect(got).toBe(expected);
  });

  it('admitImport: a pushed batch with a source handler still requires admission', () => {
    const { sql } = fresh();
    const caller = { vertical: 'acme/items', scope: callerScope };
    expect(admitImport(sql, peers, caller, undefined, { peerHandled: true, useHandled: false }, true)).toMatchObject({
      paused: expect.stringContaining('not a declared peer'),
    });
  });

  it('admitImport: a push matching only a bare import pauses instead of settling', () => {
    const { sql } = fresh();
    const caller = { vertical: 'acme/shop', scope: callerScope };
    const wants = { peerHandled: false, useHandled: false, bareImport: true };
    expect(admitImport(sql, peers, caller, undefined, wants, true)).toMatchObject({
      paused: expect.stringContaining('bare name'),
    });
  });

  // The app holds nothing here, so only the tenant-wide switch writes its marker (`tenantHeld`).
  it('admitImport: the kill switch holds for an app a use takes events from', () => {
    const { sql } = fresh();
    switchPeer(sql, { vertical: 'acme/items', scopeId: S, to: 'off', at: '2026-12-12T00:00:00.000Z', tenantHeld: true });
    expect(admitImport(sql, peers, { vertical: 'acme/items', scope: callerScope }, undefined, { peerHandled: false, useHandled: true })).toEqual({
      paused: expect.stringContaining('switched off'),
    });
  });

  it('an idempotency key is scoped per calling instance, not per vertical', () => {
    const a = idempotencySubject({ kind: 'vertical', id: CALLER, scope: callerScope });
    const b = idempotencySubject({ kind: 'vertical', id: CALLER, scope: scopeIdOf.parse(ulid()) });
    expect(a).not.toBe(b);
    expect(a.startsWith(`vertical:${CALLER}@`)).toBe(true);
  });
});

describe('a bound install is admitted to the contract it is bound for (app contracts step 5)', () => {
  const CONTRACT = '@acme/directory.person@1';
  const offers = collectOffers([
    { offers: [offerSpec.parse({ contract: CONTRACT, operations: ['person/list'], permissions: ['person:read'] })] },
  ]);
  const peers = collectPeers([
    { peers: [peerSpec.parse({ vertical: CALLER, operations: ['doc/list'], permissions: ['doc:read'] })] },
  ]);
  const NOTES = 'acme/notes';
  const notes = { vertical: NOTES, scope: callerScope };
  const bind = (db: DatabaseSync, contract = CONTRACT, vertical = NOTES) => {
    const m = boundMarker({ vertical, contract, callerScopeId: callerScope });
    const st = seatScopeTuple(m.subject, m.relation, m.object, null);
    db.prepare(st.sql).run(...st.params);
  };

  // D-89 (row 14 step 2): an export read names the consumer by app, so any install's marker counts.
  it('boundContractsOfApp: the contracts any install of the app is bound for here, and none while it is switched off', () => {
    const { db, sql } = fresh();
    expect(boundContractsOfApp(sql, NOTES)).toEqual([]);
    bind(db);
    expect(boundContractsOfApp(sql, NOTES)).toEqual([]);
    applyContractBindings(sql, {
      scopeId: S, bindings: [{ callerScopeId: callerScope, vertical: NOTES, contracts: [CONTRACT] }],
      peers, offers: new Map(), at: 't1',
    });
    expect(boundContractsOfApp(sql, NOTES)).toEqual([CONTRACT]);
    expect(boundContractsOfApp(sql, CALLER)).toEqual([]);
    const peer = { vertical: NOTES, scopeId: S, at: '2026-12-12T00:00:00.000Z' };
    expect(switchPeer(sql, { ...peer, to: 'off' })).toMatchObject({ held: true, changed: true, permissions: [] });
    expect(boundContractsOfApp(sql, NOTES)).toEqual([]);
    expect(switchPeer(sql, { ...peer, to: 'on' })).toMatchObject({ held: true, changed: true, permissions: [] });
    expect(boundContractsOfApp(sql, NOTES)).toEqual([CONTRACT]);
  });

  it('admits the bound install to the offer’s operations only; unbound, another install, or an unoffered contract, nothing', () => {
    const { db, sql } = fresh();
    expect(() => admitPeer(sql, new Map(), notes, 'person/list', offers)).toThrow(/nor is this install of it bound/);
    bind(db);
    expect(admitPeer(sql, new Map(), notes, 'person/list', offers)).toEqual({ kind: 'vertical', id: NOTES, scope: callerScope });
    expect(admitPeer(sql, new Map(), notes, null, offers)).toMatchObject({ kind: 'vertical' });
    expect(() => admitPeer(sql, new Map(), notes, 'doc/list', offers)).toThrow(/bound to here \(@acme\/directory\.person@1\)/);
    // The marker names the caller's install: a second install of the same app is not bound.
    expect(() => admitPeer(sql, new Map(), { vertical: NOTES, scope: S }, 'person/list', offers)).toThrow(/not a declared peer/);
    // A marker for a contract the running code no longer offers admits nothing.
    expect(() => admitPeer(sql, new Map(), notes, 'person/list', new Map())).toThrow(/not a declared peer/);
    // A declared peer that is also bound gets both allowlists.
    bind(db, CONTRACT, CALLER);
    const board = { vertical: CALLER, scope: callerScope };
    expect(admitPeer(sql, peers, board, 'doc/list', offers)).toMatchObject({ kind: 'vertical' });
    expect(admitPeer(sql, peers, board, 'person/list', offers)).toMatchObject({ kind: 'vertical' });
  });

  it('an unbound marker (tombstoned) admits nothing, and the switch still refuses a bound app', () => {
    const { db, sql } = fresh();
    bind(db);
    db.prepare('UPDATE _substrat_tuples SET revoked_at = ? WHERE relation = ?').run('2026-12-11T00:00:00.000Z', `bound:${CONTRACT}`);
    expect(() => admitPeer(sql, new Map(), notes, 'person/list', offers)).toThrow(/not a declared peer/);
    db.prepare('DELETE FROM _substrat_tuples').run();
    bind(db);
    // OFF moves only an app holding something here, so seat its offered key as the binding will.
    const st = seatScopeTuple(`vertical:${NOTES}`, 'granted:person:read', `scope:${S}`, null);
    db.prepare(st.sql).run(...st.params);
    switchPeer(sql, { vertical: NOTES, scopeId: S, to: 'off', at: '2026-12-11T00:00:00.000Z' });
    expect(() => admitPeer(sql, new Map(), notes, 'person/list', offers)).toThrow(/switched off/);
  });

  it('a person question (D-96) is admitted unbound to the person offer’s operations alone, and the switch still refuses it', () => {
    const { db, sql } = fresh();
    const person = collectOffers([{ offers: [
      offerSpec.parse({ contract: PERSON_CONTRACT_OFFER, operations: ['person/resolve'], permissions: ['person:read'] }),
      offerSpec.parse({ contract: CONTRACT, operations: ['person/list'], permissions: ['person:read'] }),
    ] }]);
    const asks = { ...notes, asks: 'person' as const };
    expect(admitPeer(sql, new Map(), asks, 'person/resolve', person)).toEqual({ kind: 'vertical', id: NOTES, scope: callerScope, asks: 'person' });
    for (const op of ['person/list', null]) expect(() => admitPeer(sql, new Map(), asks, op, person)).toThrow(/only the person contract's questions/);
    expect(() => admitPeer(sql, new Map(), asks, 'person/resolve', offers)).toThrow(/only the person contract's questions/);
    const st = seatScopeTuple(`vertical:${NOTES}`, 'granted:person:read', `scope:${S}`, null);
    db.prepare(st.sql).run(...st.params);
    switchPeer(sql, { vertical: NOTES, scopeId: S, to: 'off', at: '2026-12-11T00:00:00.000Z' });
    expect(() => admitPeer(sql, new Map(), asks, 'person/resolve', person)).toThrow(/switched off/);
  });
});

describe('an offer’s personal fields reach a bound install only for a use that takes personal data (D-89, option A)', () => {
  const CONTRACT = '@acme/directory.person@1';
  const offers = collectOffers([{ offers: [offerSpec.parse({
    contract: CONTRACT,
    operations: ['person/list', 'person/get', 'person/count'],
    permissions: ['person:read'],
    personal: [{ operation: 'person/list', fields: ['email'], paged: true }, { operation: 'person/get', fields: ['email', 'phone'] }],
  })] }]);
  const peers = collectPeers([
    { peers: [peerSpec.parse({ vertical: CALLER, operations: ['person/get'], permissions: ['person:read'] })] },
  ]);
  const notes = { vertical: 'acme/notes', scope: callerScope };
  const board = { vertical: CALLER, scope: callerScope };
  const bindAll = (sql: SwitchSql, personal?: string[]) =>
    applyContractBindings(sql, {
      scopeId: S,
      bindings: [notes, board].map((c) => ({ callerScopeId: c.scope, vertical: c.vertical, contracts: [CONTRACT], ...(personal ? { personal } : {}) })),
      peers, offers, at: 't1',
    });
  const withheld = (sql: SwitchSql, caller: typeof notes & { asks?: 'person' }, op: string, via = false) =>
    personalWithheldFrom(sql, peers, offers, caller, op, { via });

  it('withholds the named fields from a bound use without personal data, by operation, until its binding takes them', () => {
    const { sql } = fresh();
    expect(withheld(sql, notes, 'person/get')).toBeNull();
    bindAll(sql);
    expect(withheld(sql, notes, 'person/list')).toEqual({ fields: new Set(['email']), paged: true });
    expect(withheld(sql, notes, 'person/get')).toEqual({ fields: new Set(['email', 'phone']), paged: false });
    expect(withheld(sql, notes, 'person/count')).toBeNull();
    expect(withheld(sql, { ...notes, asks: 'person' }, 'person/get')).toBeNull();
    expect(personalWithheldFrom(sql, peers, new Map(), notes, 'person/get', { via: false })).toBeNull();
    bindAll(sql, [CONTRACT]);
    expect(withheld(sql, notes, 'person/get')).toBeNull();
    bindAll(sql);
    expect(withheld(sql, notes, 'person/get')).toEqual({ fields: new Set(['email', 'phone']), paged: false });
  });

  it('answers a declared peer whole where its reviewed grant reaches: its own operations, and any call through it', () => {
    const { sql } = fresh();
    bindAll(sql);
    expect(withheld(sql, board, 'person/get')).toBeNull();
    expect(withheld(sql, board, 'person/list')).toEqual({ fields: new Set(['email']), paged: true });
    expect(withheld(sql, board, 'person/list', true)).toBeNull();
    expect(withheld(sql, notes, 'person/list', true)).toEqual({ fields: new Set(['email']), paged: true });
  });

  it('withoutPersonal strips an object’s fields, each row of a list, each entry of a page, and leaves any other value', () => {
    const one = { fields: new Set(['email']), paged: false };
    expect(withoutPersonal({ id: 'a', email: 'x' }, one)).toEqual({ id: 'a' });
    expect(withoutPersonal([{ id: 'a', email: 'x' }, 7], one)).toEqual([{ id: 'a' }, 7]);
    expect(withoutPersonal({ entries: [{ id: 'a', email: 'x' }], nextCursor: 'c' }, { ...one, paged: true }))
      .toEqual({ entries: [{ id: 'a' }], nextCursor: 'c' });
    expect(withoutPersonal({ entries: 'none', email: 'x' }, { ...one, paged: true })).toEqual({ entries: 'none', email: 'x' });
    expect(withoutPersonal('x', one)).toBe('x');
  });
});

describe('the directory’s contract bindings converge a target scope’s markers (app contracts step 5)', () => {
  const CONTRACT = '@acme/directory.person@1';
  const offers = collectOffers([
    { offers: [offerSpec.parse({ contract: CONTRACT, operations: ['person/list'], permissions: ['person:read'] })] },
  ]);
  const T = 'tenant-a';
  const live = scopeIdOf.parse(ulid());
  const retired = scopeIdOf.parse(ulid());
  const fork = scopeIdOf.parse(ulid());

  it('reads only contract rows pointing at the scope, not invalidated, from a live primary caller', () => {
    const { db, sql } = fresh();
    db.exec(PEER_BINDINGS_DDL);
    db.exec('ALTER TABLE peer_bindings ADD COLUMN contracts TEXT');
    db.exec('CREATE TABLE scopes (scope_id TEXT PRIMARY KEY, tenant_id TEXT, vertical TEXT, status TEXT, kind TEXT, forked_from TEXT)');
    db.exec(`CREATE TABLE tenants (tenant_id TEXT PRIMARY KEY, slug TEXT); INSERT INTO tenants VALUES ('${T}', 'acme')`);
    const scope = db.prepare('INSERT INTO scopes VALUES (?, ?, ?, ?, ?, ?)');
    scope.run(live, T, 'acme/notes', 'active', null, null);
    scope.run(retired, T, 'acme/notes', 'archived', null, null);
    scope.run(fork, T, 'acme/notes', 'active', null, live);
    const bind = db.prepare('INSERT INTO peer_bindings (tenant_id, caller_scope_id, vertical, target_scope_id, invalidated, contracts) VALUES (?, ?, ?, ?, ?, ?)');
    bind.run(T, live, 'acme/board', S, 0, JSON.stringify([CONTRACT]));
    bind.run(T, live, 'acme/other', S, 0, JSON.stringify(['@acme/other.thing@1', CONTRACT]));
    bind.run(T, retired, 'acme/board', S, 0, JSON.stringify([CONTRACT]));
    bind.run(T, fork, 'acme/board', S, 0, JSON.stringify([CONTRACT]));
    // A peer or people binding writes no contracts; an invalidated one is gone.
    db.prepare('INSERT INTO scopes VALUES (?, ?, ?, ?, ?, ?)').run(callerScope, T, 'acme/plain', 'active', null, null);
    bind.run(T, callerScope, 'acme/board', S, 0, null);
    const listed = [{ callerScopeId: live, vertical: 'acme/notes', tenantSlug: 'acme', contracts: [CONTRACT, '@acme/other.thing@1'] }];
    expect(contractBindingsToIn(sql, T, S)).toEqual(listed);
    // A suspended caller stays listed: no call of its reaches this door, and it is bound when resumed.
    db.prepare("UPDATE scopes SET status = 'suspended' WHERE scope_id = ?").run(live);
    expect(contractBindingsToIn(sql, T, S)).toEqual(listed);
    // Moved onto another app, the same install is listed under the name it has now, for what it was bound to.
    db.prepare("UPDATE scopes SET vertical = 'acme/notes-own' WHERE scope_id = ?").run(live);
    expect(contractBindingsToIn(sql, T, S)).toEqual([{ ...listed[0], vertical: 'acme/notes-own' }]);
    db.prepare('UPDATE peer_bindings SET invalidated = 1').run();
    expect(contractBindingsToIn(sql, T, S)).toEqual([]);
  });

  it('marks and seats each binding, tombstones a marker none names, and brings one back when bound again', () => {
    const { db, sql } = fresh();
    const binding = { callerScopeId: live, vertical: 'acme/notes', contracts: [CONTRACT, '@acme/other.thing@1'] };
    const tuples = () =>
      db.prepare('SELECT relation, object, revoked_at FROM _substrat_tuples ORDER BY relation, object').all() as Record<string, unknown>[];
    expect(applyContractBindings(sql, { scopeId: S, bindings: [binding], peers: new Map(), offers, at: 't1' })).toEqual({ bound: 2, unbound: 0 });
    expect(tuples()).toEqual([
      { relation: 'bound-app:acme/notes', object: `scope:${live}`, revoked_at: null },
      { relation: `bound:${CONTRACT}`, object: `scope:${live}`, revoked_at: null },
      { relation: `bound:@acme/other.thing@1`, object: `scope:${live}`, revoked_at: null },
      // Only an offered contract's keys are seated.
      { relation: 'granted:person:read', object: `scope:${S}`, revoked_at: null },
    ]);
    // Idempotent: the same list moves nothing.
    expect(applyContractBindings(sql, { scopeId: S, bindings: [binding], peers: new Map(), offers, at: 't2' })).toEqual({ bound: 0, unbound: 0 });
    // Unbound: both markers tombstoned; the seated key stays as evidence (the checker no longer counts it).
    expect(applyContractBindings(sql, { scopeId: S, bindings: [], peers: new Map(), offers, at: 't3' })).toEqual({ bound: 0, unbound: 2 });
    expect(tuples().map((t) => [t.relation, t.revoked_at])).toEqual([
      ['bound-app:acme/notes', 't3'],
      [`bound:${CONTRACT}`, 't3'],
      ['bound:@acme/other.thing@1', 't3'],
      ['granted:person:read', null],
    ]);
    // An operator's revoke of the key stays; a binding made again is live again.
    db.prepare("UPDATE _substrat_tuples SET revoked_at = 'op' WHERE relation = 'granted:person:read'").run();
    expect(applyContractBindings(sql, { scopeId: S, bindings: [{ ...binding, contracts: [CONTRACT] }], peers: new Map(), offers, at: 't4' })).toEqual({
      bound: 1,
      unbound: 0,
    });
    expect(tuples().map((t) => [t.relation, t.revoked_at])).toEqual([
      ['bound-app:acme/notes', null],
      [`bound:${CONTRACT}`, null],
      ['bound:@acme/other.thing@1', 't3'],
      ['granted:person:read', 'op'],
    ]);
  });

  // D-89 (row 14 step 3-3): a contract the caller's running use takes personal data for.
  it('marks a personal contract beside its marker, and tombstones that mark alone when the use stops taking it', () => {
    const { db, sql } = fresh();
    const binding = { callerScopeId: live, vertical: 'acme/notes', contracts: [CONTRACT, '@acme/other.thing@1'] };
    const personal = () =>
      db.prepare("SELECT relation, object, revoked_at FROM _substrat_tuples WHERE relation LIKE 'bound-personal:%'").all() as Record<string, unknown>[];
    const apply = (b: typeof binding & { personal?: string[] }, at: string) =>
      applyContractBindings(sql, { scopeId: S, bindings: [b], peers: new Map(), offers, at });
    // The mark is no binding of its own: it counts as neither bound nor unbound.
    expect(apply({ ...binding, personal: [CONTRACT] }, 't1')).toEqual({ bound: 2, unbound: 0 });
    expect(personal()).toEqual([{ relation: `bound-personal:${CONTRACT}`, object: `scope:${live}`, revoked_at: null }]);
    expect(apply(binding, 't2')).toEqual({ bound: 0, unbound: 0 });
    expect(personal()).toEqual([{ relation: `bound-personal:${CONTRACT}`, object: `scope:${live}`, revoked_at: 't2' }]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM _substrat_tuples WHERE relation LIKE 'bound:%' AND revoked_at IS NULL").get()).toEqual({ n: 2 });
    expect(apply({ ...binding, personal: [CONTRACT] }, 't3')).toEqual({ bound: 0, unbound: 0 });
    expect(personal()).toEqual([{ relation: `bound-personal:${CONTRACT}`, object: `scope:${live}`, revoked_at: null }]);
  });

  // D-89 part C (owner decision 2026-12-21): a contract the caller's running use takes as the person.
  it('marks a contract used as the person, seats none of its keys, and gives the app none as itself, only a person through it', () => {
    const { db, sql } = fresh();
    const caller = { vertical: 'acme/notes', scope: live };
    const binding = { callerScopeId: live, vertical: 'acme/notes', contracts: [CONTRACT] };
    const apply = (b: typeof binding & { person?: string[] }, at: string) =>
      applyContractBindings(sql, { scopeId: S, bindings: [b], peers: new Map(), offers, at });
    const rows = () =>
      db.prepare("SELECT relation, revoked_at FROM _substrat_tuples WHERE relation NOT LIKE 'bound-app:%' ORDER BY relation").all() as Record<string, unknown>[];
    const outcome = (operation: string | null, opts?: { forPerson: true }) => {
      try {
        admitPeer(sql, new Map(), caller, operation, offers, opts);
        return 'admitted';
      } catch (e) {
        return errorCodeOf(e);
      }
    };
    expect(apply({ ...binding, person: [CONTRACT] }, 't1')).toEqual({ bound: 1, unbound: 0 });
    expect(rows()).toEqual([
      { relation: `bound-person:${CONTRACT}`, revoked_at: null },
      { relation: `bound:${CONTRACT}`, revoked_at: null },
    ]);
    expect([outcome('person/list'), outcome(null), outcome(null, { forPerson: true })]).toEqual(['forbidden', 'forbidden', 'admitted']);
    expect(seatedContractsOf([{ ...binding, person: [CONTRACT] }])).toEqual([`v2 acme/notes ${live} ${CONTRACT} person`]);

    // Used as the app first, its key is seated; once the use is as the person the key stays as evidence,
    // and counts for the app nowhere: not at the door, not in the checker, not in the status read.
    const other = fresh();
    const applyOther = (b: typeof binding & { person?: string[] }, at: string) =>
      applyContractBindings(other.sql, { scopeId: S, bindings: [b], peers: new Map(), offers, at });
    applyOther(binding, 't1');
    expect([...boundOfferedKeys(other.sql, offers, caller)]).toEqual(['person:read']);
    expect(peerGrantsStatus(other.sql, 't1', new Map(), offers)).toEqual([{ vertical: 'acme/notes', calls: 'on', held: ['person:read'] }]);
    applyOther({ ...binding, person: [CONTRACT] }, 't2');
    expect(other.db.prepare("SELECT revoked_at FROM _substrat_tuples WHERE relation = 'granted:person:read'").get()).toEqual({ revoked_at: null });
    expect([...boundOfferedKeys(other.sql, offers, caller)]).toEqual([]);
    expect(peerGrantsStatus(other.sql, 't2', new Map(), offers)).toEqual([{ vertical: 'acme/notes', calls: 'ungranted', held: [] }]);
    // The use back as the app: the mark goes, and the key it kept counts again.
    applyOther(binding, 't3');
    expect([...boundOfferedKeys(other.sql, offers, caller)]).toEqual(['person:read']);
  });

  it('replaces the registered identity when an install changes name under the same declaration', () => {
    const { sql } = fresh();
    const declared = collectPeers([{ peers: [peerSpec.parse({ vertical: 'notes', operations: [], permissions: ['doc:read'] })] }]);
    const seat = (vertical: string) => applyContractBindings(sql, {
      scopeId: S, bindings: [{ callerScopeId: live, vertical, tenantSlug: 'acme', contracts: [CONTRACT] }],
      peers: declared, offers, at: 't1',
    });
    seat('acme/notes');
    expect(boundContractsOfApp(sql, 'notes')).toEqual([]);
    expect(boundContractsOfApp(sql, 'acme/notes')).toEqual([CONTRACT]);
    seat('notes');
    expect(boundContractsOfApp(sql, 'acme/notes')).toEqual([]);
    expect(boundContractsOfApp(sql, 'notes')).toEqual([CONTRACT]);
  });

  it('binds a pinned caller under the name its target’s `peers` gives it, which is the name the door and the status read', () => {
    const { sql } = fresh();
    const peers = collectPeers([{ peers: [peerSpec.parse({ vertical: 'notes', operations: ['doc/list'], permissions: ['doc:read'] })] }]);
    const caller = { vertical: 'acme/notes', scope: live, tenantSlug: 'acme' };
    applyContractBindings(sql, {
      scopeId: S, bindings: [{ callerScopeId: live, vertical: 'acme/notes', tenantSlug: 'acme', contracts: [CONTRACT] }], peers, offers, at: 't1',
    });
    expect(admitPeer(sql, peers, peerCallerAt(peers, caller), 'person/list', offers)).toEqual({ kind: 'vertical', id: 'notes', scope: live });
    expect([...boundOfferedKeys(sql, offers, peerCallerAt(peers, caller))]).toEqual(['person:read']);
    // Its declared key was never seated here; the bound contract's alone makes its calls answer.
    expect(peerGrantsStatus(sql, 't2', peers, offers)).toEqual([{ vertical: 'notes', calls: 'on', held: ['person:read'] }]);
    // #4631: a version that drops the entry keeps the name the binding recorded, at the door and in
    // the reconcile, so the install's markers, keys and switch stay where they were written.
    applyContractBindings(sql, {
      scopeId: S, bindings: [{ callerScopeId: live, vertical: 'acme/notes', tenantSlug: 'acme', contracts: [CONTRACT] }], peers: new Map(), offers, at: 't3',
    });
    expect(admitPeer(sql, new Map(), peerCallerAt(new Map(), caller), 'person/list', offers)).toMatchObject({ id: 'notes' });
    expect(peerGrantsStatus(sql, 't4', new Map(), offers)).toEqual([{ vertical: 'notes', calls: 'on', held: ['person:read'] }]);
    // The name is the install's: another install of the same app is read under its own and refused.
    expect(() => admitPeer(sql, new Map(), { ...caller, scope: scopeIdOf.parse(ulid()) }, 'person/list', offers)).toThrow(/not a declared peer/);
    // A person question (D-96) is read under the same name, so a switch pulled under it refuses that too.
    const person = collectOffers([{ offers: [offerSpec.parse({ contract: PERSON_CONTRACT_OFFER, operations: ['person/resolve'], permissions: ['person:read'] })] }]);
    const asks = { ...peerCallerAt(new Map(), caller), asks: 'person' as const };
    expect(admitPeer(sql, new Map(), asks, 'person/resolve', person)).toEqual({ kind: 'vertical', id: 'notes', scope: live, asks: 'person' });
    switchPeer(sql, { vertical: 'notes', scopeId: S, to: 'off', at: '2026-12-17T00:00:00.000Z' });
    expect(() => admitPeer(sql, new Map(), asks, 'person/resolve', person)).toThrow(/switched off/);
  });
});

describe('resolveVerticalInstanceFrom (#1706)', () => {
  const T = tenantIdOf.parse(ulid());
  const U = tenantIdOf.parse(ulid());
  const exact = { id: T, slug: null };
  // Each row is provisioned a second after the one before, so the earliest is the first made.
  let made = 0;
  const row = (over: Partial<VerticalInstanceCandidate> = {}): VerticalInstanceCandidate => ({
    id: scopeIdOf.parse(ulid()),
    tenantId: T,
    vertical: 'acme/crm',
    status: 'active',
    kind: 'default',
    forkedFrom: null,
    parentScopeId: null,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, made++)).toISOString(),
    ...over,
  });

  it('uses the marked people master alone, with no fallback from a stale or foreign choice', () => {
    const tenant = { id: T, slug: 'acme' };
    const bare = row({ vertical: 'crm' });
    const pinned = row();
    const foreign = row({ tenantId: U });
    const scopes = [bare, pinned, foreign];
    const pick = (target: VerticalInstanceCandidate) => ({ vertical: target.vertical!, targetScopeId: target.id, invalidated: false });
    expect(peopleMasterAppIn(scopes, tenant, 'crm')).toBe('crm');
    expect(peopleMasterAppIn([pinned], tenant, 'crm')).toBe('acme/crm');
    expect(peopleMasterAppIn(scopes, tenant, 'crm', pick(bare))).toBe('crm');
    expect(peopleMasterAppIn(scopes, tenant, 'crm', pick(pinned))).toBe('acme/crm');
    expect(peopleMasterAppIn(scopes, tenant, 'crm', pick(foreign))).toBeNull();
    expect(peopleMasterAppIn(scopes, tenant, 'crm', { ...pick(pinned), invalidated: true })).toBeNull();
    expect(peopleMasterAppIn([bare], tenant, 'crm', pick(pinned))).toBeNull();
  });

  it('exactly one primary, active instance of that vertical in that tenant resolves', () => {
    const only = row();
    expect(resolveVerticalInstanceFrom([only], exact, 'acme/crm')).toEqual({
      outcome: 'resolved',
      instance: { tenantId: T, scopeId: only.id, vertical: 'acme/crm' },
    });
  });

  it('never counts another tenant’s, a preview, a fork, a child, a suspended or an archived one', () => {
    const noise = [
      row({ tenantId: U }),
      row({ parentScopeId: scopeIdOf.parse(ulid()) as ScopeId, scopeType: 'project' }),
      row({ kind: 'preview' }),
      row({ forkedFrom: scopeIdOf.parse(ulid()) as ScopeId }),
      row({ status: 'suspended' }),
      row({ status: 'archived' }),
      row({ status: 'provisioning' }),
      row({ vertical: 'acme/other' }),
    ];
    expect(resolveVerticalInstanceFrom(noise, exact, 'acme/crm')).toEqual({
      outcome: 'not-installed',
      tenantId: T,
      vertical: 'acme/crm',
    });
    expect(resolveVerticalInstanceFrom([...noise, row()], exact, 'acme/crm').outcome).toBe('resolved');
  });

  it('of several live installs, the home scope answers: the earliest made, then the lowest id (#3625)', () => {
    const home = row();
    const later = row();
    expect(resolveVerticalInstanceFrom([later, home], exact, 'acme/crm')).toEqual({
      outcome: 'resolved',
      instance: { tenantId: T, scopeId: home.id, vertical: 'acme/crm' },
      among: 2,
    });
    const [low, high] = [row(), row()].map((r) => ({ ...r, createdAt: home.createdAt })).sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(resolveVerticalInstanceFrom([high!, low!], exact, 'acme/crm')).toMatchObject({ instance: { scopeId: low!.id } });
  });

  it('a home scope that is not active is not stood in for: the rest are ambiguous', () => {
    const home = row({ status: 'suspended' });
    expect(resolveVerticalInstanceFrom([home, row(), row()], exact, 'acme/crm')).toEqual({
      outcome: 'ambiguous',
      tenantId: T,
      vertical: 'acme/crm',
      count: 2,
    });
    // An archived one is no home: the earliest live install takes the role.
    const next = row();
    expect(resolveVerticalInstanceFrom([row({ status: 'archived', createdAt: home.createdAt }), next, row()], exact, 'acme/crm'))
      .toMatchObject({ instance: { scopeId: next.id } });
  });

  it('an explicit binding chooses exactly its live, same-tenant primary scope', () => {
    const other = row(); // the home scope, made first
    const chosen = row();
    expect(resolvePeerInstanceFrom([other, chosen], exact, 'acme/crm', chosen.id)).toEqual({
      outcome: 'resolved', instance: { tenantId: T, scopeId: chosen.id, vertical: 'acme/crm' },
    });
    expect(resolvePeerInstanceFrom([other, chosen], exact, 'acme/crm', null)).toMatchObject({ instance: { scopeId: other.id } });
    // A child is the target of a binding made for a contract alone (D-94), and never without its live parent.
    const child = row({ parentScopeId: other.id, scopeType: 'project' });
    const bound = (scopes: ReturnType<typeof row>[], contractBound: boolean) => resolvePeerInstanceFrom(scopes, exact, 'acme/crm', child.id, false, contractBound).outcome;
    expect([bound([other, child], false), bound([other, child], true), bound([child], true), bound([{ ...other, status: 'suspended' }, child], true)])
      .toEqual(['bound-unavailable', 'resolved', 'bound-unavailable', 'bound-unavailable']);
  });

  it('a stale binding never falls back to a remaining live instance', () => {
    const chosen = row({ status: 'suspended' });
    const other = row();
    const expected = { outcome: 'bound-unavailable', tenantId: T, vertical: 'acme/crm', targetScopeId: chosen.id };
    expect(resolvePeerInstanceFrom([chosen, other], exact, 'acme/crm', chosen.id)).toEqual(expected);
    expect(resolvePeerInstanceFrom([other], exact, 'acme/crm', chosen.id)).toEqual(expected);
    expect(resolvePeerInstanceFrom([row({ ...chosen, tenantId: U, status: 'active' }), other], exact, 'acme/crm', chosen.id)).toEqual(expected);
    expect(resolvePeerInstanceFrom([row({ ...chosen, status: 'active', vertical: 'acme/other' }), other], exact, 'acme/crm', chosen.id)).toEqual(expected);
    expect(resolvePeerInstanceFrom([row({ ...chosen, status: 'active', kind: 'preview' }), other], exact, 'acme/crm', chosen.id)).toEqual(expected);
    expect(resolvePeerInstanceFrom([row({ ...chosen, status: 'active' }), other], exact, 'acme/crm', chosen.id).outcome).toBe('resolved');
    expect(resolvePeerInstanceFrom([row({ ...chosen, status: 'active' }), other], exact, 'acme/crm', chosen.id, true)).toEqual(expected);
  });

  it('a call that names a scope reaches that scope or nothing, with one answer for every refusal (D-96)', () => {
    const home = row();
    const second = row();
    const child = row({ parentScopeId: home.id, scopeType: 'project' });
    const suspended = row({ status: 'suspended' });
    const orphan = row({ parentScopeId: suspended.id, scopeType: 'project' });
    const unreachable = [row({ tenantId: U }), row({ vertical: 'acme/other' }), row({ kind: 'preview' }), suspended, orphan];
    const all = [home, second, child, ...unreachable];
    const reach = (named: string, bound: string | null = null, invalidated = false, name = 'acme/crm', scopes = all) => {
      const r = resolveNamedPeerScopeFrom(scopes, { id: T, slug: 'acme' }, name, named, bound, invalidated);
      if (r.outcome !== 'resolved') expect(r).toEqual({ outcome: 'not-installed', tenantId: T, vertical: name });
      return r.outcome === 'resolved' ? r.instance.scopeId : null;
    };
    // Unbound: any live install and a live child of one, though a call by name would reach the home scope.
    expect([home, second, child].map((s) => reach(s.id))).toEqual([home.id, second.id, child.id]);
    expect([...unreachable.map((s) => s.id), ulid()].map((id) => reach(id))).toEqual([null, null, null, null, null, null]);
    // Bound: that install and what is under it, and nothing once the binding ended.
    expect([home, child, second].map((s) => reach(s.id, home.id))).toEqual([home.id, child.id, null]);
    expect([home, child].map((s) => reach(s.id, child.id))).toEqual([null, child.id]);
    expect(reach(home.id, home.id, true)).toBeNull();
    // The bare name reaches the tenant's pinned install, until an app registered as exactly that name is live.
    const bare = row({ vertical: 'crm' });
    expect(reach(home.id, null, false, 'crm')).toBe(home.id);
    expect([home, bare].map((s) => reach(s.id, null, false, 'crm', [...all, bare]))).toEqual([null, bare.id]);
    // D-96 (#3436): the install a caller serves, reached for a person question only where nothing else lets it name it.
    const via = (named: string, serving: string | null, bound: string | null = home.id) => {
      const r = resolveNamedPeerScopeFrom(all, { id: T, slug: 'acme' }, 'acme/crm', named, bound, false, serving);
      return r.outcome === 'resolved' ? `${r.instance.scopeId}${r.via ? `:${r.via}` : ''}` : null;
    };
    expect(via(second.id, second.id)).toBe(`${second.id}:serving`);
    expect(via(home.id, home.id)).toBe(home.id); // bound to it: every contract it bound, not the person question alone
    // Unbound, naming the install it serves: the person question, even where it could name it anyway.
    expect([via(home.id, home.id, null), via(home.id, null, null)]).toEqual([`${home.id}:serving`, home.id]);
    expect([via(second.id, home.id), via(second.id, null), via(child.id, child.id, second.id), via(suspended.id, suspended.id)]).toEqual([null, null, null, null]);
  });
});

describe('peerBindingName — the one name a binding to an app is written under', () => {
  const name = (declared: string[], how: { asked?: string; elsewhere?: string[] } = {}) =>
    peerBindingName({ app: 'acme/rack', tenantSlug: 'acme', declared, ...how });
  it.each([
    ['the bare name the caller declares', ['todo', 'rack'], {}, 'rack'],
    ['the registered name, where it declares both', ['rack', 'acme/rack'], {}, 'acme/rack'],
    ['the registered name, where it declares neither', ['todo', 'other/rack'], {}, 'acme/rack'],
    ['the registered name, where the bare one already means another app to it', ['rack'], { elsewhere: ['rack'] }, 'acme/rack'],
    ['the declared name a person picked by', ['rack', 'acme/rack'], { asked: 'rack' }, 'rack'],
    ['the declared name, over an undeclared one a person picked by', ['rack'], { asked: 'acme/rack' }, 'rack'],
    ['the name picked by, where the version declares none for the app', [], { asked: 'rack' }, 'rack'],
  ] as const)('%s', (_, declared, how, expected) => {
    expect(name([...declared], how as Parameters<typeof name>[1])).toBe(expected);
  });
});

describe('a tenant-pinned registration is the same peer vertical, in its own tenant only (#2252)', () => {
  const T2 = tenantIdOf.parse(ulid());
  const own = { id: T2, slug: 't-abc' };
  let made = 0;
  const scope = (vertical: string): VerticalInstanceCandidate => ({
    id: scopeIdOf.parse(ulid()),
    tenantId: T2,
    vertical,
    status: 'active',
    kind: '',
    forkedFrom: null,
    parentScopeId: null,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, made++)).toISOString(),
  });

  it('a bare declared name reaches its exact spelling and this tenant\'s pinned one, nothing else', () => {
    expect(peerVerticalSpellings('crm', 't-abc')).toEqual(['crm', 't-abc/crm']);
    expect(samePeerVertical('t-abc/crm', 'crm', 't-abc')).toBe(true);
    expect(samePeerVertical('crm', 'crm', 't-abc')).toBe(true);
    // Another tenant's listed vertical is another vertical.
    expect(samePeerVertical('acme/crm', 'crm', 't-abc')).toBe(false);
    // Never the reverse: a declared prefixed name does not reach a bare registration.
    expect(samePeerVertical('crm', 't-abc/crm', 't-abc')).toBe(false);
    expect(samePeerVertical('crm', 'acme/crm', 't-abc')).toBe(false);
    // A slug that merely ends the same way.
    expect(samePeerVertical('t-abc/my-crm', 'crm', 't-abc')).toBe(false);
    // Read with no tenant slug, names match exactly.
    expect(samePeerVertical('t-abc/crm', 'crm', null)).toBe(false);
    expect(samePeerVertical('t-abc/crm', 'crm', '')).toBe(false);
    // Empty strings match nothing.
    expect(peerVerticalSpellings('', 't-abc')).toEqual([]);
    expect(samePeerVertical('', '', 't-abc')).toBe(false);
    expect(samePeerVertical('t-abc/', '', 't-abc')).toBe(false);
    expect(samePeerVertical(null, 'crm', 't-abc')).toBe(false);
  });

  it('resolves the declared bare name to the one pinned install', () => {
    const only = scope('t-abc/crm');
    expect(resolveVerticalInstanceFrom([only, scope('t-abc/other')], own, 'crm')).toEqual({
      outcome: 'resolved',
      instance: { tenantId: T2, scopeId: only.id, vertical: 'crm' },
    });
    expect(resolvePeerInstanceFrom([only], own, 'crm', only.id)).toMatchObject({ outcome: 'resolved' });
  });

  it('never resolves another tenant\'s prefix, or a declared prefixed name to a bare install', () => {
    const foreign = scope('acme/crm');
    expect(resolveVerticalInstanceFrom([foreign], own, 'crm').outcome).toBe('not-installed');
    expect(resolvePeerInstanceFrom([foreign], own, 'crm', foreign.id).outcome).toBe('bound-unavailable');
    expect(resolveVerticalInstanceFrom([scope('crm')], own, 'acme/crm').outcome).toBe('not-installed');
  });

  it('an exact install wins over the pinned one, so a tenant running both still resolves; a binding chooses either', () => {
    const bare = scope('crm');
    const pinned = scope('t-abc/crm');
    expect(resolveVerticalInstanceFrom([pinned, bare], own, 'crm')).toEqual({
      outcome: 'resolved',
      instance: { tenantId: T2, scopeId: bare.id, vertical: 'crm' },
    });
    // A tenant running the exact one and another tenant's `acme/crm` resolves as before.
    expect(resolveVerticalInstanceFrom([bare, scope('acme/crm')], own, 'crm')).toMatchObject({ outcome: 'resolved' });
    expect(resolvePeerInstanceFrom([bare, pinned], own, 'crm', pinned.id)).toMatchObject({
      outcome: 'resolved', instance: { scopeId: pinned.id },
    });
  });

  it('two pinned installs answer the earlier, the home scope, until another is bound', () => {
    const a = scope('t-abc/crm');
    const b = scope('t-abc/crm');
    expect(resolveVerticalInstanceFrom([b, a], own, 'crm')).toMatchObject({ outcome: 'resolved', instance: { scopeId: a.id } });
    expect(resolvePeerInstanceFrom([a, b], own, 'crm', b.id)).toMatchObject({ outcome: 'resolved', instance: { scopeId: b.id } });
  });

  it('the door: a declaration naming the caller\'s registered spelling wins, then this tenant\'s pin; a foreign prefix is refused', () => {
    const { sql } = fresh();
    const declare = (...names: string[]) =>
      collectPeers([{ peers: names.map((vertical) => peerSpec.parse({ vertical, operations: ['doc/list'], permissions: ['doc:read'] })) }]);
    const at = (peers: ReturnType<typeof declare>, vertical: string, tenantSlug?: string) =>
      admitPeer(sql, peers, peerCallerAt(peers, { vertical, scope: callerScope, ...(tenantSlug ? { tenantSlug } : {}) }), 'doc/list');
    // A pinned caller meets the bare slug its target declares, keyed by the declared name.
    expect(at(declare('crm'), 't-abc/crm', 't-abc')).toEqual({ kind: 'vertical', id: 'crm', scope: callerScope });
    // The slug is never recorded: the caller the door reads carries none.
    expect(peerCallerAt(declare('crm'), { vertical: 't-abc/crm', scope: callerScope, tenantSlug: 't-abc' }))
      .toEqual({ vertical: 'crm', scope: callerScope });
    // A target declaring the full pinned spelling keeps working, with or without the slug.
    expect(at(declare('t-abc/crm'), 't-abc/crm', 't-abc')).toMatchObject({ id: 't-abc/crm' });
    expect(at(declare('t-abc/crm'), 't-abc/crm')).toMatchObject({ id: 't-abc/crm' });
    // Both declared: the registered spelling wins.
    expect(at(declare('crm', 't-abc/crm'), 't-abc/crm', 't-abc')).toMatchObject({ id: 't-abc/crm' });
    // Another tenant's listed vertical is not the declared `crm`, and gets no seat.
    expect(() => at(declare('crm'), 'acme/crm', 't-abc')).toThrow(/not a declared peer/);
    // Without the platform's slug (an older router or drain), the door matches exactly, as before.
    expect(() => at(declare('crm'), 't-abc/crm')).toThrow(/not a declared peer/);
    // Never the reverse: a bare caller does not meet a declared pinned spelling.
    expect(() => at(declare('t-abc/crm'), 'crm', 't-abc')).toThrow(/not a declared peer/);
  });
});

describe('#2263: the status read is bounded by the running declaration, as the checker is', () => {
  const NOW = '2026-09-22T00:00:00.000Z';
  const NO_OFFERS = collectOffers([]);
  const declaredWith = (permissions: string[]) => collectPeers([manifest([{ vertical: CALLER, operations: [], permissions }])]);
  const seated = (permissions: string[]) => {
    const { db, sql } = fresh();
    for (const seat of peerSeats(declaredWith(permissions), S)) {
      const st = seatScopeTuple(seat.subject, seat.relation, seat.object, null);
      db.prepare(st.sql).run(...st.params);
    }
    return sql;
  };

  it('a declared key held live reads on', () => {
    expect(peerGrantsStatus(seated(['doc:read', 'doc:write']), NOW, declaredWith(['doc:read']), NO_OFFERS)).toEqual([
      { vertical: CALLER, calls: 'on', held: ['doc:read'] },
    ]);
  });

  it('a peer whose only live grants are keys the declaration dropped reads ungranted', () => {
    expect(peerGrantsStatus(seated(['doc:write']), NOW, declaredWith(['doc:read']), NO_OFFERS)).toEqual([
      { vertical: CALLER, calls: 'ungranted', held: [] },
    ]);
  });

  it('a peer the running code no longer declares reads ungranted, though its grants remain', () => {
    expect(peerGrantsStatus(seated(['doc:read']), NOW, new Map(), NO_OFFERS)).toEqual([{ vertical: CALLER, calls: 'ungranted', held: [] }]);
  });

  it('a switched-off peer reads off whatever the declaration says', () => {
    const sql = seated(['doc:read']);
    switchPeer(sql, { vertical: CALLER, scopeId: S, to: 'off', at: NOW });
    expect(peerGrantsStatus(sql, NOW, new Map(), NO_OFFERS)).toEqual([{ vertical: CALLER, calls: 'off', held: [] }]);
  });
});
