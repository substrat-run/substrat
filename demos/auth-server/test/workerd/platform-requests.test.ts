/**
 * The hosted issuer asks for its mail by writing (#3374, decision (e)), on the real worker and the
 * real `AuthServerDO` in workerd: a password reset requested through the worker, as the router
 * delivers it, writes a `send-email` intent and flags the response for the router's kick; the
 * platform's drain reads it over `/internal/platform-requests` and settles it; the settle clears
 * the reset link. Nothing in the round calls the control plane — this suite has no control plane
 * and no `CONTROL_PLANE_URL` — which is the point.
 */
import { SELF, env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  PLATFORM_REQUEST_HEADER,
  SEND_EMAIL_KIND,
  platformRequestEntry,
  scopeId,
  sendEmailRequest,
  tenantId,
  type PlatformRequest,
} from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';

const installer = ulid();
const t = tenantId.parse(ulid());
const ADMIN = 'root@acme.test';
const PASSWORD = 'correct-horse-battery';

const platform = (path: string, init: RequestInit = {}, secret: string | null = env.PLATFORM_SECRET) =>
  SELF.fetch(`https://auth-server.test${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(secret ? { 'x-substrat-platform': secret } : {}) },
  });

async function installed() {
  const scope = scopeId.parse(ulid());
  const res = await platform('/internal/provision', {
    method: 'POST',
    body: JSON.stringify({ tenantId: t, scopeId: scope, owner: installer, installerSetup: { scopeId: scope, principal: installer, expiresAt: Date.now() + 60_000 }, slug: 'acme-auth', name: 'Acme Auth', config: { ADMIN_EMAIL: ADMIN, ADMIN_PASSWORD: PASSWORD } }),
  });
  expect(res.status).toBe(201);
  /** Through the worker, as the router delivers a request for this issuer's hostname. */
  const routed = (path: string, body: unknown) =>
    SELF.fetch(`https://auth.acme.test${path}`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'content-type': 'application/json',
        'x-substrat-tenant': t,
        'x-substrat-scope': scope,
        'x-substrat-router': env.ROUTER_SECRET,
      },
      body: JSON.stringify(body),
    });
  const pending = async (): Promise<PlatformRequest[]> => {
    const res = await platform(`/internal/platform-requests?tenantId=${t}&scopeId=${scope}`);
    expect(res.status).toBe(200);
    return ((await res.json()) as unknown[]).map((r) => platformRequestEntry.parse(r) as PlatformRequest);
  };
  const settle = (id: string, outcome: object, tenant: string = t) =>
    platform('/internal/platform-requests/settle', { method: 'POST', body: JSON.stringify({ tenantId: tenant, scopeId: scope, id, ...outcome }) });
  return { scope, routed, pending, settle };
}

