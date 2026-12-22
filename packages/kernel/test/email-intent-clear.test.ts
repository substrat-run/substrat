import { describe, expect, it } from 'vitest';
import { DELIVER_LOGOUT_KIND, MAIL_IN_ADDRESS_KIND, SEND_EMAIL_KIND, mailInAddressIntent, sendEmailRequest } from '@substrat-run/contracts';
import { CLEARED_EMAIL_MARKER, clearedEmailPayload, clearedIntentPayload } from '../src/email-intent.js';
import { messagesOf } from '../src/delivery-broker.js';

/**
 * #3568: what a cleared send-email payload keeps and loses. The adapters' half — that every settle
 * runs it, in its transaction — is the shared scope-host suite's.
 */
const asked = {
  to: 'ada@example.com',
  subject: 'Confirm',
  html: '<a href="https://desk.example/c?t=capability-123">Confirm</a>',
  text: 'https://desk.example/c?t=capability-123',
  fromName: 'Ada',
  about: { entityType: 'signup', entityId: 'S1' },
  clearOnSettle: true as const,
};
const AT = '2026-11-30T10:00:00.000Z';

describe('clearedEmailPayload (#3568)', () => {
  it('drops the message and each field clearAlso names, keeps the envelope, and marks what went', () => {
    const out = JSON.parse(clearedEmailPayload(JSON.stringify({ ...asked, clearAlso: ['about'] }), AT)!);
    expect(out).toEqual({
      to: 'ada@example.com',
      fromName: 'Ada',
      clearOnSettle: true,
      clearAlso: ['about'],
      [CLEARED_EMAIL_MARKER]: { reason: 'settled', at: AT, fields: ['subject', 'html', 'text', 'about'] },
    });
    // A cleared row is never mail again: the drain's parse refuses it.
    expect(sendEmailRequest.safeParse(out).success).toBe(false);
  });

  it('leaves alone what did not ask, what is already cleared, and what is not a payload', () => {
    const once = clearedEmailPayload(JSON.stringify(asked), AT)!;
    expect(clearedEmailPayload(once, '2026-12-01T00:00:00.000Z')).toBeNull();
    expect(clearedEmailPayload(JSON.stringify({ ...asked, clearOnSettle: undefined }), AT)).toBeNull();
    expect(clearedEmailPayload('not json', AT)).toBeNull();
  });

  it('the schema refuses clearAlso without clearOnSettle, and a field it does not know', () => {
    expect(sendEmailRequest.safeParse({ ...asked, clearOnSettle: undefined, clearAlso: ['fromName'] }).success).toBe(false);
    expect(sendEmailRequest.safeParse({ ...asked, clearAlso: ['to'] }).success).toBe(false);
    expect(sendEmailRequest.safeParse({ ...asked, clearAlso: ['fromName'] }).success).toBe(true);
  });
});

describe('the broker never holds a message that asked to be cleared (#3568)', () => {
  const row = (payload: unknown, kind: string = SEND_EMAIL_KIND) => ({
    id: '01JAAAAAAAAAAAAAAAAAAAAAAA',
    kind,
    payload: JSON.stringify(payload),
    requested_by: '{}',
    impersonation: null,
    requested_at: AT,
  });
  const bodyOf = (payload: unknown, kind?: string) =>
    JSON.parse(JSON.parse(messagesOf('intent', [row(payload, kind)], { tenantId: 'T', scopeId: 'S' })[0]!.body).payload);

  it('hands a flagged intent off cleared, and an unflagged one whole', () => {
    expect(bodyOf(asked)).toMatchObject({ to: 'ada@example.com', [CLEARED_EMAIL_MARKER]: { reason: 'handed-off', at: AT } });
    expect(JSON.stringify(bodyOf(asked))).not.toContain('capability-123');
    expect(bodyOf({ ...asked, clearOnSettle: undefined })).toMatchObject({ text: asked.text });
  });

  it('hands a mail-in address request off without its allowlist (#3374)', () => {
    expect(bodyOf({ action: 'rotate', allowlist: ['ada@example.com'] }, MAIL_IN_ADDRESS_KIND)).toEqual({
      action: 'rotate',
      [CLEARED_EMAIL_MARKER]: { reason: 'handed-off', at: AT, fields: ['allowlist'] },
    });
  });
});

/**
 * #3374, the follow-up #3618 named: a mail-in address request's allowlist has no reader once the
 * request settles (the platform's address book holds the list), and no `subjectId` an erasure could
 * reach it by, so every settle clears it. No flag asks for it.
 */
describe('clearedIntentPayload: a mail-in address request (#3374)', () => {
  const ask = { action: 'request', allowlist: ['ada@example.com', '@example.org'] };

  it('drops the allowlist, keeps the action, marks what went, and is never a request again', () => {
    const out = JSON.parse(clearedIntentPayload(MAIL_IN_ADDRESS_KIND, JSON.stringify(ask), AT)!);
    expect(out).toEqual({ action: 'request', [CLEARED_EMAIL_MARKER]: { reason: 'settled', at: AT, fields: ['allowlist'] } });
    expect(mailInAddressIntent.safeParse(ask).success).toBe(true);
    expect(mailInAddressIntent.safeParse(out).success).toBe(false);
  });

  it('leaves alone a request with no allowlist, one already cleared, what is not a payload, and every other kind', () => {
    const once = clearedIntentPayload(MAIL_IN_ADDRESS_KIND, JSON.stringify(ask), AT)!;
    expect(clearedIntentPayload(MAIL_IN_ADDRESS_KIND, once, '2026-12-01T00:00:00.000Z')).toBeNull();
    expect(clearedIntentPayload(MAIL_IN_ADDRESS_KIND, JSON.stringify({ action: 'revoke' }), AT)).toBeNull();
    expect(clearedIntentPayload(MAIL_IN_ADDRESS_KIND, 'not json', AT)).toBeNull();
    expect(clearedIntentPayload('connection-bind', JSON.stringify({ ...ask, connectionId: 'c' }), AT)).toBeNull();
  });
});

describe('clearedIntentPayload: a back-channel logout', () => {
  it('keeps the app it was for and nothing else, once', () => {
    const scopeId = '01JAAAAAAAAAAAAAAAAAAAAAAA';
    const mark = { reason: 'settled', at: AT, fields: ['logoutToken'] };
    const once = clearedIntentPayload(DELIVER_LOGOUT_KIND, JSON.stringify({ scopeId, logoutToken: 'a.b.c', other: 'a.b.c' }), AT)!;
    expect(JSON.parse(once)).toEqual({ scopeId, [CLEARED_EMAIL_MARKER]: mark });
    expect(clearedIntentPayload(DELIVER_LOGOUT_KIND, once, AT)).toBeNull();
  });

  it.each([
    ['a token beside a real mark', { logoutToken: 'a.b.c', [CLEARED_EMAIL_MARKER]: { reason: 'settled', at: AT, fields: ['logoutToken'] } }],
    ['a token inside the mark', { [CLEARED_EMAIL_MARKER]: { reason: 'settled', at: AT, fields: ['a.b.c'] } }],
    ['a token inside the scope id', { scopeId: { logoutToken: 'a.b.c' } }],
  ])('clears %s', (_what, ask) => {
    expect(clearedIntentPayload(DELIVER_LOGOUT_KIND, JSON.stringify(ask), AT)).not.toContain('a.b.c');
  });
});
