import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { EmailError } from '@substrat-run/adapter-email';
import { SEND_EMAIL_KIND, isPlatformRequest, platformRequestEntry, sendEmailRequest, type PlatformRequest } from '@substrat-run/contracts';
import { MAIL_PERSON_DAYS, ulid } from '@substrat-run/kernel';
import { SCHEMA_STATEMENTS } from '../db/ddl.generated.js';
import type { SqlExec } from '../src/introspect.js';
import { IntentEmailTransport } from '../src/email-intent.js';
import {
  MAX_PENDING_ISSUER_REQUESTS,
  SETTLED_RETENTION_DAYS,
  enqueuePlatformRequest,
  erasePlatformRequestsTo,
  pendingPlatformRequests,
  platformRequestHistory,
  settlePlatformRequest,
  settledBefore,
  clearsStoredMail,
  clearDueRecipients,
} from '../src/platform-requests.js';

/**
 * The issuer's intent journal (#3374, decision (e)): what the platform's drain reads and settles
 * over `/internal/platform-requests`, held to the kernel table's rules. The real issuer object
 * and its routes are driven in workerd (`test/workerd/platform-requests.test.ts`).
 */

const T0 = new Date('2026-11-30T10:00:00.000Z');
const DAY = 24 * 60 * 60_000;

let db: Database.Database;
let sql: SqlExec;

beforeEach(() => {
  db = new Database(':memory:');
  for (const statement of SCHEMA_STATEMENTS) db.exec(statement);
  sql = {
    exec(query: string, ...bindings: unknown[]) {
      const stmt = db.prepare(query);
      const rows = stmt.reader ? (stmt.all(...(bindings as [])) as Record<string, unknown>[]) : (stmt.run(...(bindings as [])), []);
      return { columnNames: [], toArray: () => rows, raw: () => [][Symbol.iterator]() };
    },
  };
});

const reset = {
  to: { email: 'ada@example.com' },
  from: { email: 'ignored@example.com', name: 'Acme Sign-in' },
  subject: 'Reset your password',
  html: '<a href="https://auth.acme.test/reset?token=secret-token">Reset</a>',
  text: 'https://auth.acme.test/reset?token=secret-token',
};

const only = (): PlatformRequest => {
  const [row, ...rest] = pendingPlatformRequests(sql);
  expect(rest).toEqual([]);
  return platformRequestEntry.parse(row) as PlatformRequest;
};