describe('a hosted issuer asks for its mail by writing (#3374 (e))', () => {
  it('a reset writes one cleared-on-settle intent, flags the response, and the drain settles it', async () => {
    const issuer = await installed();
    // Seeding the bootstrap administrator sends them Better Auth's verification mail, as it did
    // through the relay; written at provision, it waits for the pass. The baseline here.
    const seeded = await issuer.pending();
    expect(seeded.map((r) => sendEmailRequest.parse(r.payload).subject)).toEqual(['Verify your email']);
    // Sign-in sends no mail: it writes nothing, and its response asks for no drain.
    const signIn = await issuer.routed('/api/auth/sign-in/email', { email: ADMIN, password: PASSWORD });
    expect(signIn.status).toBe(200);
    expect(signIn.headers.get(PLATFORM_REQUEST_HEADER)).toBeNull();
    expect(await issuer.pending()).toEqual(seeded);

    const reset = await issuer.routed('/api/auth/request-password-reset', { email: ADMIN, redirectTo: '/reset-password' });
    expect(reset.status).toBe(200);
    // The router's kick, naming this scope, as a kernel scope's response names its own.
    expect(reset.headers.get(PLATFORM_REQUEST_HEADER)).toBe(issuer.scope);

    const [intent, ...rest] = (await issuer.pending()).filter((r) => !seeded.some((s) => s.id === r.id));
    expect(rest).toEqual([]);
    expect(intent).toMatchObject({ kind: SEND_EMAIL_KIND, status: 'pending', attempts: 0 });
    const mail = sendEmailRequest.parse(intent!.payload);
    expect(mail).toMatchObject({ to: ADMIN, clearOnSettle: true });
    expect(mail.text).toContain('reset-password');

    // The drain's settle, with the outcome event it hands every send: dropped, the row settles.
    const done = await issuer.settle(intent!.id, {
      status: 'done',
      result: { messageId: 'm-1' },
      event: { type: 'email.sent', entity: { entityType: 'platform-request', entityId: intent!.id }, payload: { request: intent!.id } },
    });
    expect(done.status).toBe(200);
    expect(await issuer.pending()).toEqual(seeded);
    const history = await platform(`/internal/platform-requests/history?tenantId=${t}&scopeId=${issuer.scope}`);
    const [settled] = ((await history.json()) as unknown[]).map((r) => platformRequestEntry.parse(r) as PlatformRequest);
    expect(settled).toMatchObject({ id: intent!.id, status: 'done', attempts: 1, result: { messageId: 'm-1' } });
    // #3568: the reset link is gone; who it went to stays.
    expect(settled!.payload).toMatchObject({ to: ADMIN, _substratCleared: { reason: 'settled', fields: ['subject', 'html', 'text'], personUntil: expect.any(String) } });
    expect(JSON.stringify(settled!.payload)).not.toContain('reset-password');

    // Who it went to goes on the object's own alarm, which the settle made fire by that day: an issuer
    // that writes and settles nothing more still clears it. Moved to now here, as the day coming would.
    const stub = env.AUTH.get(env.AUTH.idFromName(issuer.scope));
    const until = Date.parse((settled!.payload as { _substratCleared: { personUntil: string } })._substratCleared.personUntil);
    const armed = await runInDurableObject(stub, (_i, state) => state.storage.getAlarm());
    expect(armed).not.toBeNull();
    expect(armed!).toBeLessThanOrEqual(until);
    await runInDurableObject(stub, async (instance, state) => {
      state.storage.sql.exec(`UPDATE platform_request SET payload = json_set(payload, '$._substratCleared.personUntil', ?) WHERE id = ?`, new Date(Date.now() - 1).toISOString(), intent!.id);
      // The run the runtime hands the object when that alarm comes.
      await (instance as unknown as { alarm(): Promise<void> }).alarm();
    });
    const after = await platform(`/internal/platform-requests/history?tenantId=${t}&scopeId=${issuer.scope}`);
    const [gone] = ((await after.json()) as unknown[]).map((r) => platformRequestEntry.parse(r) as PlatformRequest);
    expect(gone!.id).toBe(intent!.id);
    expect(JSON.stringify(gone)).not.toContain(ADMIN);
  });

  it('a handoff after a settle keeps the alarm that clears its address, and a quiet issuer still clears every one', async () => {
    const issuer = await installed();
    const stub = env.AUTH.get(env.AUTH.idFromName(issuer.scope));
    type Inner = { alarm(): Promise<void>; rearmAlarm(): Promise<void> };
    const alarmAt = () => runInDurableObject(stub, (_i, state) => state.storage.getAlarm());
    // An alarm has run, with the prune off: nothing is waiting, so the alarm is gone and the object knows it.
    await runInDurableObject(stub, (instance) => (instance as unknown as Inner).alarm());
    expect(await alarmAt()).toBeNull();
    // Mail 1 settles: the alarm fires by the day its address is due.
    const [first] = await issuer.pending();
    expect((await issuer.settle(first!.id, { status: 'done', result: { messageId: 'm-1' } })).status).toBe(200);
    const armed = await alarmAt();
    expect(armed).not.toBeNull();
    // Mail 2's handoff ends as every handoff does (`armHandoff`), with the alarm set for what is next: the address is.
    await runInDurableObject(stub, (instance) => (instance as unknown as Inner).rearmAlarm());
    expect(await alarmAt()).toBe(armed);
    expect((await issuer.routed('/api/auth/request-password-reset', { email: ADMIN, redirectTo: '/reset-password' })).status).toBe(200);
    const [second] = await issuer.pending();
    expect((await issuer.settle(second!.id, { status: 'done', result: { messageId: 'm-2' } })).status).toBe(200);
    expect(await alarmAt()).toBe(armed);

    // The issuer goes quiet and the days pass (moved to now here); the alarm clears both, and then asks for nothing.
    await runInDurableObject(stub, async (instance, state) => {
      state.storage.sql.exec(`UPDATE platform_request SET payload = json_set(payload, '$._substratCleared.personUntil', ?)`, new Date(Date.now() - 1).toISOString());
      await (instance as unknown as Inner).alarm();
    });
    const history = await platform(`/internal/platform-requests/history?tenantId=${t}&scopeId=${issuer.scope}`);
    const rows = (await history.json()) as unknown[];
    expect(rows.length).toBe(2);
    expect(JSON.stringify(rows)).not.toContain(ADMIN);
    expect(await alarmAt()).toBeNull();

    // A due mail clearing changes nothing else in (no `to`, no `fromName`) loses its time too: three alarms, none at once again.
    await runInDurableObject(stub, async (instance, state) => {
      const past = new Date(Date.now() - 1).toISOString();
      state.storage.sql.exec(
        `INSERT INTO platform_request (id, kind, payload, status, requested_at, settled_at) VALUES ('0BARE', 'send-email', ?, 'done', ?, ?)`,
        JSON.stringify({ _substratCleared: { reason: 'settled', at: past, fields: ['subject'], personUntil: past } }),
        past,
        past,
      );
      for (let i = 0; i < 3; i++) {
        await (instance as unknown as Inner).alarm();
        const next = await state.storage.getAlarm();
        expect(next === null || next > Date.now()).toBe(true);
      }
    });
  });

  it("answers only the platform, and only for the instance it recorded", async () => {
    const issuer = await installed();
    const ungated = await platform(`/internal/platform-requests?tenantId=${t}&scopeId=${issuer.scope}`, {}, null);
    const otherTenant = await platform(`/internal/platform-requests?tenantId=${tenantId.parse(ulid())}&scopeId=${issuer.scope}`);
    const settleOther = await issuer.settle(ulid(), { status: 'done' }, tenantId.parse(ulid()));
    expect([ungated.status, otherTenant.status, settleOther.status]).toEqual([403, 404, 404]);
    // The drain's refill and the connector re-drive are not an issuer's: the honest 501.
    const due = await platform('/internal/platform-requests/route-due', { method: 'POST', body: JSON.stringify({ tenantId: t, scopeId: issuer.scope }) });
    expect(due.status).toBe(501);
  });
});
