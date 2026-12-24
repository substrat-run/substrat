import { describe, expect, it } from 'vitest';
import {
  declarableEntitlementKey,
  NOT_BILLABLE_ENTITLEMENT,
  PAYMENT_METHOD_ENTITLEMENT,
  notBillableMarkOf,
  payerHoldsCard,
  payerMayBeCharged,
  payerMayBeStopped,
  payerStandingOf,
  readPayerStanding,
} from '../src/index.js';

const AT = '2027-01-20T12:00:00.000Z';
const mark = (expiresAt: string | null) => ({ entitlementKey: NOT_BILLABLE_ENTITLEMENT, expiresAt, plan: null });
const card = { entitlementKey: PAYMENT_METHOD_ENTITLEMENT, expiresAt: null };

describe('payerStandingOf (D-88, not billable)', () => {
  it('a mark wins over a card, and carries only its end; it is not a card', () => {
    const s = payerStandingOf([card, mark(null)], AT);
    expect(s).toEqual({ kind: 'not-billable', card: true, span: { until: null, live: true } });
    expect([payerMayBeStopped(s), payerMayBeCharged(s), payerHoldsCard(s)]).toEqual([false, false, true]);
    expect(payerHoldsCard(payerStandingOf([mark(null)], AT))).toBe(false);
  });

  it("staff's record comes from the log: a note sets it, a later row ends it without touching who set it", () => {
    const set = { actor: 'staff:a', at: '2027-01-10T00:00:00.000Z', after: { entitlementKey: NOT_BILLABLE_ENTITLEMENT, note: 'pilot' } };
    const end = { actor: 'staff:b', at: '2027-01-15T00:00:00.000Z', after: { entitlementKey: NOT_BILLABLE_ENTITLEMENT, expiresAt: '2027-01-15T00:00:00.000Z' } };
    const other = { actor: 'staff:c', at: '2027-01-16T00:00:00.000Z', after: { entitlementKey: PAYMENT_METHOD_ENTITLEMENT } };
    const span = { until: '2027-01-15T00:00:00.000Z', live: false };
    expect(notBillableMarkOf(span, [set, end, other])).toEqual({
      ...span, reason: 'pilot', setBy: 'staff:a', setAt: '2027-01-10T00:00:00.000Z', endedBy: 'staff:b', endedAt: '2027-01-15T00:00:00.000Z',
    });
  });

  it.each([
    ['ended earlier in the judged month: still covers it', '2027-01-15T00:00:00.000Z', undefined, 'not-billable'],
    ['ended at the judged month’s first instant: does not', '2027-01-01T00:00:00.000Z', undefined, 'none'],
    ['ended last month: does not cover this one', '2026-12-20T00:00:00.000Z', undefined, 'none'],
    ['ended in February, judging January at a February charge', '2027-02-02T00:00:00.000Z', '2027-01', 'not-billable'],
  ])('a mark %s', (_, expiresAt, month, kind) => {
    const at = month ? '2027-02-03T00:00:00.000Z' : AT;
    const s = payerStandingOf([mark(expiresAt)], at, month);
    expect(s.kind).toBe(kind);
    if (s.kind === 'not-billable') expect(s.span.live).toBe(false);
  });

  it('without a mark: a live card is chargeable, a lapsed one is not a card', () => {
    expect(payerStandingOf([card], AT)).toEqual({ kind: 'card', until: null });
    expect(payerMayBeCharged(payerStandingOf([card], AT))).toBe(true);
    // An older staff exemption: a card grant with an end date, no card behind it, never charged.
    const exempt = payerStandingOf([{ ...card, expiresAt: '2027-06-01T00:00:00.000Z' }], AT);
    expect([exempt.kind, payerMayBeStopped(exempt), payerMayBeCharged(exempt)]).toEqual(['card', false, false]);
    const lapsed = payerStandingOf([{ ...card, expiresAt: '2027-01-01T00:00:00.000Z' }], AT);
    expect(lapsed.kind).toBe('none');
    expect(payerMayBeStopped(lapsed)).toBe(true);
  });

  it('a read that fails is unreadable: neither stopped nor charged, never thrown', async () => {
    const s = await readPayerStanding(() => Promise.reject(new Error('directory down')), AT);
    expect(s).toEqual({ kind: 'unreadable', error: 'directory down' });
    expect(payerMayBeStopped(s)).toBe(false);
    expect(payerMayBeCharged(s)).toBe(false);
  });

  it('the mark is a platform key: no app may declare it, a manager included', () => {
    expect(declarableEntitlementKey('not-billable', NOT_BILLABLE_ENTITLEMENT)).toBe(false);
    expect(declarableEntitlementKey('acme/manager', NOT_BILLABLE_ENTITLEMENT, ['todo'])).toBe(false);
  });
});
