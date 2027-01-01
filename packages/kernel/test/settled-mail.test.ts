import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { CONNECT_LINK_SEND_KIND, SEND_EMAIL_KIND } from '@substrat-run/contracts';
import {
  CLEARED_EMAIL_MARKER,
  MAIL_ERROR_CLEARED_NOTE,
  MAIL_PERSON_DAYS,
  SETTLED_MAIL_INDEX_DDL,
  clearSettledIntentIn,
  clearSettledMail,
} from '../src/email-intent.js';
import { clearMailFailureText, MAIL_FAILURE_WITHHELD } from '../src/retention.js';
import { intentIdOfFailureMessage, platformIntentFailureMessage, redactedIntentPayload } from '../src/subject-redaction.js';
import type { SwitchSql } from '../src/system-switch.js';

/** What a scope's visit does with settled mail, on a table of the shape both adapters build. */
const DAY = 86_400_000;
const T0 = '2026-12-01T10:00:00.000Z';
const at = (days: number, ms = 0) => new Date(Date.parse(T0) + days * DAY + ms).toISOString();
const MAIL = {
  to: 'ada@example.com', from: 'desk@acme.example', fromName: 'Ada', replyTo: 'eve@example.com',
  subject: 'Confirm', html: '<p>capability-123</p>', text: 'capability-123', about: { entityType: 'signup', entityId: 'S1' }, subjectRef: 'P1', note: 'x',
};
const LINK = { provider: 'fortnox', to: 'ada@example.com', subject: 'Connect', message: 'capability-123', returnUrl: 'https://desk.example/ada' };

let raw: DatabaseSync;
let db: SwitchSql;
let next = 0;
interface Row { id: string; status: string; payload: string; last_error: string | null; result: string | null; settled_at: string | null; mail_due: string | null }
const plant = (row: Partial<Row> & { kind?: string } = {}): string => {
  const id = `I${String((next += 1)).padStart(5, '0')}`;
  raw.prepare('INSERT INTO _substrat_platform_requests VALUES (@id, @kind, @payload, @status, @last_error, @result, @settled_at, @mail_due)').run({
    id, kind: SEND_EMAIL_KIND, payload: JSON.stringify(MAIL), status: 'done', last_error: null, result: null, settled_at: T0, mail_due: null, ...row,
  });
  return id;
};
const row = (id: string) => raw.prepare('SELECT * FROM _substrat_platform_requests WHERE id = ?').get(id) as unknown as Row;
/** A mail settled by this code at `T0`. */
const settled = (more: Parameters<typeof plant>[0] = {}): string => {
  const id = plant(more);
  clearSettledIntentIn(db, id, T0);
  return id;
};

beforeEach(() => {
  next = 0;
  raw = new DatabaseSync(':memory:');
  raw.exec(`CREATE TABLE _substrat_platform_requests (id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL,
    last_error TEXT, result TEXT, settled_at TEXT, mail_due TEXT)`);
  raw.exec(SETTLED_MAIL_INDEX_DDL);
  // The pending rows' own index, as both adapters build it (#4282).
  raw.exec(`CREATE INDEX _substrat_platform_requests_pending ON _substrat_platform_requests (status) WHERE status = 'pending'`);
  db = {
    all: (q, ...p) => raw.prepare(q).all(...(p as string[])) as Record<string, unknown>[],
    run: (q, ...p) => void raw.prepare(q).run(...(p as string[])),
  };
});

