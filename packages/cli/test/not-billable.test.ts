import { afterEach, describe, expect, it } from 'vitest';
import { endNotBillable, formatNotBillable, markNotBillable, notBillableInputOf } from '../src/not-billable.js';

const target = { controlPlaneUrl: 'http://cp', header: { authorization: 'Bearer t' }, tenantId: 'T1' };
const mark = { reason: 'internal demo team', setBy: 'staff-1', setAt: '2027-01-10T00:00:00.000Z', until: null, live: true, endedBy: null, endedAt: null };

describe('substrat billing not-billable (D-88)', () => {
  const orig = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = orig;
  });

  it('set PUTs the reason and end, and prints the mark with who set it', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Response.json({ tenantId: 'T1', mark });
    }) as unknown as typeof fetch;
    const reading = await markNotBillable(target, notBillableInputOf({ reason: 'internal demo team', until: '2027-06-01T00:00:00.000Z' }));
    expect([calls[0]!.url, calls[0]!.init.method]).toEqual(['http://cp/tenants/T1/billing/not-billable', 'PUT']);
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ reason: 'internal demo team', until: '2027-06-01T00:00:00.000Z' });
    expect(formatNotBillable(reading)).toBe('T1  NOT BILLED  no end date\n  reason  internal demo team\n  set by  staff-1 at 2027-01-10T00:00:00.000Z');
  });

  it("end prints that the month stays unbilled, and the plane's refusal of a tenant credential as worded", async () => {
    const ended = { ...mark, until: '2027-01-20T00:00:00.000Z', live: false, endedBy: 'staff-2', endedAt: '2027-01-20T00:00:00.000Z' };
    globalThis.fetch = (async () => Response.json({ tenantId: 'T1', mark: ended })) as unknown as typeof fetch;
    expect(formatNotBillable(await endNotBillable(target))).toBe(
      'T1  NOT BILLED  ended 2027-01-20T00:00:00.000Z; this month stays unbilled\n  reason  internal demo team\n' +
        '  set by  staff-1 at 2027-01-10T00:00:00.000Z\n  ended by  staff-2 at 2027-01-20T00:00:00.000Z',
    );
    globalThis.fetch = (async () =>
      Response.json({ title: 'Forbidden', status: 403, detail: 'only platform staff mark a team not billable', code: 'forbidden' }, { status: 403 })) as unknown as typeof fetch;
    await expect(endNotBillable(target)).rejects.toThrow(/billing not-billable end refused \(403 forbidden\): only platform staff mark a team not billable/);
  });

  it('a set without a reason is refused before the wire', () => {
    expect(() => notBillableInputOf({ reason: ' ' })).toThrow('--reason is required');
  });
});
