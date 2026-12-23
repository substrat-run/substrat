import { describe, expect, it } from 'vitest';
import { sendEmailRequest } from '../src/email-intent.js';
import type { PlatformRequestEntry } from '../src/platform-request.js';
import {
  HIDDEN_MARKER,
  hiddenQueryRefusal,
  hiddenTableRefusal,
  viewedDumpTables,
  viewedMessageBody,
  viewedPlatformRequest,
  viewedTablePage,
} from '../src/platform-request-view.js';

const LINK = 'https://app.example/reset?t=s3cr3t-value';
const MAIL = { to: 'ada@example.com', subject: `Code ${LINK}`, html: `<a href="${LINK}">x</a>`, text: LINK };
const JOURNAL = '_substrat_platform_requests';

const view = (kind: string, payload: unknown, over: Record<string, unknown> = {}) =>
  viewedPlatformRequest({
    id: '01JZ0000000000000000000000', kind, payload, status: 'pending', attempts: 2, lastError: 'HTTP 503',
    result: null, requestedAt: '2026-12-22T10:00:00.000Z', settledAt: null, ...over,
  } as unknown as PlatformRequestEntry) as unknown as Record<string, unknown>;

describe('what a person may see of a platform intent', () => {
  it.each(['pending', 'done', 'failed'])('a %s mail shows its addresses and its state, never its text', (status) => {
    const seen = view('send-email', { ...MAIL, clearOnSettle: true }, { status, result: { sent: true, messageId: 'm-1', echo: LINK } });
    expect(seen).toMatchObject({ kind: 'send-email', status, attempts: 2, lastError: 'HTTP 503' });
    expect(seen.payload).toEqual({ to: MAIL.to, clearOnSettle: true, [HIDDEN_MARKER]: true });
    expect(seen.result).toEqual({ sent: true, messageId: 'm-1', [HIDDEN_MARKER]: true });
  });

  it.each([
    ['a kind nobody has listed', 'brand-new-kind', { token: LINK }, { [HIDDEN_MARKER]: true }],
    ['an object under a listed name', 'send-email', { to: { hidden: LINK } }, { [HIDDEN_MARKER]: true }],
    ['a payload that is only text', 'send-email', LINK, { [HIDDEN_MARKER]: true }],
    ["a provider delivery's event content", 'connector:scrive', { executorId: 'scrive', event: { type: 'a.b', payload: { v: LINK } } }, { executorId: 'scrive', event: { type: 'a.b' }, [HIDDEN_MARKER]: true }],
    ['nothing, when all of it is listed', 'connection-bind', { connectionId: 'c-1' }, { connectionId: 'c-1' }],
  ])('leaves out %s', (_name, kind, payload, expected) => {
    expect(view(kind, payload).payload).toEqual(expected);
  });

  const columns = ['id', 'kind', 'payload', 'result', 'status', 'requested_at'];
  const mailRow = ['1', 'send-email', JSON.stringify(MAIL), null, 'pending', 't'];
  const otherRow = ['2', 'app-kind', JSON.stringify({ a: 'b' }), null, 'pending', 't'];

  it.each([JOURNAL, 'platform_request'])('reduces the rows of %s in a table page and an export', (name) => {
    const page = viewedTablePage({ table: name, columns, rows: [mailRow, otherRow] } as never);
    expect(JSON.stringify(page)).not.toContain('s3cr3t');
    expect(JSON.parse(String(page.rows[1]![2]))).toEqual({ [HIDDEN_MARKER]: true });

    const [full] = viewedDumpTables([{ name, columns, rows: [mailRow, otherRow] } as never], true);
    // A full export is what a restore loads: another kind's row stays whole, and a mail's cannot be sent.
    expect(full!.rows[1]).toEqual(otherRow);
    expect(sendEmailRequest.safeParse(JSON.parse(String(full!.rows[0]![2]))).success).toBe(false);
    expect(JSON.stringify(viewedDumpTables([{ name, columns, rows: [mailRow, otherRow] } as never], false))).not.toMatch(/s3cr3t|"b\\"/);
  });

  it("leaves another table alone, and one that only shares the issuer journal's name", () => {
    for (const page of [{ table: 'notes', columns, rows: [mailRow] }, { table: 'platform_request', columns: ['id', 'payload'], rows: [['1', LINK]] }]) {
      expect(viewedTablePage(page as never)).toEqual(page);
    }
  });

  it("reduces an intent's row in the broker's views and leaves an event's", () => {
    const body = JSON.stringify({ id: '1', kind: 'send-email', payload: JSON.stringify(MAIL) });
    const seen = JSON.parse(viewedMessageBody('intent', body)!) as { payload: string };
    expect(JSON.parse(seen.payload)).toEqual({ to: MAIL.to, [HIDDEN_MARKER]: true });
    expect(viewedMessageBody('event', body)).toBe(body);
    expect(viewedMessageBody('intent', LINK)).toBeUndefined();
  });
});

describe('the SQL console over the journal', () => {
  it.each([
    `SELECT * FROM ${JOURNAL}`,
    `SELECT r.* FROM main.${JOURNAL} r`,
    `SELECT kind, "payload" FROM ${JOURNAL}`,
    `SELECT [payload] FROM "${JOURNAL.toUpperCase()}"`,
    `SELECT r./**/\`Payload\` FROM ${JOURNAL} r`,
    `SELECT result FROM '${JOURNAL}'`,
    `SELECT 1 FROM ${JOURNAL} WHERE payload LIKE 'a%'`,
    `WITH x(a) AS (SELECT payload FROM ${JOURNAL}) SELECT a FROM x`,
    `SELECT count(*), (SELECT group_concat(a) FROM (SELECT * FROM ${JOURNAL})) FROM ${JOURNAL}`,
    'SELECT c1 FROM _substrat_stage_ab12',
  ])('refuses %s', (sql) => {
    expect(hiddenQueryRefusal(sql)).toEqual(expect.any(String));
  });

  it.each([
    `SELECT kind, status, attempts, last_error FROM ${JOURNAL} ORDER BY requested_at`,
    `SELECT kind, count(*) FROM ${JOURNAL} GROUP BY kind`,
    'SELECT * FROM _substrat_outbox',
    'SELECT payload FROM notes',
  ])('runs %s', (sql) => {
    expect(hiddenQueryRefusal(sql)).toBeNull();
  });

  it('shows no working table of a copy', () => {
    expect(hiddenTableRefusal('_substrat_stage_ab12')).toEqual(expect.any(String));
    expect(hiddenTableRefusal(JOURNAL)).toBeNull();
  });
});