describe('who a settled mail was to, and why it failed, go after the days the platform keeps them', () => {
  it('not a millisecond before, and then everything but what is listed to stay', () => {
    const id = settled({ status: 'failed', last_error: 'no such person', result: JSON.stringify({ sent: false, sender: 'tenant', said: 'no such person' }) });
    const before = row(id);
    expect(before.payload).not.toContain('capability-123');
    expect(before).toMatchObject({ last_error: 'no such person', mail_due: at(MAIL_PERSON_DAYS) });
    expect(JSON.parse(before.payload)).toMatchObject({ to: 'ada@example.com', fromName: 'Ada' });

    expect(clearSettledMail(db, { now: at(MAIL_PERSON_DAYS, -1) })).toEqual({ due: 0, dueMore: false });
    expect(row(id)).toEqual(before);

    expect(clearSettledMail(db, { now: at(MAIL_PERSON_DAYS) })).toEqual({ due: 1, dueMore: false });
    const after = row(id);
    expect(JSON.parse(after.payload)).toEqual({ from: 'desk@acme.example', about: MAIL.about, [CLEARED_EMAIL_MARKER]: expect.anything() });
    expect(JSON.parse(after.result!)).toEqual({ sent: false, sender: 'tenant' });
    expect(after).toMatchObject({ status: 'failed', last_error: MAIL_ERROR_CLEARED_NOTE, settled_at: T0, mail_due: 'done' });
    expect(clearSettledMail(db, { now: at(99) }).due).toBe(0);
  });

  it('a connect link mail the same way, and a mail with no error is given none', () => {
    const id = settled({ kind: CONNECT_LINK_SEND_KIND, payload: JSON.stringify(LINK) });
    clearSettledMail(db, { now: at(MAIL_PERSON_DAYS) });
    expect(JSON.parse(row(id).payload)).toEqual({ provider: 'fortnox', [CLEARED_EMAIL_MARKER]: expect.anything() });
    expect(row(id).last_error).toBeNull();
  });

  it('a mail that may still be sent is never touched, however old, and neither is another kind', () => {
    // Waiting for a quota, for its sender, or for the next try: all three are pending rows.
    const waiting = plant({ status: 'pending', settled_at: null, last_error: 'over the limit', result: JSON.stringify({ waitsFor: 'quota', retryAt: at(1) }) });
    const other = plant({ kind: 'connector:test' });
    const was = [row(waiting), row(other)];
    expect(clearSettledIntentIn(db, waiting, at(400))).toBe(false);
    expect(clearSettledMail(db, { now: at(400), stored: 'clear' }).stored).toMatchObject({ mails: 0, erased: 0, unreadable: 0 });
    expect([row(waiting), row(other)]).toEqual(was);
  });

  it('a scope that settles more than a visit takes does not fall behind: each settle clears more than it adds', () => {
    for (let i = 0; i < 9; i += 1) settled();
    const late = at(MAIL_PERSON_DAYS);
    const open = () => (raw.prepare(`SELECT COUNT(*) AS n FROM _substrat_platform_requests WHERE mail_due <= ?`).get(late) as { n: number }).n;
    expect(open()).toBe(9);
    for (let i = 0; i < 5; i += 1) clearSettledIntentIn(db, plant({ settled_at: late }), late);
    expect(open()).toBe(0);
  });
});

