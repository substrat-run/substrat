import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { principalId, type PrincipalId } from '@substrat-run/contracts';
import { errorCodeOf } from '@substrat-run/contracts';
import { SHAPE_MARKER_READS_PER_ROW, SHAPE_RETIRE_CONFIRMS_MAX } from '../src/entity-grant-shape.js';
import { SHAPE_MARKER_INDEX_DDL, grantEntityShapeIn, grantEntityShapeOnceIn, grantEntityShapeUnheldIn, shapeTopUpBatch, topUpEntityGrantShapes, ulid, writeExplicitTupleIn, type ShapeCursor, type SwitchSql } from '../src/index.js';

/**
 * The declared shape's reconcile (#2071), over a bare `_substrat_tuples`. The edges the
 * contract suite drives end to end on both adapters are here one by one: who counts as a
 * holder, what a tombstone keeps, the run-once backfill, and the batch bound.
 */
describe('a declared entity-grant shape, topped up (#2071)', () => {
  const T = ulid();
  const S = ulid();
  const NOW = '2026-10-06T00:00:00.000Z';
  const OLD = ['emp:read', 'emp:report'];
  const GROWN = [...OLD, 'emp:cancel'];

  const fresh = () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE _substrat_tuples (
      subject TEXT NOT NULL, relation TEXT NOT NULL, object TEXT NOT NULL,
      expires_at TEXT, revoked_at TEXT, PRIMARY KEY (subject, relation, object)
    )`);
    db.exec(SHAPE_MARKER_INDEX_DDL);
    db.exec(`CREATE TABLE _substrat_outbox (
      id TEXT PRIMARY KEY, type TEXT, schema_version INTEGER, occurred_at TEXT, tenant_id TEXT,
      scope_id TEXT, actor TEXT, entity_type TEXT, entity_id TEXT, pii_class TEXT, subject_id TEXT,
      authorization TEXT, impersonation TEXT, operation TEXT, version TEXT, caused_by TEXT,
      invocation_id TEXT, entity_seq INTEGER, payload TEXT
    )`);
    const sql: SwitchSql = {
      all: (q, ...p) => db.prepare(q).all(...p) as Record<string, unknown>[],
      run: (q, ...p) => {
        db.prepare(q).run(...p);
      },
    };
    const keysOf = (who: PrincipalId, id: string) =>
      (
        db
          .prepare(
            `SELECT relation FROM _substrat_tuples WHERE subject = ? AND object = ? AND revoked_at IS NULL
              AND substr(relation, 1, 8) = 'granted:' ORDER BY relation`,
          )
          .all(`principal:${who}`, `employee:${id}`) as { relation: string }[]
      ).map((r) => r.relation.slice('granted:'.length));
    const shape = (who: PrincipalId, id: string, keys = OLD) => {
      grantEntityShapeIn(sql, who, { entityType: 'employee', entityId: id }, keys);
    };
    const tuple = (who: PrincipalId, relation: string, id: string, revokedAt: string | null = null) =>
      db
        .prepare('INSERT OR REPLACE INTO _substrat_tuples (subject, relation, object, revoked_at) VALUES (?, ?, ?, ?)')
        .run(`principal:${who}`, relation, `employee:${id}`, revokedAt);
    // A pass, answered by the events it wrote: each top-up and each retirement is one, so they
    // are what it did.
    const events = () => (db.prepare('SELECT count(*) AS n FROM _substrat_outbox').get() as { n: number }).n;
    const run = (shapes: unknown[], limit = 500) => {
      const before = events();
      const result = topUpEntityGrantShapes(sql, {
        tenantId: T,
        scopeId: S,
        shapes: shapes as never,
        now: NOW,
        limit,
        mintEventId: () => ulid(),
        version: 'v-test',
      });
      const rows = db.prepare('SELECT type, payload FROM _substrat_outbox ORDER BY rowid LIMIT -1 OFFSET ?').all(before) as {
        type: string;
        payload: string;
      }[];
      const of = (type: string) => rows.filter((r) => r.type === type).map((r) => JSON.parse(r.payload));
      const toppedUp = of('entity.grants-topped-up') as { principal: string; entity: unknown; added: string[] }[];
      const retired = of('entity.grants-retired') as { principal: string; entity: unknown; removed: string[] }[];
      expect(rows).toHaveLength(toppedUp.length + retired.length);
      expect(result).toMatchObject({ toppedUp: toppedUp.length, retired: retired.length });
      return { toppedUp, retired, done: result.next === null };
    };
    const pass = (shapes: unknown[], limit = 500) => run(shapes, limit).toppedUp;
    const topUp = (permissions = GROWN, limit?: number) => pass([{ entityType: 'employee', permissions, bootstrap: true }], limit);
    return { db, sql, keysOf, shape, tuple, topUp, pass, run };
  };
  const who = () => principalId.parse(ulid());
  /**
   * One pass at `after`, with the rows its marker walks (`read`) and backfill reads fetched, and
   * the markers its backfill wrote.
   */
  const step = (t: ReturnType<typeof fresh>, shapes: readonly unknown[], limit: number, after: ShapeCursor | null) => {
    let [read, backfillRead, marks] = [0, 0, 0];
    const sql: SwitchSql = {
      all: (q, ...p) => {
        const rows = t.sql.all(q, ...p);
        if (q.includes('(m.object, m.subject) > (?, ?)')) read += rows.length;
        if (/\(t\.object, t\.relation, t\.subject\) > \(\?, \?, \?\)|^SELECT e\./.test(q.trim())) backfillRead += rows.length;
        return rows;
      },
      run: (q, ...p) => {
        if (q.startsWith('INSERT OR IGNORE') && p[1] === 'bootstrap') marks++;
        t.sql.run(q, ...p);
      },
    };
    const r = topUpEntityGrantShapes(sql, { tenantId: T, scopeId: S, shapes: shapes as never, now: NOW, limit, after, mintEventId: () => ulid(), version: null });
    return { ...r, read, backfillRead, marks };
  };

  it('a holder granted the old shape is given the key the shape gained, and the result says so', () => {
    const t = fresh();
    const anna = who();
    t.shape(anna, 'e1');
    expect(t.topUp()).toEqual([{ principal: anna, entity: { entityType: 'employee', entityId: 'e1' }, added: ['emp:cancel'] }]);
    expect(t.keysOf(anna, 'e1')).toEqual(['emp:cancel', 'emp:read', 'emp:report']);
  });

  it('each top-up is one kernel event on the entity, stamped with the deploy and no operation', () => {
    const t = fresh();
    t.shape(who(), 'e1');
    t.topUp();
    expect(t.db.prepare('SELECT type, entity_type, entity_id, actor, operation, authorization, version FROM _substrat_outbox').all()).toEqual([
      {
        type: 'entity.grants-topped-up',
        entity_type: 'employee',
        entity_id: 'e1',
        actor: JSON.stringify({ system: '@substrat-run/kernel' }),
        operation: null,
        authorization: null,
        version: 'v-test',
      },
    ]);
  });

  it('a second run tops up nobody', () => {
    const t = fresh();
    t.shape(who(), 'e1');
    t.topUp();
    expect(t.topUp()).toEqual([]);
  });

  it('a key revoked from the holder there stays revoked, while the other added key arrives', () => {
    const t = fresh();
    const anna = who();
    t.shape(anna, 'e1');
    t.tuple(anna, 'granted:emp:cancel', 'e1', NOW); // taken back before the shape gained it here
    expect(t.topUp([...GROWN, 'emp:sign'])).toEqual([
      { principal: anna, entity: { entityType: 'employee', entityId: 'e1' }, added: ['emp:sign'] },
    ]);
    expect(t.keysOf(anna, 'e1')).toEqual(['emp:read', 'emp:report', 'emp:sign']);
  });

  it('...and a holder whose only missing key is revoked is not topped up at all', () => {
    const t = fresh();
    const anna = who();
    t.shape(anna, 'e1');
    t.tuple(anna, 'granted:emp:cancel', 'e1', NOW);
    expect(t.topUp()).toEqual([]);
  });

  it('someone granted ONE key of the shape is not a holder, and is not escalated', () => {
    const t = fresh();
    t.topUp(); // the backfill has run: the shape is in force here
    const manager = who();
    t.tuple(manager, 'granted:emp:read', 'e1');
    expect(t.topUp()).toEqual([]);
    expect(t.keysOf(manager, 'e1')).toEqual(['emp:read']);
  });

  it('a tombstoned marker stops the top-ups for that holder; a live one beside it is topped up', () => {
    const t = fresh();
    const [anna, bo] = [who(), who()];
    t.shape(anna, 'e1');
    t.shape(bo, 'e2');
    t.tuple(anna, 'bootstrap', 'e1', NOW);
    expect(t.topUp().map((u) => u.principal)).toEqual([bo]);
    expect(t.keysOf(anna, 'e1')).toEqual(OLD);
  });

  describe('given once, as a door does at every sign-in', () => {
    const once = (t: ReturnType<typeof fresh>, anna: PrincipalId) =>
      grantEntityShapeOnceIn(t.sql, anna, { entityType: 'employee', entityId: 'e1' }, OLD);

    it('grants the whole shape the first time, and nothing after', () => {
      const t = fresh();
      const anna = who();
      expect(once(t, anna)).toBe(true);
      expect(t.keysOf(anna, 'e1')).toEqual(OLD);
      expect(once(t, anna)).toBe(false);
    });

    it.each([
      ['a key', 'granted:emp:read', ['emp:report']],
      ['the marker', 'bootstrap', OLD],
    ])('does not bring back %s a revoke took', (_label, relation, left) => {
      const t = fresh();
      const anna = who();
      once(t, anna);
      t.tuple(anna, relation, 'e1', NOW);
      expect(once(t, anna)).toBe(false);
      expect(t.keysOf(anna, 'e1')).toEqual(left);
    });
  });

  describe('given only on a record nobody holds it on, as an open sign-up does (#3378)', () => {
    const unheld = (t: ReturnType<typeof fresh>, who: PrincipalId) =>
      grantEntityShapeUnheldIn(t.sql, who, { entityType: 'employee', entityId: 'e1' }, OLD);

    it('grants a fresh record whole, and refuses it to a second person', () => {
      const t = fresh();
      const anna = who();
      const bo = who();
      expect(unheld(t, anna)).toBe(true);
      expect(t.keysOf(anna, 'e1')).toEqual(OLD);
      expect(unheld(t, bo)).toBe(false);
      expect(t.keysOf(bo, 'e1')).toEqual([]);
    });

    it.each([
      ['a live key someone holds', 'granted:emp:report', null],
      ['a tombstoned marker', 'bootstrap', NOW],
    ])('refuses a record with %s', (_label, relation, revokedAt) => {
      const t = fresh();
      const bo = who();
      t.tuple(who(), relation, 'e1', revokedAt);
      expect(unheld(t, bo)).toBe(false);
      expect(t.keysOf(bo, 'e1')).toEqual([]);
    });
  });

  it('the shape is matched by entity type: a marker on another type is not topped up', () => {
    const t = fresh();
    const anna = who();
    t.shape(anna, 'e1');
    expect(t.pass([{ entityType: 'emp', permissions: GROWN, bootstrap: true }])).toEqual([]);
  });

  /**
   * A SHARING shape (no `bootstrap`) is reached through `ctx.grant`, so a person holding all of
   * it is a sharee. Reconciling it would mark them a holder and hand them what the shape gains.
   */
  describe('a sharing shape is never reconciled', () => {
    const sharing = (permissions: string[]) => [{ entityType: 'employee', permissions }];

    it('a marked holder is not topped up through it', () => {
      const t = fresh();
      const anna = who();
      t.shape(anna, 'e1');
      expect(t.pass(sharing(GROWN))).toEqual([]);
      expect(t.keysOf(anna, 'e1')).toEqual(OLD);
    });

    it('a full sharee is not backfilled by it, so a later bootstrap pass of the grown shape does not reach them', () => {
      const t = fresh();
      const sharee = who();
      for (const k of OLD) t.tuple(sharee, `granted:${k}`, 'e1');
      t.pass(sharing(OLD));
      expect(t.db.prepare("SELECT count(*) AS n FROM _substrat_tuples WHERE relation = 'bootstrap'").get()).toEqual({ n: 0 });
      expect(t.pass(sharing(GROWN))).toEqual([]);
      expect(t.keysOf(sharee, 'e1')).toEqual(OLD);
    });

    it('beside a bootstrap shape in the same call, only the bootstrap one is topped up', () => {
      const t = fresh();
      const anna = who();
      t.shape(anna, 'e1');
      const list = who();
      t.db.prepare('INSERT INTO _substrat_tuples (subject, relation, object) VALUES (?, ?, ?)').run(`principal:${list}`, 'bootstrap', 'list:l1');
      expect(
        t.pass([
          { entityType: 'employee', permissions: GROWN, bootstrap: true },
          { entityType: 'list', permissions: ['list:contribute'] },
        ]).map((u) => u.principal),
      ).toEqual([anna]);
    });
  });

  /**
   * The backfill marks people granted before markers existed — from PROVENANCE, the shape's
   * declared `holder`, never from which keys someone holds (Codex on #2081: with a one-key shape,
   * a delegated grant of that key IS the whole shape).
   */
  describe('the backfill: people granted before markers existed', () => {
    const markers = (t: ReturnType<typeof fresh>) =>
      (t.db.prepare("SELECT subject, object FROM _substrat_tuples WHERE relation = 'bootstrap' ORDER BY subject, object").all() as {
        subject: string;
        object: string;
      }[]).map((r) => `${r.subject} ${r.object}`);
    const own = (permissions: string[], limit?: number) => (t: ReturnType<typeof fresh>) =>
      t.pass([{ entityType: 'owner', permissions, bootstrap: true, holder: 'self' }], limit);
    const ownTuple = (t: ReturnType<typeof fresh>, who: PrincipalId, key: string, ownerId: string, revokedAt: string | null = null) =>
      t.db
        .prepare('INSERT INTO _substrat_tuples (subject, relation, object, revoked_at) VALUES (?, ?, ?, ?)')
        .run(`principal:${who}`, `granted:${key}`, `owner:${ownerId}`, revokedAt);

    describe("holder: 'self' — the entity id is the principal", () => {
      it('a person holding a key of the shape on their OWN record is marked, and topped up when it grows', () => {
        const t = fresh();
        const anna = who();
        ownTuple(t, anna, 'list:manage', anna);
        expect(own(['list:manage'])(t)).toEqual([]);
        expect(markers(t)).toEqual([`principal:${anna} owner:${anna}`]);
        expect(own(['list:manage', 'list:trash'])(t).map((u) => u.added)).toEqual([['list:trash']]);
      });

      it('a one-key grant DELEGATED on someone else’s record is not marked — though it is the whole shape', () => {
        const t = fresh();
        const [anna, bo] = [who(), who()];
        ownTuple(t, bo, 'list:manage', anna); // bo was ctx.granted anna's owner key
        own(['list:manage'])(t);
        expect(markers(t)).toEqual([]);
        expect(own(['list:manage', 'list:trash'])(t)).toEqual([]);
      });

      it('a tombstoned key on their own record is evidence they were given it, and stays tombstoned', () => {
        const t = fresh();
        const anna = who();
        ownTuple(t, anna, 'list:manage', anna, NOW);
        own(['list:manage'])(t);
        expect(markers(t)).toEqual([`principal:${anna} owner:${anna}`]);
        expect(own(['list:manage', 'list:trash'])(t).map((u) => u.added)).toEqual([['list:trash']]);
      });

      it('the shape may grow in the same release that adopts markers: the backfill reads no key set', () => {
        const t = fresh();
        const anna = who();
        ownTuple(t, anna, 'list:manage', anna);
        expect(own(['list:manage', 'list:trash'])(t).map((u) => u.added)).toEqual([['list:trash']]);
      });
    });

    describe('holder: a column of the vertical’s own table', () => {
      const shape = (permissions = GROWN, limit?: number) => (t: ReturnType<typeof fresh>) =>
        t.pass(
          [{ entityType: 'employee', permissions, bootstrap: true, holder: { table: 'hr_employees', idColumn: 'id', principalColumn: 'principal_ref' } }],
          limit,
        );
      const employees = (t: ReturnType<typeof fresh>, rows: [string, string | null][]) => {
        t.db.exec('CREATE TABLE IF NOT EXISTS hr_employees (id TEXT PRIMARY KEY, principal_ref TEXT)');
        for (const [id, p] of rows) t.db.prepare('INSERT INTO hr_employees (id, principal_ref) VALUES (?, ?)').run(id, p);
      };

      it('the person the record names is marked; a manager granted the whole shape on it is not', () => {
        const t = fresh();
        const [anna, manager] = [who(), who()];
        employees(t, [['e1', anna]]);
        t.tuple(anna, 'granted:emp:read', 'e1');
        for (const k of OLD) t.tuple(manager, `granted:${k}`, 'e1');
        expect(shape()(t).map((u) => u.principal)).toEqual([anna]);
        expect(markers(t)).toEqual([`principal:${anna} employee:e1`]);
        expect(t.keysOf(manager, 'e1')).toEqual(OLD);
      });

      it('a record with no principal, or whose principal holds nothing there, marks nobody', () => {
        const t = fresh();
        const anna = who();
        employees(t, [['e1', null], ['e2', anna]]);
        shape()(t);
        expect(markers(t)).toEqual([]);
      });

      it('a missing table leaves the backfill open, and it runs once the table exists', () => {
        const t = fresh();
        const anna = who();
        t.tuple(anna, 'granted:emp:read', 'e1');
        expect(shape()(t)).toEqual([]);
        employees(t, [['e1', anna]]);
        expect(shape()(t).map((u) => u.principal)).toEqual([anna]);
      });
    });

    it('a bootstrap shape with no `holder` gets no backfill: only people given it from now on', () => {
      const t = fresh();
      const anna = who();
      for (const k of OLD) t.tuple(anna, `granted:${k}`, 'e1');
      expect(t.topUp()).toEqual([]);
      expect(markers(t)).toEqual([]);
    });

    it('is bounded by the pass budget, resumes from the markers, and is recorded done on a short batch', () => {
      const t = fresh();
      const people = [0, 1, 2, 3, 4].map(() => who());
      for (const p of people) ownTuple(t, p, 'list:manage', p);
      const counts: number[] = [];
      for (let i = 0; i < 4; i++) {
        own(['list:manage'], 2)(t);
        counts.push(markers(t).length);
      }
      expect(counts).toEqual([2, 4, 5, 5]);
      // Done: a person granted on their own record AFTER it finished is not swept in.
      const late = who();
      ownTuple(t, late, 'list:manage', late);
      own(['list:manage'])(t);
      expect(markers(t)).toHaveLength(5);
    });

    describe("holder: 'grantee' — whoever holds a key of it on that type (#2083)", () => {
      const PORTAL = ['conv:read-own'];
      const portal = (permissions = PORTAL) => (t: ReturnType<typeof fresh>) =>
        t.pass([{ entityType: 'contact', permissions, bootstrap: true, holder: 'grantee' }]);
      const contactTuple = (t: ReturnType<typeof fresh>, p: PrincipalId, key: string, id: string, revokedAt: string | null = null) =>
        t.db
          .prepare('INSERT INTO _substrat_tuples (subject, relation, object, revoked_at) VALUES (?, ?, ?, ?)')
          .run(`principal:${p}`, `granted:${key}`, `contact:${id}`, revokedAt);

      it('every person holding a live key of it on a record of that type is marked — several on one record too', () => {
        const t = fresh();
        const [anna, bo] = [who(), who()];
        contactTuple(t, anna, 'conv:read-own', 'c1');
        contactTuple(t, bo, 'conv:read-own', 'c1');
        portal()(t);
        expect(markers(t)).toEqual([`principal:${anna} contact:c1`, `principal:${bo} contact:c1`].sort());
        // ...so a pre-existing holder receives the key the shape gains.
        expect(portal(['conv:read-own', 'conv:reply-own'])(t).map((u) => u.added)).toEqual([['conv:reply-own'], ['conv:reply-own']]);
      });

      it('a key taken back is no evidence: a person whose only key is tombstoned is not marked, and gains nothing', () => {
        const t = fresh();
        const anna = who();
        contactTuple(t, anna, 'conv:read-own', 'c1', NOW);
        portal()(t);
        expect(markers(t)).toEqual([]);
        expect(portal(['conv:read-own', 'conv:reply-own'])(t)).toEqual([]);
      });

      it('a key of another type, or another key on this type, marks nobody', () => {
        const t = fresh();
        const anna = who();
        contactTuple(t, anna, 'contact:read', 'c1');
        t.tuple(anna, 'granted:conv:read-own', 'e1'); // the shape's key, on an employee
        portal()(t);
        expect(markers(t)).toEqual([]);
      });

      it('a live retired key marks a legacy grantee for retirement and top-up; a tombstoned key does not', () => {
        const t = fresh();
        const [anna, bo] = [who(), who()];
        contactTuple(t, anna, 'conv:read-own', 'c1');
        contactTuple(t, bo, 'conv:read-own', 'c2', NOW);
        expect(t.run([{ entityType: 'contact', permissions: ['conv:reply-own'], retired: ['conv:read-own'], bootstrap: true, holder: 'grantee' }])).toEqual({
          retired: [{ principal: anna, entity: { entityType: 'contact', entityId: 'c1' }, removed: ['conv:read-own'] }],
          toppedUp: [{ principal: anna, entity: { entityType: 'contact', entityId: 'c1' }, added: ['conv:reply-own'] }],
          done: true,
        });
        expect(markers(t)).toEqual([`principal:${anna} contact:c1`]);
        expect(t.db.prepare("SELECT relation, revoked_at FROM _substrat_tuples WHERE subject = ? AND object = ? AND relation LIKE 'granted:%'").all(`principal:${anna}`, 'contact:c1')).toEqual([
          { relation: 'granted:conv:read-own', revoked_at: NOW },
          { relation: 'granted:conv:reply-own', revoked_at: null },
        ]);
        expect(t.db.prepare("SELECT relation, revoked_at FROM _substrat_tuples WHERE subject = ? AND object = ? AND relation LIKE 'granted:%'").all(`principal:${bo}`, 'contact:c2')).toEqual([
          { relation: 'granted:conv:read-own', revoked_at: NOW },
        ]);
        expect(t.run([{ entityType: 'contact', permissions: ['conv:reply-own'], retired: ['conv:read-own'], bootstrap: true, holder: 'grantee' }])).toEqual({
          retired: [],
          toppedUp: [],
          done: true,
        });
      });

      it('a current live key still finds a legacy grantee, including one with a tombstoned retired key', () => {
        const t = fresh();
        const anna = who();
        contactTuple(t, anna, 'conv:read-own', 'c1', NOW);
        contactTuple(t, anna, 'conv:reply-own', 'c1');
        expect(t.run([{ entityType: 'contact', permissions: ['conv:reply-own', 'conv:write-own'], retired: ['conv:read-own'], bootstrap: true, holder: 'grantee' }])).toEqual({
          retired: [],
          toppedUp: [{ principal: anna, entity: { entityType: 'contact', entityId: 'c1' }, added: ['conv:write-own'] }],
          done: true,
        });
        expect(markers(t)).toEqual([`principal:${anna} contact:c1`]);
      });

      it('a marked K-only holder keeps the marker, retires K and receives the current key', () => {
        const t = fresh();
        const anna = who();
        grantEntityShapeIn(t.sql, anna, { entityType: 'contact', entityId: 'c1' }, ['conv:read-own']);
        expect(t.run([{ entityType: 'contact', permissions: ['conv:reply-own'], retired: ['conv:read-own'], bootstrap: true, holder: 'grantee' }])).toEqual({
          retired: [{ principal: anna, entity: { entityType: 'contact', entityId: 'c1' }, removed: ['conv:read-own'] }],
          toppedUp: [{ principal: anna, entity: { entityType: 'contact', entityId: 'c1' }, added: ['conv:reply-own'] }],
          done: true,
        });
        expect(markers(t)).toEqual([`principal:${anna} contact:c1`]);
        expect(t.db.prepare("SELECT relation, revoked_at FROM _substrat_tuples WHERE subject = ? AND object = ? AND relation LIKE 'granted:%' ORDER BY relation").all(`principal:${anna}`, 'contact:c1')).toEqual([
          { relation: 'granted:conv:read-own', revoked_at: NOW },
          { relation: 'granted:conv:reply-own', revoked_at: null },
        ]);
        expect(t.run([{ entityType: 'contact', permissions: ['conv:reply-own', 'conv:write-own'], retired: ['conv:read-own'], bootstrap: true, holder: 'grantee' }]).toppedUp.map((e) => e.added)).toEqual([['conv:write-own']]);
        expect(t.db.prepare("SELECT revoked_at FROM _substrat_tuples WHERE subject = ? AND object = ? AND relation = 'granted:conv:read-own'").get(`principal:${anna}`, 'contact:c1')).toEqual({ revoked_at: NOW });
      });
    });
  });

  describe("a 'grantee' shape's keys are the shape grant's alone (#2083)", () => {
    const grantee = { entityType: 'contact', permissions: ['conv:read-own'], bootstrap: true, holder: 'grantee' };
    const contact = { entityType: 'contact', entityId: 'c1' };
    const refusal = (t: ReturnType<typeof fresh>, key: string, entity: { entityType: string; entityId: string } = contact) => {
      const sql: SwitchSql = { all: (q, ...p) => t.db.prepare(q).all(...p) as Record<string, unknown>[], run: () => undefined };
      try {
        writeExplicitTupleIn(sql, 'principal:test', `granted:${key}`, `${entity.entityType}:${entity.entityId}`, { kind: 'delegated' });
        return 'grantable';
      } catch (e) {
        return errorCodeOf(e);
      }
    };

    it('ctx.grant is refused a key of it on that entity type once a pass has carried the declaration', () => {
      const t = fresh();
      expect(refusal(t, 'conv:read-own')).toBe('grantable'); // before any reconcile: nothing declared here yet
      t.pass([grantee]);
      expect(refusal(t, 'conv:read-own')).toBe('permission_denied');
    });

    it('...while another key on the same type, and the same key on another type, stay grantable', () => {
      const t = fresh();
      t.pass([grantee]);
      expect(refusal(t, 'contact:read')).toBe('grantable');
      expect(refusal(t, 'conv:read-own', { entityType: 'conversation', entityId: 'v1' })).toBe('grantable');
    });

    it('a shape with any other holder, or a sharing shape, refuses nothing', () => {
      const t = fresh();
      t.pass([
        { ...grantee, holder: 'self' },
        { entityType: 'contact', permissions: ['conv:read-own'] },
      ]);
      expect(refusal(t, 'conv:read-own')).toBe('grantable');
    });

    it('the records follow the registry each pass carries: a declaration dropped, or a key dropped, stops refusing', () => {
      const t = fresh();
      t.pass([{ ...grantee, permissions: ['conv:read-own', 'conv:reply-own'] }]);
      expect(refusal(t, 'conv:reply-own')).toBe('permission_denied');
      t.pass([grantee]);
      expect([refusal(t, 'conv:read-own'), refusal(t, 'conv:reply-own')]).toEqual(['permission_denied', 'grantable']);
      t.pass([{ ...grantee, holder: undefined }]);
      expect(refusal(t, 'conv:read-own')).toBe('grantable');
    });

    it('a retired key remains protected when it leaves current permissions', () => {
      const t = fresh();
      t.pass([{ ...grantee, permissions: ['conv:reply-own'], retired: ['conv:read-own'] }]);
      expect([refusal(t, 'conv:read-own'), refusal(t, 'conv:reply-own')]).toEqual(['permission_denied', 'permission_denied']);
      expect(refusal(t, 'conv:write-own')).toBe('grantable');
    });
  });

  it('a pass tops up at most `limit` holders, and repeated passes reach everyone exactly once', () => {
    const t = fresh();
    const people = Array.from({ length: 5 }, (_, i) => {
      const p = who();
      t.shape(p, `e${i}`);
      return p;
    });
    const passes = [t.topUp(GROWN, 2), t.topUp(GROWN, 2), t.topUp(GROWN, 2), t.topUp(GROWN, 2)].map((r) => r.length);
    expect(passes).toEqual([2, 2, 1, 0]);
    for (const [i, p] of people.entries()) expect(t.keysOf(p, `e${i}`)).toEqual(['emp:cancel', 'emp:read', 'emp:report']);
  });

  /**
   * #2184: the platform's binding-shape gate needs to know which types a scope has bound, even
   * after a version drops `bind`: the reconcile answers its sticky `shape-bound` records.
   */
  it('answers on its last pass only every type the scope has ever bound, still after a version drops `bind` or the shape', () => {
    const t = fresh();
    t.db.exec('CREATE TABLE staff (id TEXT PRIMARY KEY, principal TEXT)');
    const binding = {
      entityType: 'employee',
      permissions: GROWN,
      bootstrap: true,
      holder: { table: 'staff', idColumn: 'id', principalColumn: 'principal' },
      bind: { permission: 'emp:invite' },
    };
    const plain = { entityType: 'note', permissions: ['note:read'], bootstrap: true };
    for (let i = 0; i < 3; i++) t.shape(who(), `e${i}`);
    /** Every pass of one reconcile at `limit` 1, and what its last one answered. */
    const reconcile = (shapes: unknown[]) => {
      let after: ShapeCursor | null = null;
      let passes = 0;
      for (;;) {
        const r = topUpEntityGrantShapes(t.sql, { tenantId: T, scopeId: S, shapes: shapes as never, now: NOW, limit: 1, after, mintEventId: () => ulid(), version: null });
        passes++;
        if (r.next === null) return { boundEver: r.boundEver, passes };
        expect(r).not.toHaveProperty('boundEver');
        after = r.next;
      }
    };
    expect(reconcile([plain]).boundEver).toEqual([]);
    const first = reconcile([binding, plain]);
    expect(first).toEqual({ boundEver: ['employee'], passes: expect.any(Number) });
    expect(first.passes).toBeGreaterThan(1);
    expect(reconcile([{ ...binding, bind: undefined }, plain]).boundEver).toEqual(['employee']);
    expect(reconcile([]).boundEver).toEqual(['employee']);
  });

  it('a key dropped from the shape and NOT declared retired is left where it is', () => {
    const t = fresh();
    const anna = who();
    t.shape(anna, 'e1');
    expect(t.topUp(['emp:read'])).toEqual([]);
    expect(t.keysOf(anna, 'e1')).toEqual(OLD);
  });

  /**
   * #2082: a key the shape declares `retired` is taken back from every holder — tombstoned, once
   * per scope, one event per (person, entity). Only a holder's own row of that key on the
   * entity the marker is on; one tuple is one authority, so a direct grant of the same key there
   * goes with it.
   */
  describe('a key the shape retires is taken back from its holders (#2082)', () => {
    const CANCEL = 'emp:cancel';
    const retiring = (permissions = OLD, retired = [CANCEL]) => [{ entityType: 'employee', permissions, bootstrap: true, retired }];
    const retire = (t: ReturnType<typeof fresh>, limit?: number, permissions?: string[]) => t.run(retiring(permissions), limit);
    const row = (t: ReturnType<typeof fresh>, who: PrincipalId, relation: string, object: string) =>
      t.db.prepare('SELECT revoked_at FROM _substrat_tuples WHERE subject = ? AND relation = ? AND object = ?').get(`principal:${who}`, relation, object) as
        | { revoked_at: string | null }
        | undefined;

    it('a holder loses the retired key there — tombstoned, not deleted — and keeps the rest of the shape', () => {
      const t = fresh();
      const anna = who();
      t.shape(anna, 'e1', GROWN);
      expect(retire(t)).toEqual({
        toppedUp: [],
        retired: [{ principal: anna, entity: { entityType: 'employee', entityId: 'e1' }, removed: [CANCEL] }],
        done: true,
      });
      expect(t.keysOf(anna, 'e1')).toEqual(OLD);
      expect(row(t, anna, `granted:${CANCEL}`, 'employee:e1')).toEqual({ revoked_at: NOW });
    });

    it('each retirement is one kernel event on the entity, stamped with the deploy and no operation', () => {
      const t = fresh();
      t.shape(who(), 'e1', [...GROWN, 'emp:sign']);
      retire(t, undefined, OLD);
      t.run(retiring(OLD, [CANCEL, 'emp:sign']));
      expect(t.db.prepare('SELECT type, entity_type, entity_id, actor, operation, authorization, version, payload FROM _substrat_outbox').all()).toEqual([
        expect.objectContaining({
          type: 'entity.grants-retired',
          entity_type: 'employee',
          entity_id: 'e1',
          actor: JSON.stringify({ system: '@substrat-run/kernel' }),
          operation: null,
          authorization: null,
          version: 'v-test',
        }),
        expect.objectContaining({ type: 'entity.grants-retired' }),
      ]);
    });

    it('several retired keys of one holder are one event naming them all', () => {
      const t = fresh();
      const anna = who();
      t.shape(anna, 'e1', [...GROWN, 'emp:sign']);
      expect(t.run(retiring(OLD, ['emp:sign', CANCEL])).retired.map((r) => r.removed)).toEqual([[CANCEL, 'emp:sign']]);
      expect(t.keysOf(anna, 'e1')).toEqual(OLD);
    });

    it('the key held any other way stays: a non-holder on the same entity, the holder on another entity or a parent', () => {
      const t = fresh();
      const [anna, manager, bo] = [who(), who(), who()];
      t.shape(anna, 'e1', GROWN);
      t.tuple(manager, `granted:${CANCEL}`, 'e1'); // ctx.granted on anna's record: not a holder
      t.tuple(bo, `granted:${CANCEL}`, 'e2'); // ctx.granted, no shape at all
      t.tuple(anna, `granted:${CANCEL}`, 'e9'); // anna, on an entity she does not hold the shape on
      t.db.prepare('INSERT INTO _substrat_tuples (subject, relation, object) VALUES (?, ?, ?)').run(`principal:${anna}`, `granted:${CANCEL}`, 'dept:d1');
      expect(retire(t).retired.map((r) => r.principal)).toEqual([anna]);
      expect(t.keysOf(manager, 'e1')).toEqual([CANCEL]);
      expect(t.keysOf(bo, 'e2')).toEqual([CANCEL]);
      expect(t.keysOf(anna, 'e9')).toEqual([CANCEL]);
      expect(row(t, anna, `granted:${CANCEL}`, 'dept:d1')).toEqual({ revoked_at: null });
    });

    it('one tuple is one authority: a direct grant of the key to the holder on the same entity goes too', () => {
      const t = fresh();
      const anna = who();
      t.shape(anna, 'e1', OLD); // given the shape without the key...
      t.tuple(anna, `granted:${CANCEL}`, 'e1'); // ...and ctx.granted it there separately: the same row
      expect(retire(t).retired.map((r) => r.removed)).toEqual([[CANCEL]]);
      expect(t.keysOf(anna, 'e1')).toEqual(OLD);
    });

    it('a holder whose marker is tombstoned is not a holder, and keeps the key', () => {
      const t = fresh();
      const [anna, bo] = [who(), who()];
      t.shape(anna, 'e1', GROWN);
      t.shape(bo, 'e2', GROWN);
      t.tuple(anna, 'bootstrap', 'e1', NOW);
      expect(retire(t).retired.map((r) => r.principal)).toEqual([bo]);
      expect(t.keysOf(anna, 'e1')).toEqual(GROWN.slice().sort());
    });

    it('runs once per scope: the key granted to a holder again after it finished is left alone', () => {
      const t = fresh();
      const anna = who();
      t.shape(anna, 'e1', GROWN);
      expect(retire(t).retired).toHaveLength(1);
      t.tuple(anna, `granted:${CANCEL}`, 'e1'); // granted back, explicitly
      expect(retire(t)).toEqual({ toppedUp: [], retired: [], done: true });
      expect(t.keysOf(anna, 'e1')).toContain(CANCEL);
    });

    it('a pass retires at most `limit` holders; repeated passes reach each exactly once', () => {
      const t = fresh();
      const people = [0, 1, 2, 3, 4].map((i) => {
        const p = who();
        t.shape(p, `e${i}`, GROWN);
        return p;
      });
      const passes = [0, 1, 2, 3].map(() => retire(t, 2)).map((r) => [r.retired.length, r.done]);
      expect(passes).toEqual([[2, false], [2, false], [1, true], [0, true]]);
      for (const [i, p] of people.entries()) expect(t.keysOf(p, `e${i}`)).toEqual(OLD);
    });

    it('a retirement and a top-up in one pass share its budget', () => {
      const t = fresh();
      for (const i of [0, 1, 2]) t.shape(who(), `e${i}`, GROWN);
      const grown = [...OLD, 'emp:sign'];
      const first = retire(t, 4, grown);
      expect([first.retired.length, first.toppedUp.length, first.done]).toEqual([3, 1, false]);
      const second = retire(t, 4, grown);
      expect([second.retired.length, second.toppedUp.length, second.done]).toEqual([0, 2, true]);
    });

    it('putting the key back reaches only new shape grants; retiring it again runs again', () => {
      const t = fresh();
      const anna = who();
      t.shape(anna, 'e1', GROWN);
      retire(t);
      // Back in the shape: anna's tombstone is a revoke the top-up never undoes.
      expect(t.topUp(GROWN)).toEqual([]);
      expect(t.keysOf(anna, 'e1')).toEqual(OLD);
      const bo = who();
      t.shape(bo, 'e2', GROWN);
      expect(t.keysOf(bo, 'e2')).toContain(CANCEL);
      // Retired again in a later release: the first record ended, so this one runs.
      expect(retire(t).retired.map((r) => r.principal)).toEqual([bo]);
      expect(t.keysOf(bo, 'e2')).toEqual(OLD);
    });

    it('a key the shape still grants is never taken back, whatever `retired` says', () => {
      const t = fresh();
      const anna = who();
      t.shape(anna, 'e1', GROWN);
      expect(t.run(retiring(GROWN, [CANCEL])).retired).toEqual([]);
      expect(t.keysOf(anna, 'e1')).toContain(CANCEL);
    });

    it('a sharing shape retires nothing, even for a marked holder', () => {
      const t = fresh();
      const anna = who();
      t.shape(anna, 'e1', GROWN);
      expect(t.run([{ entityType: 'employee', permissions: OLD, retired: [CANCEL] }]).retired).toEqual([]);
      expect(t.keysOf(anna, 'e1')).toContain(CANCEL);
    });

    it('the backfill counts a retired key as evidence: an old owner is marked, retired and topped up in one pass', () => {
      const t = fresh();
      const anna = who();
      t.db.prepare('INSERT INTO _substrat_tuples (subject, relation, object) VALUES (?, ?, ?)').run(`principal:${anna}`, 'granted:list:old', `owner:${anna}`);
      const r = t.run([{ entityType: 'owner', permissions: ['list:manage'], bootstrap: true, holder: 'self', retired: ['list:old'] }]);
      expect([r.retired.map((x) => x.removed), r.toppedUp.map((x) => x.added)]).toEqual([[['list:old']], [['list:manage']]]);
    });
  });

  /**
   * #2083: a pass reads at most `limit × SHAPE_MARKER_READS_PER_ROW` markers, and the next pass of
   * the same reconcile resumes where it stopped, so a reconcile over M markers reads each once
   * and no pass reads them all, whether or not anybody needs anything.
   */
  describe('passes resume from a cursor and read a bounded window', () => {
    const GROWN_SHAPE = [{ entityType: 'employee', permissions: GROWN, bootstrap: true }];
    const id = (i: number) => `e${String(i).padStart(2, '0')}`;
    /** A whole reconcile, as the adapters run it: passes until one hands back no cursor. */
    const reconcile = (t: ReturnType<typeof fresh>, shapes: unknown[], limit: number, cap = 50) => {
      let after: ShapeCursor | null = null;
      const passes: { toppedUp: number; retired: number; read: number }[] = [];
      do {
        const r = step(t, shapes, limit, after);
        passes.push({ toppedUp: r.toppedUp, retired: r.retired, read: r.read });
        after = r.next;
      } while (after && passes.length < cap);
      return { passes, finished: after === null };
    };

    it('on a scope where nobody needs anything, a pass reads its window and hands back where it stopped', () => {
      const t = fresh();
      const people = Array.from({ length: 25 }, (_, i) => {
        const p = who();
        t.shape(p, id(i), GROWN);
        return p;
      });
      const first = step(t, GROWN_SHAPE, 1, null);
      expect(first.read).toBe(SHAPE_MARKER_READS_PER_ROW);
      expect(first.next).toEqual({ shape: 0, step: 'topUp', marker: { object: `employee:${id(9)}`, subject: `principal:${people[9]}` } });
      const second = step(t, GROWN_SHAPE, 1, first.next);
      expect(second.next?.marker).toEqual({ object: `employee:${id(19)}`, subject: `principal:${people[19]}` });
      const third = step(t, GROWN_SHAPE, 1, second.next);
      expect([third.read, third.next]).toEqual([5, null]);
    });

    it('holders behind a window of finished markers are reached, each once, and the reconcile ends', () => {
      const t = fresh();
      for (let i = 0; i < 30; i++) t.shape(who(), id(i), GROWN);
      const late = [0, 1, 2].map((i) => {
        const p = who();
        t.shape(p, `f${i}`); // sorts after every `e…`, with a key to gain
        return p;
      });
      const run = reconcile(t, GROWN_SHAPE, 1);
      expect(run.finished).toBe(true);
      // Three windows of finished markers, then one holder per pass; the last pass reads the last marker.
      expect(run.passes.map((p) => p.toppedUp)).toEqual([0, 0, 0, 1, 1, 1]);
      expect(run.passes.reduce((n, p) => n + p.read, 0)).toBeLessThanOrEqual(33 + 3 * SHAPE_MARKER_READS_PER_ROW);
      for (const [i, p] of late.entries()) expect(t.keysOf(p, `f${i}`)).toEqual(['emp:cancel', 'emp:read', 'emp:report']);
    });

    it('a holder granted the older shape BEHIND the cursor mid-run waits for the next reconcile', () => {
      const t = fresh();
      for (let i = 0; i < 12; i++) t.shape(who(), id(i), GROWN);
      const first = step(t, GROWN_SHAPE, 1, null);
      expect(first.next?.marker?.object).toBe(`employee:${id(9)}`);
      const stale = who();
      t.shape(stale, 'a0'); // an older deployment's grant, sorting before the cursor
      let after = first.next;
      for (let n = 0; after && n < 50; n++) after = step(t, GROWN_SHAPE, 1, after).next;
      expect(after).toBeNull();
      expect(t.keysOf(stale, 'a0')).toEqual(OLD);
      // The next reconcile starts from the beginning, and reaches it.
      expect(reconcile(t, GROWN_SHAPE, 1).passes.reduce((n, p) => n + p.toppedUp, 0)).toBe(1);
      expect(t.keysOf(stale, 'a0')).toEqual(['emp:cancel', 'emp:read', 'emp:report']);
    });

    /** Passes from `after` until one hands back no cursor, at most `cap` of them. */
    const finish = (t: ReturnType<typeof fresh>, shapes: unknown[], limit: number, after: ShapeCursor | null, cap = 50) => {
      for (let n = 0; after && n < cap; n++) after = step(t, shapes, limit, after).next;
      return after;
    };
    const RETIRING = [{ entityType: 'employee', permissions: OLD, retired: ['emp:cancel'], bootstrap: true }];
    const retiredRecord = (t: ReturnType<typeof fresh>) =>
      t.db.prepare("SELECT count(*) AS n FROM _substrat_tuples WHERE relation = 'shape-retired:emp:cancel'").get();

    it("a retirement's run-once record waits for a confirming walk to read every marker and take nothing", () => {
      const t = fresh();
      for (let i = 0; i < 14; i++) t.shape(who(), id(i), OLD);
      const last = who();
      t.shape(last, id(14), GROWN); // the only holder of the retired key, past the first window
      const first = step(t, RETIRING, 1, null);
      expect([first.retired, first.next, retiredRecord(t)]).toEqual([0, { shape: 0, step: 'retire', marker: expect.any(Object) }, { n: 0 }]);
      const second = step(t, RETIRING, 1, first.next);
      // It took a key, so the walk it finished confirms nothing: the next starts at the first marker.
      expect([second.retired, second.next, retiredRecord(t)]).toEqual([1, { shape: 0, step: 'retire', marker: null, confirm: { clean: true, count: 0 } }, { n: 0 }]);
      expect(finish(t, RETIRING, 1, second.next)).toBeNull();
      expect(retiredRecord(t)).toEqual({ n: 1 });
      expect(t.keysOf(last, id(14))).toEqual(OLD);
    });

    it('a holder an older deployment grants the retired key BEHIND the first walk is retired by the confirming walk', () => {
      const t = fresh();
      for (let i = 0; i < 25; i++) t.shape(who(), id(i), OLD);
      const first = step(t, RETIRING, 1, null);
      expect(first.next).toEqual({ shape: 0, step: 'retire', marker: expect.any(Object) });
      const stale = who();
      t.shape(stale, 'a0', GROWN); // the shape as it was, cancel included, sorting before the cursor
      expect(finish(t, RETIRING, 1, first.next)).toBeNull();
      expect(t.keysOf(stale, 'a0')).toEqual(OLD);
      expect(retiredRecord(t)).toEqual({ n: 1 });
    });

    it('...while one landing behind the CONFIRMING walk is the gap left, as one landing after the retirement finished is', () => {
      const t = fresh();
      for (let i = 0; i < 25; i++) t.shape(who(), id(i), OLD);
      let after = step(t, RETIRING, 1, null).next;
      for (let n = 0; after && !(after.step === 'retire' && after.confirm?.clean && after.marker) && n < 50; n++) after = step(t, RETIRING, 1, after).next;
      expect(after).toMatchObject({ step: 'retire', confirm: { clean: true } });
      const stale = who();
      t.shape(stale, 'a0', GROWN); // behind the confirming walk's cursor
      expect(finish(t, RETIRING, 1, after)).toBeNull();
      expect(retiredRecord(t)).toEqual({ n: 1 });
      expect(t.keysOf(stale, 'a0')).toEqual(GROWN.slice().sort());
    });

    /**
     * #2153 round 2: every confirming walk that takes keys starts another, so a steady stream of
     * grants of the retired key landing ahead of the walk would keep one reconcile walking forever.
     */
    const streamed = (stream: boolean) => {
      const t = fresh();
      for (let i = 0; i < 30; i++) t.shape(who(), id(i), OLD);
      let after: ShapeCursor | null = null;
      let [passes, leftOpen, granted] = [0, 0, 0];
      // Each confirming walk spans several passes here (30 markers, a window of 10), so its cursors
      // show it: the counts seen are the confirming walks that ran.
      const confirms = new Set<number>();
      do {
        // An older deployment granting the shape as it was, cancel included, ahead of every walk.
        if (stream && passes % 2 === 0) t.shape(who(), `z${String(granted++).padStart(4, '0')}`, GROWN);
        const r = step(t, RETIRING, 1, after);
        leftOpen += r.retirementsLeftOpen;
        after = r.next;
        if (after?.confirm) confirms.add(after.confirm.count);
        passes++;
      } while (after && passes < 2000);
      return { t, finished: after === null, passes, leftOpen, confirms: [...confirms].sort((a, b) => a - b) };
    };

    it(`a stream of grants of a retired key ends the reconcile after ${SHAPE_RETIRE_CONFIRMS_MAX} confirming walks that took keys, unrecorded`, () => {
      const run = streamed(true);
      expect([run.finished, run.leftOpen, retiredRecord(run.t)]).toEqual([true, 1, { n: 0 }]);
      expect(run.passes).toBeLessThan(2000);
      // Exactly the cap: confirming walks 0 … max−1 ran, each took keys, and none after the last.
      expect(run.confirms).toEqual(Array.from({ length: SHAPE_RETIRE_CONFIRMS_MAX }, (_, i) => i));
    });

    it('...and with no stream the same retirement records itself finished, left open nowhere', () => {
      const run = streamed(false);
      expect([run.finished, run.leftOpen, retiredRecord(run.t)]).toEqual([true, 0, { n: 1 }]);
    });

    it('a cursor at a later shape skips the shapes before it, and a backfill cut short resumes at its shape', () => {
      const t = fresh();
      const anna = who();
      t.db.prepare('INSERT INTO _substrat_tuples (subject, relation, object) VALUES (?, ?, ?)').run(`principal:${anna}`, 'granted:list:manage', `owner:${anna}`);
      const shapes = [
        { entityType: 'employee', permissions: GROWN, bootstrap: true },
        { entityType: 'owner', permissions: ['list:manage', 'list:share'], bootstrap: true, holder: 'self' },
      ];
      t.shape(who(), id(0)); // the first shape's one holder, needing a key
      const first = step(t, shapes, 1, null);
      expect([first.toppedUp, first.next]).toEqual([1, { shape: 1, step: 'backfill', marker: null }]);
      const stale = who();
      t.shape(stale, id(1)); // a holder of the first shape, behind the cursor
      const second = step(t, shapes, 1, first.next);
      // The backfill marked anna with the whole budget and read to the end of its range in the same
      // window (#2154), so it is done: the next pass starts the shape's top-up.
      expect([second.toppedUp, second.next]).toEqual([0, { shape: 1, step: 'topUp', marker: null }]);
      const third = step(t, shapes, 1, second.next);
      expect([third.toppedUp, third.next]).toEqual([1, null]);
      expect(t.db.prepare('SELECT count(*) AS n FROM _substrat_tuples WHERE object = ? AND relation = ?').get(`owner:${anna}`, 'granted:list:share')).toEqual({ n: 1 });
      expect(t.keysOf(stale, id(1))).toEqual(OLD);
    });
  });

  /**
   * #2154: the backfill reads in windows too. A pass reads at most `limit × SHAPE_MARKER_READS_PER_ROW`
   * rows for candidates (tuples of the type, or the holder table's rows), in an index order, and the
   * next pass seeks past the last row it read. Marking each holder once and missing none, whichever
   * budget ended a pass, and the run-once record only once the read reaches the end.
   */
  describe('the backfill reads a bounded window and resumes from the cursor (#2154)', () => {
    const pad = (i: number) => String(i).padStart(3, '0');
    const record = (t: ReturnType<typeof fresh>, entityType: string) =>
      (t.db.prepare("SELECT count(*) AS n FROM _substrat_tuples WHERE subject = ? AND relation = 'shape-backfilled'").get(`shape:${entityType}`) as { n: number }).n;
    const markersOf = (t: ReturnType<typeof fresh>, entityType: string) =>
      (t.db.prepare("SELECT subject, object FROM _substrat_tuples WHERE relation = 'bootstrap' AND object >= ? AND object < ? ORDER BY 1, 2").all(`${entityType}:`, `${entityType};`) as {
        subject: string;
        object: string;
      }[]).map((r) => `${r.subject} ${r.object}`);
    const insert = (t: ReturnType<typeof fresh>, subject: string, relation: string, object: string, revokedAt: string | null = null) =>
      t.db.prepare('INSERT OR REPLACE INTO _substrat_tuples (subject, relation, object, revoked_at) VALUES (?, ?, ?, ?)').run(subject, relation, object, revokedAt);
    /** A sort key is later than another: the cursor only moves forward. */
    const later = (a: readonly (string | number)[], b: readonly (string | number)[]) => {
      for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) return String(a[i]) > String(b[i]);
      return false;
    };

    /** Each holder kind, seeded with holders to mark and with everything that must not be marked. */
    const worlds = {
      self: {
        shapes: [{ entityType: 'owner', permissions: ['list:manage', 'list:share'], bootstrap: true, holder: 'self' }],
        entityType: 'owner',
        seed(t: ReturnType<typeof fresh>, n: number) {
          const expected: string[] = [];
          for (let i = 0; i < n; i++) {
            const [p, sharee] = [who(), who()];
            insert(t, `principal:${p}`, 'granted:list:manage', `owner:${p}`);
            if (i % 2 === 0) insert(t, `principal:${p}`, 'granted:list:share', `owner:${p}`, NOW); // a second row for the pair
            insert(t, `principal:${sharee}`, 'granted:list:manage', `owner:${p}`); // a sharee: never marked
            insert(t, `principal:${p}`, 'granted:other:key', `owner:${p}`); // not a key of the shape
            expected.push(`principal:${p} owner:${p}`);
          }
          return expected.sort();
        },
      },
      grantee: {
        shapes: [{ entityType: 'desk', permissions: ['desk:use'], retired: ['desk:old'], bootstrap: true, holder: 'grantee' }],
        entityType: 'desk',
        seed(t: ReturnType<typeof fresh>, n: number) {
          const expected: string[] = [];
          for (let i = 0; i < n; i++) {
            const [p, gone, live] = [who(), who(), who()];
            insert(t, `principal:${p}`, 'granted:desk:use', `desk:d${pad(i)}`);
            if (i % 3 === 0) insert(t, `principal:${p}`, 'granted:desk:old', `desk:d${pad(i)}`); // a second row for the pair
            insert(t, `principal:${gone}`, 'granted:desk:use', `desk:d${pad(i)}`, NOW); // tombstoned: no evidence
            insert(t, `org:${p}`, 'granted:desk:use', `desk:d${pad(i)}`); // not a principal
            if (i % 4 === 0) {
              insert(t, `principal:${live}`, 'granted:desk:use', `desk:d${pad(i)}`); // two holders of one desk
              expected.push(`principal:${live} desk:d${pad(i)}`);
            }
            expected.push(`principal:${p} desk:d${pad(i)}`);
          }
          return expected.sort();
        },
      },
      table: {
        shapes: [{ entityType: 'employee', permissions: OLD, bootstrap: true, holder: { table: 'hr_employees', idColumn: 'id', principalColumn: 'principal_ref' } }],
        entityType: 'employee',
        seed(t: ReturnType<typeof fresh>, n: number) {
          t.db.exec('CREATE TABLE hr_employees (id TEXT PRIMARY KEY, principal_ref TEXT)');
          const expected: string[] = [];
          for (let i = 0; i < n; i++) {
            const [p, manager] = [who(), who()];
            const id = `e${pad(i)}`;
            // Every third record names a person who holds nothing there, and every fifth none at all.
            t.db.prepare('INSERT INTO hr_employees (id, principal_ref) VALUES (?, ?)').run(id, i % 5 === 0 ? null : p);
            insert(t, `principal:${manager}`, 'granted:emp:read', `employee:${id}`); // a manager: never marked
            if (i % 5 !== 0 && i % 3 !== 0) {
              insert(t, `principal:${p}`, 'granted:emp:read', `employee:${id}`);
              expected.push(`principal:${p} employee:${id}`);
            }
          }
          return expected.sort();
        },
      },
    } as const;

    for (const [kind, world] of Object.entries(worlds)) {
      describe(`holder: ${kind}`, () => {
        /** Every pass to the end, at `limit` 1: a window of ten rows, one mark. */
        const reconcile = (t: ReturnType<typeof fresh>, limit = 1) => {
          const passes: ReturnType<typeof step>[] = [];
          let after: ShapeCursor | null = null;
          do {
            const r = step(t, world.shapes, limit, after);
            passes.push(r);
            after = r.next;
          } while (after && passes.length < 2000);
          return passes;
        };

        it('each pass reads at most its window, and every holder is marked exactly once, nobody else', () => {
          const t = fresh();
          const expected = world.seed(t, 40);
          const passes = reconcile(t);
          expect(passes.at(-1)!.next).toBeNull();
          for (const p of passes) expect(p.backfillRead + p.read).toBeLessThanOrEqual(SHAPE_MARKER_READS_PER_ROW);
          expect(markersOf(t, world.entityType)).toEqual(expected);
          // Marked once each: no pass wrote a marker an earlier pass had written.
          expect(passes.reduce((n, p) => n + p.marks, 0)).toBe(expected.length);
          expect(record(t, world.entityType)).toBe(1);
        });

        it('a pass hands back where its read stopped, and the next one reads on from there', () => {
          const t = fresh();
          world.seed(t, 40);
          const cursors = reconcile(t)
            .map((p) => p.next)
            .filter((c): c is ShapeCursor => c?.step === 'backfill' && !!c.row)
            .map((c) => c.row!);
          expect(cursors.length).toBeGreaterThan(5);
          for (let i = 1; i < cursors.length; i++) expect(later(cursors[i]!, cursors[i - 1]!)).toBe(true);
        });

        it('the rows fetched do not grow with the scope: four times the holders, the same window per pass', () => {
          const max = (n: number) => {
            const t = fresh();
            world.seed(t, n);
            return Math.max(...reconcile(t, 5).map((p) => p.backfillRead));
          };
          expect(max(320)).toBe(max(80));
          // A whole window: the read budget of a pass at `limit` 5, and never more.
          expect(max(80)).toBe(5 * SHAPE_MARKER_READS_PER_ROW);
        });

        it('a cursor from before #2154 (a backfill with no row) reads the backfill again from the start, marking nobody twice', () => {
          const t = fresh();
          const expected = world.seed(t, 30);
          const first = step(t, world.shapes, 3, null);
          expect(first.next).toMatchObject({ shape: 0, step: 'backfill', row: expect.any(Array) });
          let after: ShapeCursor | null = { shape: 0, step: 'backfill', marker: null };
          let marks = first.marks;
          for (let n = 0; after && n < 500; n++) {
            const r = step(t, world.shapes, 3, after);
            marks += r.marks;
            after = r.next;
          }
          expect(after).toBeNull();
          expect(markersOf(t, world.entityType)).toEqual(expected);
          expect(marks).toBe(expected.length);
        });
      });
    }

    it('the run-once record waits for the read to reach the end, though a pass marked fewer than it could', () => {
      const t = fresh();
      const shapes = worlds.self.shapes;
      const anna = who();
      insert(t, `principal:${anna}`, 'granted:list:manage', `owner:${anna}`);
      const late = 'ZZZZZZZZZZZZZZZZZZZZZZZZZZ'; // an owner whose record sorts after anna's
      // Thirty sharees on anna's record, read after her own row (`list:share` sorts after `list:manage`).
      for (let i = 0; i < 30; i++) insert(t, `principal:${who()}`, 'granted:list:share', `owner:${anna}`);
      insert(t, `principal:${late}`, 'granted:list:manage', `owner:${late}`);
      const first = step(t, shapes, 1, null);
      expect([first.marks, record(t, 'owner')]).toEqual([1, 0]);
      // A window of sharees: nothing to mark, so a short batch. Before #2154 that ended the backfill.
      const second = step(t, shapes, 1, first.next);
      expect([second.marks, second.next?.step, record(t, 'owner')]).toEqual([0, 'backfill', 0]);
      let after = second.next;
      for (let n = 0; after && n < 20; n++) after = step(t, shapes, 1, after).next;
      expect(after).toBeNull();
      expect(markersOf(t, 'owner')).toEqual([`principal:${anna} owner:${anna}`, `principal:${late} owner:${late}`].sort());
      expect(record(t, 'owner')).toBe(1);
    });

    it('a holder granted behind the cursor while the backfill runs is not marked: the cut-off is the cursor', () => {
      const t = fresh();
      const shapes = worlds.self.shapes;
      const owners = [who(), who(), who()].sort();
      for (const p of owners) insert(t, `principal:${p}`, 'granted:list:manage', `owner:${p}`);
      const first = step(t, shapes, 1, null);
      const early = '0000000000000000000000000A'; // an owner whose record sorts before the cursor
      insert(t, `principal:${early}`, 'granted:list:manage', `owner:${early}`);
      let after = first.next;
      for (let n = 0; after && n < 20; n++) after = step(t, shapes, 1, after).next;
      expect(markersOf(t, 'owner')).toEqual(owners.map((p) => `principal:${p} owner:${p}`));
      expect(record(t, 'owner')).toBe(1);
    });

    /**
     * A table holder is bounded only where `idColumn` leads an index. Its schema is the vertical's,
     * so the first window asks SQLite for the read's plan and warns, once per reconcile, if it sorts.
     */
    describe("a table holder whose idColumn leads no index is reported, once per reconcile", () => {
      const run = (ddl: string) => {
        const t = fresh();
        t.db.exec(ddl);
        for (let i = 0; i < 25; i++) t.db.prepare('INSERT INTO hr_employees (id, principal_ref) VALUES (?, ?)').run(i + 1, who());
        const lines: string[] = [];
        const warn = vi.spyOn(console, 'warn').mockImplementation((line: string) => void lines.push(line));
        try {
          let after: ShapeCursor | null = null;
          let passes = 0;
          do {
            after = step(t, worlds.table.shapes, 1, after).next;
            passes++;
          } while (after && passes < 100);
          expect(passes).toBeGreaterThan(1);
        } finally {
          warn.mockRestore();
        }
        return lines.map((l) => JSON.parse(l) as Record<string, unknown>);
      };

      it('an id with no index: one structured warn line', () => {
        expect(run('CREATE TABLE hr_employees (id TEXT, principal_ref TEXT)')).toEqual([
          {
            substrat: 'shape-backfill-unbounded',
            level: 'warn',
            tenantId: T,
            scopeId: S,
            entityType: 'employee',
            table: 'hr_employees',
            idColumn: 'id',
            message: expect.stringContaining('sorts all of "hr_employees" on every pass'),
          },
        ]);
      });

      it('...an id in second place of an index is no better', () => {
        expect(run('CREATE TABLE hr_employees (id TEXT, principal_ref TEXT); CREATE INDEX hr_by_principal ON hr_employees (principal_ref, id)')).toHaveLength(1);
      });

      it('a table whose columns take rowid, _rowid_ and oid is refused, not read with a key that ties', () => {
        const t = fresh();
        t.db.exec('CREATE TABLE hr_employees (rowid TEXT, _rowid_ TEXT, oid TEXT, id TEXT PRIMARY KEY, principal_ref TEXT)');
        t.db.prepare('INSERT INTO hr_employees (id, principal_ref) VALUES (?, ?)').run('e1', who());
        let thrown: unknown;
        try {
          step(t, worlds.table.shapes, 1, null);
        } catch (e) {
          thrown = e;
        }
        expect(errorCodeOf(thrown)).toBe('validation_failed');
        expect(String((thrown as Error).message)).toMatch(/rowid, _rowid_ and oid/);
      });

      it.each([
        ['a TEXT primary key', 'CREATE TABLE hr_employees (id TEXT PRIMARY KEY, principal_ref TEXT)'],
        ['an INTEGER primary key (the rowid)', 'CREATE TABLE hr_employees (id INTEGER PRIMARY KEY, principal_ref TEXT)'],
        ['an index leading with it', 'CREATE TABLE hr_employees (id TEXT, principal_ref TEXT); CREATE INDEX hr_by_id ON hr_employees (id)'],
        ['a WITHOUT ROWID primary key', 'CREATE TABLE hr_employees (id TEXT PRIMARY KEY, principal_ref TEXT) WITHOUT ROWID'],
      ])('%s: no line', (_name, ddl) => {
        expect(run(ddl)).toEqual([]);
      });
    });
  });

  /** A pass with no budget never reports done: a loop waiting for it would never end. */
  describe('the batch is a positive integer no larger than 5000', () => {
    it.each([0, -1, 1.5, 5001, Number.NaN])('refuses %s with validation_failed', (batch) => {
      expect(errorCodeOf((() => { try { shapeTopUpBatch(batch); } catch (e) { return e; } })())).toBe('validation_failed');
      const t = fresh();
      expect(() => t.topUp(GROWN, batch)).toThrow(/batch must be an integer/);
    });

    it.each([1, 500, 5000])('accepts %s', (batch) => {
      expect(shapeTopUpBatch(batch)).toBe(batch);
    });

    it('defaults to 500', () => {
      expect(shapeTopUpBatch()).toBe(500);
    });
  });
});
