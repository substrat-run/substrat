import { describe, it, expect } from 'vitest';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts';
import { MailInAddressError, mailInAddress, type MailInAddressRequest } from '../src/index.js';

/**
 * The harness half of a scope's mail-in address (#2611). It decides nothing — the operation
 * checked the permission, the control plane re-derives the landing — so what is pinned is the
 * wire: the route, the platform secret header, a body naming this scope and only what was asked,
 * and a refusal that keeps its status.
 */
describe('mailInAddress — the harness effects, the operation decides', () => {
  const access = {
    controlPlaneUrl: 'https://cp.example/',
    platformSecret: 'platform-secret',
    tenantId: '01J0000000000000000000TENA',
    scopeId: '01J0000000000000000000APPA',
  };
  const address = {
    address: 'mail+docs-abcdefghijklmnop@in.example',
    connectionId: '01J0000000000000000000C0NN',
    tenantId: access.tenantId,
    scopeId: access.scopeId,
    vertical: 'docs',
    operation: 'docs/receive-mail',
    permission: 'docs:receive-mail',
    allowlist: ['me@example.com'],
    createdAt: '2026-10-26T09:00:00.000Z',
    createdBy: '01J000000000000000ADMIN',
    stats: { received: 0, delivered: 0, rejected: 0, deadLettered: 0, pending: 0, lastReceivedAt: null, lastRejectedAt: null, lastRejectReason: null },
  };
  const seam = (status: number, body: unknown) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    return { calls, fetchImpl, sent: () => JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown> };
  };

  it('posts the action for this scope to the relay, with the platform secret', async () => {
    const s = seam(200, { address });
    const got = await mailInAddress({ ...access, action: 'request', createdBy: '01J000000000000000ADMIN', allowlist: ['me@example.com'], fetchImpl: s.fetchImpl });
    expect(got?.address).toBe(address.address);
    expect(s.calls[0]!.url).toBe('https://cp.example/internal/mail-in/address');
    expect((s.calls[0]!.init.headers as Record<string, string>)[PLATFORM_SECRET_HEADER]).toBe('platform-secret');
    expect(s.sent()).toEqual({ tenantId: access.tenantId, scopeId: access.scopeId, action: 'request', createdBy: '01J000000000000000ADMIN', allowlist: ['me@example.com'] });
  });

  it('answers null for a scope with no address, and sends nothing it was not given', async () => {
    const s = seam(200, { address: null });
    expect(await mailInAddress({ ...access, action: 'get', fetchImpl: s.fetchImpl })).toBeNull();
    expect(s.sent()).toEqual({ tenantId: access.tenantId, scopeId: access.scopeId, action: 'get' });
  });

  it('needs createdBy for every action but get, in the type as the relay does at run time', () => {
    const read: MailInAddressRequest = { ...access, action: 'get' };
    // @ts-expect-error — a mutating action names the principal whose check authorized it
    const revoke: MailInAddressRequest = { ...access, action: 'revoke' };
    expect([read.action, revoke.action]).toEqual(['get', 'revoke']);
  });

  it('reads the address on the proof alone, sending no credential it was not given (#3374 (d)(2))', async () => {
    const { platformSecret: _, ...proven } = access;
    const s = seam(200, { address });
    expect((await mailInAddress({ ...proven, action: 'get', fetchImpl: s.fetchImpl }))?.address).toBe(address.address);
    expect(PLATFORM_SECRET_HEADER in (s.calls[0]!.init.headers as Record<string, string>)).toBe(false);
    // A write still presents it, in the type as the relay does at run time.
    // @ts-expect-error — request, rotate and revoke carry the platform credential
    const write: MailInAddressRequest = { ...proven, action: 'revoke', createdBy: '01J000000000000000ADMIN' };
    expect(write.action).toBe('revoke');
  });

  it("keeps the platform's refusal and its status", async () => {
    const s = seam(409, { error: "vertical 'docs' declares no mail-in landing" });
    const err = await mailInAddress({ ...access, action: 'request', createdBy: 'p', fetchImpl: s.fetchImpl }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MailInAddressError);
    expect(err).toMatchObject({ status: 409, message: expect.stringContaining('declares no mail-in landing') });
  });
});
