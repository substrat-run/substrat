/**
 * The issuer's mail journal beside the delivery broker, in shadow (#3695), on the worker as the
 * platform uploads it: the real `AuthServerDO`, and the broker the uploader supplies, forwarding to
 * the shadow-only broker `worker.ts` registers. This suite plays the control plane's drain over the
 * wire, sending to one controlled recipient through a counting sender, and reads the comparison.
 *
 * The round: the drain's read tells the issuer `shadow`; a password reset writes one intent; the
 * issuer hands it to the broker with ids and times alone; the drain's first send fails and its retry
 * sends; a handoff repeated after a lost acknowledgement stores nothing twice. The comparison then
 * has the one intent, delivered on both paths, and the recipient got exactly one mail.
 */
import { SELF, env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { platformRequestEntry, scopeId, sendEmailRequest, tenantId, DELIVERY_COMPARISON_PATH, type PlatformRequest } from '@substrat-run/contracts';
import { ulid, type DeliveryComparison, type HandoffMarks } from '@substrat-run/kernel';

const t = tenantId.parse(ulid());
const RECIPIENT = 'controlled-recipient@acme.test';
const PASSWORD = 'correct-horse-battery';

interface BrokerStub {
  marks(tenantId: string, scopeId: string): Promise<HandoffMarks>;
  deliveryComparison(o: { scopeId?: string; graceMs?: number }): Promise<DeliveryComparison | null>;
}

const platform = (path: string, init: RequestInit = {}) =>
  SELF.fetch(`https://auth-server.test${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', 'x-substrat-platform': env.PLATFORM_SECRET },
  });

const brokerNs = () => env.SUBSTRAT_DELIVERY_BROKER;
const brokerFor = (tenant: string) => brokerNs().get(brokerNs().idFromName(`${tenant}/vertical`));

/** Until `read` answers what `done` accepts: the issuer's handoff runs after its response. */
async function until<T>(read: () => Promise<T>, done: (v: T) => boolean): Promise<T> {
  for (let i = 0; i < 50; i++) {
    const v = await read();
    if (done(v)) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('timed out waiting for the handoff');
}

describe("the issuer's mail journal beside the broker, in shadow (#3695)", () => {
  it('one intent on both paths, one comparison row, and exactly one mail through a retry on each path', async () => {
    const scope = scopeId.parse(ulid());
    const provisioned = await platform('/internal/provision', {
      method: 'POST',
      body: JSON.stringify({ tenantId: t, scopeId: scope, owner: ulid(), slug: 'acme-auth', name: 'Acme Auth', config: { ADMIN_EMAIL: RECIPIENT, ADMIN_PASSWORD: PASSWORD } }),
    });
    expect(provisioned.status).toBe(201);
    const issuer = env.AUTH.get(env.AUTH.idFromName(scope));
    const broker = brokerFor(t) as unknown as BrokerStub;

    // The control plane's drain: its read tells the mode, and each send to the controlled recipient
    // goes through this sender, whose first attempt fails as a provider's transient refusal would.
    const sent: string[] = [];
    let refuseNext = true;
    const drain = async () => {
      const res = await platform(`/internal/platform-requests?tenantId=${t}&scopeId=${scope}&broker=shadow`);
      expect(res.status).toBe(200);
      for (const row of ((await res.json()) as unknown[]).map((r) => platformRequestEntry.parse(r) as PlatformRequest)) {
        const mail = sendEmailRequest.parse(row.payload);
        if (mail.to !== RECIPIENT || !mail.text?.includes('reset-password')) continue;
        const outcome = refuseNext ? { status: 'pending', lastError: 'provider answered 503' } : { status: 'done', result: { messageId: 'm-1' } };
        if (refuseNext) refuseNext = false;
        else sent.push(mail.to);
        const settled = await platform('/internal/platform-requests/settle', { method: 'POST', body: JSON.stringify({ tenantId: t, scopeId: scope, id: row.id, ...outcome }) });
        expect(settled.status).toBe(200);
      }
    };

    // Shadow goes on at the drain's read: the window starts after the bootstrap verification mail.
    await drain();
    const reset = await SELF.fetch('https://auth.acme.test/api/auth/request-password-reset', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-substrat-tenant': t, 'x-substrat-scope': scope, 'x-substrat-router': env.ROUTER_SECRET },
      body: JSON.stringify({ email: RECIPIENT, redirectTo: '/reset-password' }),
    });
    expect(reset.status).toBe(200);
    const history = await platform(`/internal/platform-requests/history?tenantId=${t}&scopeId=${scope}`);
    const intent = ((await history.json()) as unknown[]).map((r) => platformRequestEntry.parse(r) as PlatformRequest)[0]!;

    // The broker acknowledged the intent, and what it holds is ids and times: no address, no link.
    await until(() => broker.marks(t, scope), (m) => m.intent === intent.id);
    const bodies = await runInDurableObject(brokerFor(t), async (_instance, state) =>
      state.storage.sql.exec('SELECT id, body FROM broker_messages').toArray(),
    );
    expect(bodies.map((b) => b.id)).toEqual([intent.id]);
    expect(String(bodies[0]!.body)).not.toMatch(/controlled-recipient|reset-password|token/);

    // The drain's retry: a refused send, then the one that sends.
    await drain();
    await drain();
    expect(sent).toEqual([RECIPIENT]);

    // A lost acknowledgement: the issuer forgets its marks and hands the intent off again.
    await runInDurableObject(issuer, async (_instance, state) => state.storage.put('delivery-handoff', { marks: {} }));
    await drain();
    await until(
      () => runInDurableObject(brokerFor(t), async (_i, state) => state.storage.sql.exec('SELECT count(*) AS n FROM broker_messages').toArray()[0]!.n),
      (n) => n === 1,
    );
    // The broker's pass, if its own alarm has not run it already: the recorder takes the intent.
    await runDurableObjectAlarm(brokerFor(t));

    // The comparison: one intent, delivered by the drain and recorded by the broker.
    const compared = (await broker.deliveryComparison({ scopeId: scope, graceMs: 0 }))!;
    expect(compared.unread).toEqual([]);
    expect(compared.intent).toMatchObject({ compared: 1, both: 1, drainOnly: 0, brokerOnly: 0, neither: 0 });
    expect(compared.event.compared).toBe(0);
    // Exactly one mail: the recorder sends nothing, and the drain sent once.
    expect(sent).toEqual([RECIPIENT]);

    // The staff door answers for this tenant, narrowed to the scope; inside the grace, nothing is due yet.
    const door = await platform(`${DELIVERY_COMPARISON_PATH}?tenantId=${t}&scopeId=${scope}`);
    expect(door.status).toBe(200);
    expect(await door.json()).toMatchObject({ tenantId: t, filter: { scopeId: scope }, scopes: 1, unread: [] });
  });
});
