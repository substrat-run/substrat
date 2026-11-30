import { describe, expect, it } from 'vitest';
import { SEND_EMAIL_KIND, sendEmailRequest } from '@substrat-run/contracts';
import { CLEARED_EMAIL_MARKER, clearedEmailPayload } from '../src/email-intent.js';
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
  const row = (payload: unknown) => ({
    id: '01JAAAAAAAAAAAAAAAAAAAAAAA',
    kind: SEND_EMAIL_KIND,
    payload: JSON.stringify(payload),
    requested_by: '{}',
    impersonation: null,
    requested_at: AT,
  });
  const bodyOf = (payload: unknown) =>
    JSON.parse(JSON.parse(messagesOf('intent', [row(payload)], { tenantId: 'T', scopeId: 'S' })[0]!.body).payload);

  it('hands a flagged intent off cleared, and an unflagged one whole', () => {
    expect(bodyOf(asked)).toMatchObject({ to: 'ada@example.com', [CLEARED_EMAIL_MARKER]: { reason: 'handed-off', at: AT } });
    expect(JSON.stringify(bodyOf(asked))).not.toContain('capability-123');
    expect(bodyOf({ ...asked, clearOnSettle: undefined })).toMatchObject({ text: asked.text });
  });
});