describe('mail settled by code that took no step', () => {
  it('is only counted until it is asked for, and is then cleared a bounded number at a time', () => {
    const ids = [plant({ settled_at: at(-40) }), plant({ settled_at: at(-1), last_error: 'why' }), plant({ settled_at: at(-2) })];
    const was = ids.map(row);
    expect(clearSettledMail(db, { now: T0 })).toEqual({ due: 0, dueMore: false });
    expect(clearSettledMail(db, { now: T0, stored: 'count' }).stored).toEqual({ mode: 'count', mails: 3, erased: 0, unreadable: 0, oldest: at(-40), more: false });
    expect(clearSettledMail(db, { now: T0, stored: 'count', limits: { counted: 2 } }).stored).toMatchObject({ mails: 2, more: true });
    expect(ids.map(row)).toEqual(was);

    expect(clearSettledMail(db, { now: T0, stored: 'clear', limits: { stored: 2 } }).stored).toMatchObject({ mode: 'clear', mails: 2, more: true });
    expect(clearSettledMail(db, { now: T0, stored: 'clear', limits: { stored: 2 } }).stored).toMatchObject({ mails: 1, more: false });
    // Past its days: everything at once. Within them: the message now, the rest when its own days are over.
    expect(row(ids[0]!)).toMatchObject({ mail_due: 'done', payload: expect.not.stringContaining('ada@') });
    expect(row(ids[1]!)).toMatchObject({ mail_due: at(-1 + MAIL_PERSON_DAYS), last_error: 'why', payload: expect.stringContaining('ada@') });
    expect(row(ids[1]!).payload).not.toContain('capability-123');
  });

  it('switched off again it stops, and mail settled since goes on', () => {
    const old = plant();
    const fresh = settled();
    clearSettledMail(db, { now: at(MAIL_PERSON_DAYS), stored: 'count' });
    expect(row(old).payload).toContain('capability-123');
    expect(row(fresh).mail_due).toBe('done');
  });

  it('never holds up what is due: that is taken first, under a limit of its own', () => {
    for (let i = 0; i < 50; i += 1) plant({ settled_at: at(-40) });
    const due = [settled(), settled()];
    const answer = clearSettledMail(db, { now: at(MAIL_PERSON_DAYS), stored: 'clear', limits: { due: 2, stored: 1 } });
    expect(answer).toMatchObject({ due: 2, stored: { mails: 1, more: true } });
    expect(due.map((id) => row(id).mail_due)).toEqual(['done', 'done']);
  });

  it('with no settle time its days start now, and settled_at stays as it was', () => {
    const id = plant({ settled_at: null });
    clearSettledMail(db, { now: T0, stored: 'clear' });
    expect(row(id)).toMatchObject({ settled_at: null, mail_due: at(MAIL_PERSON_DAYS) });
    clearSettledMail(db, { now: at(MAIL_PERSON_DAYS) });
    expect(row(id)).toMatchObject({ settled_at: null, mail_due: 'done' });
  });

  it('an erased row and an unreadable one are counted apart, marked once and otherwise left whole', () => {
    const tombstone = redactedIntentPayload('P1', T0);
    const erased = plant({ payload: tombstone, result: '{"kept":"as erased"}', last_error: 'erased with its subject' });
    const broken = plant({ payload: '{"to":"ada@exam', last_error: 'raw' });
    const text = plant({ payload: '"a string"' });
    expect(clearSettledMail(db, { now: at(20), stored: 'count' }).stored).toMatchObject({ mails: 0, erased: 1, unreadable: 2 });
    expect(clearSettledMail(db, { now: at(20), stored: 'clear' }).stored).toMatchObject({ mails: 0, erased: 1, unreadable: 2 });
    expect(row(erased)).toMatchObject({ payload: tombstone, result: '{"kept":"as erased"}', last_error: 'erased with its subject', mail_due: 'done' });
    expect(row(broken)).toMatchObject({ payload: '{"to":"ada@exam', last_error: 'raw', mail_due: 'unreadable' });
    expect(row(text).mail_due).toBe('unreadable');
    // Marked, so no later visit reads them again.
    expect(clearSettledMail(db, { now: at(20), stored: 'clear' }).stored).toMatchObject({ erased: 0, unreadable: 0 });
  });

  it('a mail erased after its message went keeps the erasure when its days are over', () => {
    const id = settled();
    const tombstone = redactedIntentPayload('P1', T0);
    raw.prepare('UPDATE _substrat_platform_requests SET payload = ?, last_error = ? WHERE id = ?').run(tombstone, 'erased', id);
    clearSettledMail(db, { now: at(MAIL_PERSON_DAYS) });
    expect(row(id)).toMatchObject({ payload: tombstone, last_error: 'erased', mail_due: 'done' });
  });
});

it('both reads go by the index, and the index is built without a column stored after the payload', () => {
  // What a build evaluates per row it has to load, so a `status` here would load every stored mail in full.
  expect(SETTLED_MAIL_INDEX_DDL.split(' WHERE ')[1]).toBe(`kind IN ('send-email', 'connect-link-send') AND COALESCE(mail_due, '') < 'a'`);
  const plans: string[] = [];
  const spy: SwitchSql = {
    ...db,
    all: (q, ...p) => {
      plans.push((raw.prepare(`EXPLAIN QUERY PLAN ${q}`).all(...(p as string[])) as { detail: string }[]).map((r) => r.detail).join(' | '));
      return db.all(q, ...p);
    },
  };
  clearSettledMail(spy, { now: T0, stored: 'count' });
  clearSettledMail(spy, { now: T0, stored: 'clear' });
  expect(plans).toHaveLength(4);
  for (const plan of plans) expect(plan).toMatch(/^SEARCH _substrat_platform_requests USING (COVERING )?INDEX _substrat_platform_requests_mail/);
  // The stored ids leave the pending rows out by their own index; each mail is then read by its rowid alone.
  expect(plans[3]).toMatch(/USING (COVERING )?INDEX _substrat_platform_requests_pending/);
  plant();
  plans.length = 0;
  clearSettledMail(spy, { now: T0, stored: 'clear' });
  expect(plans[2]).toMatch(/^SEARCH _substrat_platform_requests USING INTEGER PRIMARY KEY \(rowid=\?\)$/);
});

