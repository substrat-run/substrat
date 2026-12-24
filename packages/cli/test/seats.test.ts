import { afterEach, describe, expect, it } from 'vitest';
import { formatSeats, unseat } from '../src/seats.js';

// #3721: `substrat scope seats` / `substrat scope unseat`.
const OWNER = '01JZ0000000000000000PRN001';
const HOST = '01JZ0000000000000000S00001';
const target = { controlPlaneUrl: 'http://cp', header: { authorization: 'Bearer t' }, tenantId: 'T1', scopeId: 'S1' };
const SEATS = {
  seats: [
    { principal: OWNER, roleKey: 'admin', holder: 'person', owner: true },
    { principal: HOST, roleKey: 'listener', holder: 'unrecorded', owner: false },
  ],
};

describe('formatSeats', () => {
  it('prints one row per seat, with the holder its role records and the owner marked', () => {
    const lines = formatSeats(SEATS.seats as never);
    expect(lines[1]).toMatch(new RegExp(`${OWNER}\\s+admin\\s+person\\s+owner`));
    expect(lines[2]).toMatch(new RegExp(`${HOST}\\s+listener\\s+unrecorded \\(before #2480\\)`));
  });

  it('narrows to one role, and says so when nobody holds it', () => {
    expect(formatSeats(SEATS.seats as never, 'listener').join('\n')).not.toContain('admin');
    expect(formatSeats(SEATS.seats as never, 'encoder')).toEqual(["no seat in role 'encoder' in this scope"]);
  });
});

describe('unseat', () => {
  const orig = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = orig;
  });
  const recording = () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return url.endsWith('/take-back')
        ? Response.json({ principal: HOST, roleKey: 'listener', remaining: [], operationId: 'op1' })
        : Response.json(SEATS);
    }) as unknown as typeof fetch;
    return calls;
  };

  it('reads and prints the seats first, then takes back the one named', async () => {
    const calls = recording();
    const printed: string[] = [];
    const taken = await unseat(target, { principal: HOST, roleKey: 'listener' }, (l) => printed.push(l));
    expect(calls.map((c) => [c.init?.method ?? 'GET', c.url])).toEqual([
      ['GET', 'http://cp/tenants/T1/scopes/S1/role-seats'],
      ['POST', 'http://cp/tenants/T1/scopes/S1/role-seats/take-back'],
    ]);
    expect(JSON.parse(calls[1]!.init!.body as string)).toEqual({ principal: HOST, roleKey: 'listener' });
    expect(printed.join('\n')).toContain(HOST);
    expect(taken.operationId).toBe('op1');
    // The seat's role records no holder: the old release's provision hook seats it again at the next reconcile.
    expect(printed.join('\n')).toMatch(/next reconcile.*seats it again/);
  });

  it('sends systemHeld only when asked to', async () => {
    const calls = recording();
    await unseat(target, { principal: HOST, roleKey: 'listener', systemHeld: true }, () => {});
    expect(JSON.parse(calls[1]!.init!.body as string)).toEqual({ principal: HOST, roleKey: 'listener', systemHeld: true });
  });

  it('prints no reconcile warning for a person-held seat', async () => {
    recording();
    const printed: string[] = [];
    await unseat(target, { principal: OWNER, roleKey: 'admin' }, (l) => printed.push(l));
    expect(printed.join('\n')).not.toMatch(/next reconcile/);
  });

  it('takes nothing when the seat is not in the list it read', async () => {
    const calls = recording();
    await expect(unseat(target, { principal: HOST, roleKey: 'encoder' }, () => {})).rejects.toThrow(/holds no seat in role 'encoder'/);
    expect(calls.map((c) => c.init?.method ?? 'GET')).toEqual(['GET']);
  });
});