describe('the intent transport', () => {
  it("writes one send-email the drain's schema accepts, as the platform's sender, cleared once it settles", async () => {
    const transport = new IntentEmailTransport({ sql, now: () => T0 });
    expect(transport.written).toBe(false);
    expect(await transport.send(reset)).toEqual({ delivered: [], queued: ['ada@example.com'], bounced: [] });
    expect(transport.written).toBe(true);

    const row = only();
    expect(row).toMatchObject({ kind: SEND_EMAIL_KIND, status: 'pending', attempts: 0, requestedAt: T0.toISOString(), requestedBy: { system: 'auth-server' } });
    // The relay's sender rule: only the display name travels, never the message's from address.
    expect(sendEmailRequest.parse(row.payload)).toEqual({
      to: 'ada@example.com',
      subject: reset.subject,
      html: reset.html,
      text: reset.text,
      fromName: 'Acme Sign-in',
      clearOnSettle: true,
    });
  });

  it('refuses what the relay refused, as an EmailError, and writes nothing', async () => {
    const transport = new IntentEmailTransport({ sql, now: () => T0 });
    await expect(transport.send({ ...reset, to: [{ email: 'a@example.com' }, { email: 'b@example.com' }] })).rejects.toBeInstanceOf(EmailError);
    await expect(transport.send({ ...reset, to: { email: 'not-an-address' } })).rejects.toBeInstanceOf(EmailError);
    expect(transport.written).toBe(false);
    expect(pendingPlatformRequests(sql)).toEqual([]);
  });

  it(`refuses at ${MAX_PENDING_ISSUER_REQUESTS} pending, as an EmailError`, async () => {
    db.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO platform_request (id, kind, payload, requested_at)
       SELECT printf('01JPLANTED%016d', i), 'send-email', '{}', ? FROM n`,
    ).run(MAX_PENDING_ISSUER_REQUESTS, T0.toISOString());
    await expect(new IntentEmailTransport({ sql, now: () => T0 }).send(reset)).rejects.toThrow(/already has 256 requests waiting/);
  });
});

describe('the settle, as the kernel settles', () => {
  it('moves only a pending row, counts one attempt, and clears the message it carried', () => {
    const id = enqueuePlatformRequest(sql, { kind: SEND_EMAIL_KIND, payload: { ...sendEmailRequest.parse({ to: 'ada@example.com', subject: 's', html: 'h', text: 't', clearOnSettle: true }) } }, T0);
    // A retry leaves it pending and counts the attempt; the message is still there to send.
    expect(settlePlatformRequest(sql, id, { status: 'pending', lastError: 'throttled' }, T0)).toBe(true);
    expect(only()).toMatchObject({ attempts: 1, lastError: 'throttled', settledAt: null, payload: { html: 'h' } });

    const at = new Date(T0.getTime() + 60_000);
    expect(settlePlatformRequest(sql, id, { status: 'done', result: { messageId: 'm-1' } }, at)).toBe(true);
    const [settled] = platformRequestHistory(sql);
    expect(settled).toMatchObject({ status: 'done', attempts: 2, settledAt: at.toISOString(), result: { messageId: 'm-1' } });
    expect((settled as PlatformRequest).payload).toEqual({
      to: 'ada@example.com',
      clearOnSettle: true,
      _substratCleared: { reason: 'settled', at: at.toISOString(), fields: ['subject', 'html', 'text'], personUntil: new Date(at.getTime() + MAIL_PERSON_DAYS * DAY).toISOString() },
    });
    // A repeated settle — a drain whose answer was lost — changes nothing.
    expect(settlePlatformRequest(sql, id, { status: 'failed', lastError: 'late' }, at)).toBe(false);
    expect(platformRequestHistory(sql)[0]).toMatchObject({ status: 'done', attempts: 2, lastError: null });
  });
});

describe('what the journal keeps', () => {
  afterEach(() => void vi.restoreAllMocks());

  it(`clears who a settled mail was to, and why it was refused, on the first look after ${MAIL_PERSON_DAYS} days, never on a write`, () => {
    const mail = { to: 'ada@example.com', subject: 's', html: 'h', text: 't', fromName: 'Ada', clearOnSettle: true };
    const refused = enqueuePlatformRequest(sql, { kind: SEND_EMAIL_KIND, payload: mail }, T0);
    const waiting = enqueuePlatformRequest(sql, { kind: SEND_EMAIL_KIND, payload: mail }, T0);
    db.prepare(`INSERT INTO platform_request (id, kind, payload, status, requested_at, settled_at) VALUES ('0BROKEN', 'send-email', 'not json', 'done', ?, ?)`).run(T0.toISOString(), T0.toISOString());
    settlePlatformRequest(sql, refused, { status: 'failed', lastError: 'no mailbox for Ada' }, T0);
    settlePlatformRequest(sql, waiting, { status: 'pending', lastError: 'throttled' }, T0);
    const row = (id: string) => db.prepare('SELECT status, payload, last_error, settled_at FROM platform_request WHERE id = ?').get(id) as Record<string, string>;
    const due = T0.getTime() + MAIL_PERSON_DAYS * DAY;

    // A write reads no mail of anyone's: the look is the object's alarm's, and a settle's once an hour.
    enqueuePlatformRequest(sql, { kind: 'other', payload: {} }, new Date(due));
    expect(row(refused)).toMatchObject({ last_error: 'no mailbox for Ada', payload: expect.stringContaining('ada@') });
    // A look before the time clears nothing, and answers when it is next needed.
    expect(clearDueRecipients(sql, new Date(due - 1))).toBe(due);
    expect(row(refused)).toMatchObject({ last_error: 'no mailbox for Ada', payload: expect.stringContaining('ada@') });
    expect(clearDueRecipients(sql, new Date(due))).toBeNull();
    expect(JSON.stringify(row(refused))).not.toMatch(/ada/i);
    expect(row(refused)).toMatchObject({ status: 'failed', settled_at: T0.toISOString() });
    expect(JSON.parse(row(waiting).payload!)).toEqual(mail);
    expect(row(waiting).last_error).toBe('throttled');
    expect(row('0BROKEN').payload).toBe('not json');
  });

  it('a due mail that clearing changes nothing else in loses its time, so no look answers a time that has passed', () => {
    // A marked mail with neither `to` nor `fromName` (a restored or hand-written row): nothing of a person is left to take.
    const past = new Date(T0.getTime() - DAY).toISOString();
    db.prepare(`INSERT INTO platform_request (id, kind, payload, status, requested_at, settled_at) VALUES ('0BARE', 'send-email', ?, 'done', ?, ?)`).run(
      JSON.stringify({ _substratCleared: { reason: 'settled', at: past, fields: ['subject', 'html', 'text'], personUntil: past } }),
      past,
      past,
    );
    for (const look of [0, 1, 2]) {
      const next = clearDueRecipients(sql, new Date(T0.getTime() + look * 60_000));
      expect(next === null || next > T0.getTime() + look * 60_000).toBe(true);
    }
    const mark = JSON.parse((db.prepare(`SELECT payload FROM platform_request WHERE id = '0BARE'`).get() as { payload: string }).payload)._substratCleared;
    expect(mark).toEqual({ reason: 'settled', at: past, fields: ['subject', 'html', 'text'] });
    // A mark whose time is not a time asks for no alarm, look after look.
    db.prepare(`INSERT INTO platform_request (id, kind, payload, status, requested_at, settled_at) VALUES ('0NOTIME', 'send-email', ?, 'done', ?, ?)`).run(
      JSON.stringify({ _substratCleared: { reason: 'settled', at: past, fields: ['subject', 'html', 'text'], personUntil: 'not a time' } }),
      past,
      past,
    );
    for (const look of [0, 1, 2]) expect(clearDueRecipients(sql, new Date(T0.getTime() + look * 60 * 60_000))).toBeNull();
  });

  it('mail settled before a settle marked it is only counted until the setting says exactly `on`, then keeps its days', () => {
    const said: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => void said.push(line));
    // As the version before wrote them: the message gone, the address there, no time beside the mark.
    const before = JSON.stringify({ to: 'ada@example.com', fromName: 'Ada', clearOnSettle: true, _substratCleared: { reason: 'settled', at: T0.toISOString(), fields: ['subject'] } });
    const plant = (id: string, days: number) =>
      db.prepare(`INSERT INTO platform_request (id, kind, payload, status, last_error, requested_at, settled_at) VALUES (?, 'send-email', ?, 'failed', 'no mailbox for Ada', ?, ?)`)
        .run(id, before, T0.toISOString(), new Date(T0.getTime() + days * DAY).toISOString());
    plant('0OLD', 0);
    plant('0YOUNG', 10);
    const payload = (id: string) => (db.prepare('SELECT payload FROM platform_request WHERE id = ?').get(id) as { payload: string }).payload;
    const now = new Date(T0.getTime() + 20 * DAY);

    for (const setting of [undefined, '', 'ON', 'true', ' on']) expect(clearsStoredMail(setting)).toBe(false);
    enqueuePlatformRequest(sql, { kind: 'other', payload: {} }, now);
    expect(settledBefore(sql, now, 'S1', clearsStoredMail(undefined))).toBe(2);
    expect([payload('0OLD'), payload('0YOUNG')]).toEqual([before, before]);
    expect(said.map((line) => JSON.parse(line))).toEqual([{ substrat: 'issuer-settled-mail', scopeId: 'S1', mode: 'count', mails: 2, oldest: T0.toISOString() }]);

    expect(settledBefore(sql, now, 'S1', clearsStoredMail('on'))).toBe(2);
    expect(payload('0OLD')).not.toMatch(/ada/i);
    expect(payload('0YOUNG')).toContain('ada@');
    expect(settledBefore(sql, now, 'S1', true)).toBe(0);
    expect(clearDueRecipients(sql, new Date(T0.getTime() + 24 * DAY))).toBeNull();
    expect(payload('0YOUNG')).not.toMatch(/ada/i);
    expect(said.join()).not.toMatch(/ada/i);
  });

  it(`prunes settled rows past ${SETTLED_RETENTION_DAYS} days on the next write, never a pending one`, () => {
    const old = enqueuePlatformRequest(sql, { kind: SEND_EMAIL_KIND, payload: {} }, T0);
    const stale = enqueuePlatformRequest(sql, { kind: SEND_EMAIL_KIND, payload: {} }, T0);
    settlePlatformRequest(sql, old, { status: 'done' }, T0);
    const later = new Date(T0.getTime() + (SETTLED_RETENTION_DAYS + 1) * DAY);
    const fresh = enqueuePlatformRequest(sql, { kind: SEND_EMAIL_KIND, payload: {} }, later);
    expect(platformRequestHistory(sql).map((r) => (isPlatformRequest(r) ? r.id : null))).toEqual([fresh, stale]);
  });

  it("a person's erasure takes every row addressed to them, and a row that is not JSON does not stop it", () => {
    const transport = new IntentEmailTransport({ sql, now: () => T0 });
    void transport.send(reset);
    void transport.send({ ...reset, to: { email: 'Bo@Example.com' } });
    db.prepare(`INSERT INTO platform_request (id, kind, payload, requested_at) VALUES (?, 'send-email', 'not json', ?)`).run(ulid(), T0.toISOString());
    erasePlatformRequestsTo(sql, 'ADA@example.com');
    const left = platformRequestHistory(sql);
    expect(left).toHaveLength(2);
    // The broken row is named, not thrown for the list (#1588).
    expect(left.find((r) => isPlatformRequest(r) && r.decodeError !== undefined)).toMatchObject({ payload: null, decodeError: 'undecodable: payload' });
    expect(left.find((r) => isPlatformRequest(r) && r.decodeError === undefined)).toMatchObject({ payload: { to: 'Bo@Example.com' } });
  });
});