describe('a visit over mail settled by code that took no step', () => {
  /** A transaction per step, as the adapters run it; `cut` throws inside the given step, as a visit cut off would end. */
  const steps = (cut?: number) => {
    let n = 0;
    return <T>(step: () => T): T => {
      raw.exec('BEGIN');
      try {
        const out = step();
        if ((n += 1) === cut) throw new Error('cut off');
        raw.exec('COMMIT');
        return out;
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      }
    };
  };
  const left = () => (raw.prepare(`SELECT COUNT(*) AS n FROM _substrat_platform_requests WHERE mail_due IS NULL AND status != 'pending'`).get() as { n: number }).n;

  it('stops once it has read its limit, after one mail at least, and mail that still waits never fills it', () => {
    for (let i = 0; i < 3; i += 1) plant({ status: 'pending' });
    for (let i = 0; i < 5; i += 1) plant();
    const one = JSON.stringify(MAIL).length;
    const visit = () => clearSettledMail(db, { now: T0, stored: 'clear', limits: { stored: 3, chars: one + 1 } }, steps()).stored;
    expect(visit()).toMatchObject({ mails: 2, more: true });
    expect(visit()).toMatchObject({ mails: 2, more: true });
    expect(visit()).toMatchObject({ mails: 1, more: false });
    expect(left()).toBe(0);
    expect(clearSettledMail(db, { now: T0, stored: 'clear', limits: { chars: 1 } }).stored).toMatchObject({ mails: 0, more: false });
  });

  it('cut off part way, it keeps every mail it finished, and the next visit goes on after them', () => {
    const ids = [plant(), plant(), plant(), plant()];
    // Step 1 is what is due; the third mail is step 4.
    expect(() => clearSettledMail(db, { now: T0, stored: 'clear' }, steps(4))).toThrow('cut off');
    expect(ids.map((id) => row(id).mail_due === null)).toEqual([false, false, true, true]);
    expect(clearSettledMail(db, { now: T0, stored: 'clear' }, steps()).stored).toMatchObject({ mails: 2, more: false });
    expect(left()).toBe(0);
  });
});

describe('the platform\'s own failure records about a mail', () => {
  const LONG = 'the sender said: no mailbox for Ada';
  beforeEach(() => {
    raw.exec(`CREATE TABLE _substrat_ops_failures (id TEXT PRIMARY KEY, operation TEXT, message TEXT, at TEXT, tenant_id TEXT);
      CREATE TABLE _substrat_issues (fingerprint TEXT PRIMARY KEY, operation TEXT, last_message TEXT, last_seen TEXT, last_owner_kind TEXT)`);
  });
  const file = (id: string, operation: string, when: string, message: string, tenant: string | null = null) =>
    raw.prepare('INSERT INTO _substrat_ops_failures VALUES (?, ?, ?, ?, ?)').run(id, operation, message, when, tenant);
  const said = (id: string) => (raw.prepare('SELECT message FROM _substrat_ops_failures WHERE id = ?').get(id) as { message: string }).message;

  it('are counted, or say where to look instead, once the days are over; no other record is', () => {
    const intent = '01JAAAAAAAAAAAAAAAAAAAAAAA';
    const message = platformIntentFailureMessage(intent, LONG);
    file('old', 'intent.send-email', at(0), message);
    file('young', 'intent.send-email', at(1), message);
    file('tenants', 'intent.send-email', at(0), 'a mail was not sent (reference R)', 'T1');
    file('other', 'intent.connector:test', at(0), message);
    raw.prepare('INSERT INTO _substrat_issues VALUES (?, ?, ?, ?, ?)').run('F', 'intent.connect-link-send', LONG, at(0), 'platform');
    const now = at(MAIL_PERSON_DAYS, 1);

    expect(clearMailFailureText(db, { now, mode: 'count', limit: 10 })).toEqual({ mode: 'count', records: 2, oldest: at(0), more: false });
    // Only the one word clears: anything else, from any caller, changes nothing.
    clearMailFailureText(db, { now, mode: 'on' as never, limit: 10 });
    expect(said('old')).toBe(message);
    expect(clearMailFailureText(db, { now, mode: 'clear', limit: 10 }).records).toBe(2);
    expect(said('old')).toContain(MAIL_FAILURE_WITHHELD);
    // An erasure still finds the record by its request.
    expect(intentIdOfFailureMessage(said('old'))).toBe(intent);
    expect([said('young'), said('tenants'), said('other')]).toEqual([message, 'a mail was not sent (reference R)', message]);
    expect((raw.prepare('SELECT last_message AS m FROM _substrat_issues').get() as { m: string }).m).toBe(MAIL_FAILURE_WITHHELD);
    expect(clearMailFailureText(db, { now, mode: 'clear', limit: 10 }).records).toBe(0);
  });
});
