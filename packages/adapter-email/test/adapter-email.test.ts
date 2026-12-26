import { describe, expect, it } from 'vitest';
import {
  CloudflareEmailTransport,
  EmailError,
  MockEmailTransport,
  PlatformRelayEmailTransport,
  type EmailMessage,
  type PlatformRelayOptions,
  type SendEmailBinding,
} from '../src/index.js';

const invite = (over: Partial<EmailMessage> = {}): EmailMessage => ({
  to: 'invitee@example.com',
  from: { email: 'no-reply@substrat.run', name: 'Substrat' },
  subject: 'You have been invited to Acme',
  html: '<p>Join Acme: <a href="https://substrat.run/accept/abc">accept</a></p>',
  text: 'Join Acme: https://substrat.run/accept/abc',
  ...over,
});

describe('the transport port', () => {
  it('records a well-formed message and reports it delivered', async () => {
    const mail = new MockEmailTransport();
    const result = await mail.send(invite());

    expect(result).toEqual({ delivered: ['invitee@example.com'], queued: [], bounced: [] });
    expect(mail.sent).toHaveLength(1);
    expect(mail.last?.subject).toBe('You have been invited to Acme');
    expect(mail.last?.to).toEqual([{ email: 'invitee@example.com' }]);
    expect(mail.last?.from).toEqual({ email: 'no-reply@substrat.run', name: 'Substrat' });
  });

  it('enforces both an html and a text part (a deliverability invariant)', async () => {
    const mail = new MockEmailTransport();
    await expect(mail.send(invite({ text: '' }))).rejects.toThrow(EmailError);
    await expect(mail.send(invite({ html: '   ' }))).rejects.toThrow(/no html body/);
    expect(mail.sent).toHaveLength(0); // nothing recorded when it never validated
  });

  it('rejects an empty subject, no recipient, and a non-address', async () => {
    const mail = new MockEmailTransport();
    await expect(mail.send(invite({ subject: '  ' }))).rejects.toThrow(/no subject/);
    await expect(mail.send(invite({ to: [] }))).rejects.toThrow(/no recipient/);
    await expect(mail.send(invite({ to: 'not-an-email' }))).rejects.toThrow(/invalid email/);
  });

  it('coerces a bare string and an array of recipients', async () => {
    const mail = new MockEmailTransport();
    await mail.send(invite({ to: ['a@example.com', { email: 'b@example.com', name: 'B' }] }));
    expect(mail.last?.to).toEqual([{ email: 'a@example.com' }, { email: 'b@example.com', name: 'B' }]);
  });
});

describe('MockEmailTransport failure paths', () => {
  it('returns a suppressed address as bounced, never delivered', async () => {
    const mail = new MockEmailTransport({ suppress: ['Bounced@Example.com'] });
    const result = await mail.send(invite({ to: ['ok@example.com', 'bounced@example.com'] }));
    expect(result.delivered).toEqual(['ok@example.com']);
    expect(result.bounced).toEqual(['bounced@example.com']); // case-insensitive match
  });

  it('throws on a simulated transport outage', async () => {
    const mail = new MockEmailTransport({ failWith: 'upstream 503' });
    await expect(mail.send(invite())).rejects.toThrow(/upstream 503/);
  });
});

describe('CloudflareEmailTransport', () => {
  /** A fake `send_email` binding capturing the last call and returning a canned body. */
  function fakeBinding(response: unknown): SendEmailBinding & { calls: unknown[] } {
    const calls: unknown[] = [];
    return {
      calls,
      send(message) {
        calls.push(message);
        return Promise.resolve(response as never);
      },
    };
  }

  it('normalizes the message onto the binding and maps the response', async () => {
    const binding = fakeBinding({ delivered: ['invitee@example.com'], queued: [], permanent_bounces: [] });
    const mail = new CloudflareEmailTransport(binding);

    const result = await mail.send(invite({ replyTo: 'support@substrat.run' }));

    expect(result).toEqual({ delivered: ['invitee@example.com'], queued: [], bounced: [] });
    expect(binding.calls[0]).toMatchObject({
      // A nameless recipient is a bare STRING, not `{ email }` — the workerd
      // EmailAddress runtime rejects an object whose `name` is absent.
      to: ['invitee@example.com'],
      from: { email: 'no-reply@substrat.run', name: 'Substrat' },
      replyTo: 'support@substrat.run',
      subject: 'You have been invited to Acme',
    });
  });

  it('serializes nameless addresses as bare strings and named ones as objects', async () => {
    const binding = fakeBinding({ delivered: [], queued: [], permanent_bounces: [] });
    const mail = new CloudflareEmailTransport(binding);
    await mail.send(invite({ to: ['plain@example.com', { email: 'named@example.com', name: 'Named' }] }));
    expect(binding.calls[0]).toMatchObject({
      to: ['plain@example.com', { email: 'named@example.com', name: 'Named' }],
    });
  });

  it('accepts a REST-style response wrapped in `result` and maps permanent_bounces', async () => {
    const binding = fakeBinding({ result: { delivered: [], queued: ['slow@example.com'], permanent_bounces: ['bad@example.com'] } });
    const mail = new CloudflareEmailTransport(binding);

    const result = await mail.send(invite());
    expect(result).toEqual({ delivered: [], queued: ['slow@example.com'], bounced: ['bad@example.com'] });
  });

  it('sends file attachments as the binding expects them (#2098)', async () => {
    const binding = fakeBinding({ delivered: [], queued: [], permanent_bounces: [] });
    const content = new TextEncoder().encode('%PDF-1.4');
    await new CloudflareEmailTransport(binding).send(
      invite({ attachments: [{ filename: 'offer.pdf', contentType: 'application/pdf', content }] }),
    );
    expect((binding.calls[0] as { attachments: unknown }).attachments).toEqual([
      { content, filename: 'offer.pdf', type: 'application/pdf', disposition: 'attachment' },
    ]);
  });

  it('refuses an attachment named by id — only the relay can read the scope', async () => {
    const binding = fakeBinding({ delivered: [] });
    await expect(
      new CloudflareEmailTransport(binding).send(invite({ attachments: [{ attachmentId: '01ATT' }] })),
    ).rejects.toThrow(/only the platform relay can read/);
    expect(binding.calls).toHaveLength(0);
  });

  it('refuses a file attachment with no filename or type, before the binding', async () => {
    const binding = fakeBinding({ delivered: [] });
    await expect(
      new CloudflareEmailTransport(binding).send(
        invite({ attachments: [{ filename: '', contentType: 'text/plain', content: new Uint8Array() }] }),
      ),
    ).rejects.toThrow(EmailError);
    expect(binding.calls).toHaveLength(0);
  });

  it('validates before ever calling the binding', async () => {
    const binding = fakeBinding({ delivered: [] });
    const mail = new CloudflareEmailTransport(binding);
    await expect(mail.send(invite({ text: '' }))).rejects.toThrow(EmailError);
    expect(binding.calls).toHaveLength(0);
  });
});

describe('the platform email relay transport (#303)', () => {
  const relayInvite = (over: Partial<EmailMessage> = {}): EmailMessage => ({
    to: 'user@example.com',
    from: { email: 'no-reply@send.substrat.net', name: 'Substrat Auth' },
    subject: 'Reset your password',
    html: '<p>Reset: <a href="https://x/reset?token=abc">here</a></p>',
    text: 'Reset: https://x/reset?token=abc',
    ...over,
  });

  /** A `FetchLike` double that records the one call and returns a scripted response. */
  function fakeFetch(res: { ok: boolean; status: number; body: unknown }) {
    type Init = { method: string; headers: Record<string, string>; body: string; signal?: { aborted: boolean } };
    const calls: { url: string; init: Init }[] = [];
    const fetchImpl = async (url: string, init: Init) => {
      calls.push({ url, init });
      return { ok: res.ok, status: res.status, json: async () => res.body };
    };
    return { calls, fetchImpl };
  }

  const opts = (fetchImpl: PlatformRelayOptions['fetchImpl']): PlatformRelayOptions => ({
    controlPlaneUrl: 'https://console.substrat.net/',
    platformSecret: 'plat-secret',
    tenantId: '01TENANT',
    scopeId: '01SCOPE',
    fetchImpl,
  });

  /**
   * The relay POST is bounded, and the bound is not tuning.
   *
   * This fetch is made from inside whatever request asked for the mail, and the caller is often
   * not in a position to know that — Better Auth awaits a sign-up's verification email inline
   * unless a background-tasks handler is configured, so an unbounded send sat in the middle of a
   * browser's redirect chain and the person watching saw a page that never finished. Two more
   * services are behind this hop, which is two more things that can be slow.
   */
  it('a refusal the caller hands in stops the send before any call is made (#4648)', async () => {
    const { calls, fetchImpl } = fakeFetch({ ok: true, status: 200, body: { sent: true } });
    const refuse = () => {
      throw new Error('this region does not offer outgoing mail');
    };
    await expect(new PlatformRelayEmailTransport({ ...opts(fetchImpl), refuse }).send(relayInvite())).rejects.toThrow(/does not offer/);
    expect(calls).toHaveLength(0);
  });

  describe('who it sends as (#2098)', () => {
    const body = (calls: { init: { body: string } }[]) => JSON.parse(calls[0]!.init.body) as Record<string, unknown>;

    it("by default sends as the platform: the message's own address is never forwarded", async () => {
      const { calls, fetchImpl } = fakeFetch({ ok: true, status: 200, body: { sent: true } });
      await new PlatformRelayEmailTransport(opts(fetchImpl)).send(relayInvite());
      expect(body(calls)).not.toHaveProperty('from');
      expect(body(calls).fromName).toBe('Substrat Auth');
    });

    it("with sender: 'from', asks for the message's address and carries attachments by id", async () => {
      const { calls, fetchImpl } = fakeFetch({ ok: true, status: 200, body: { sent: true } });
      await new PlatformRelayEmailTransport({ ...opts(fetchImpl), sender: 'from' }).send(
        relayInvite({ from: { email: 'office@acme.example' }, attachments: [{ attachmentId: '01ATT' }] }),
      );
      expect(body(calls)).toMatchObject({ from: 'office@acme.example', attachments: [{ attachmentId: '01ATT' }] });
    });

    it('never puts file bytes in the relay request', async () => {
      const { calls, fetchImpl } = fakeFetch({ ok: true, status: 200, body: { sent: true } });
      await expect(
        new PlatformRelayEmailTransport({ ...opts(fetchImpl), sender: 'from' }).send(
          relayInvite({ attachments: [{ filename: 'a.txt', contentType: 'text/plain', content: new Uint8Array([1]) }] }),
        ),
      ).rejects.toThrow(/by id/);
      expect(calls).toHaveLength(0);
    });

    it("refuses attachments on the platform's own sender, before any request", async () => {
      const { calls, fetchImpl } = fakeFetch({ ok: true, status: 200, body: { sent: true } });
      await expect(
        new PlatformRelayEmailTransport(opts(fetchImpl)).send(relayInvite({ attachments: [{ attachmentId: '01ATT' }] })),
      ).rejects.toThrow(/carries no attachments/);
      expect(calls).toHaveLength(0);
    });
  });

  it('passes an abort signal, so a slow relay cannot hang whoever is waiting on it', async () => {
    const { calls, fetchImpl } = fakeFetch({ ok: true, status: 200, body: { sent: true } });

    await new PlatformRelayEmailTransport(opts(fetchImpl)).send(relayInvite());

    const signal = calls[0]?.init.signal;
    expect(signal).toBeDefined();
    // Not yet aborted — the bound is a deadline handed to `fetch`, not a pre-cancelled call.
    expect(signal?.aborted).toBe(false);
  });

  it('sends anyway in a runtime with no AbortSignal.timeout — the bound is lost, never the mail', async () => {
    const { calls, fetchImpl } = fakeFetch({ ok: true, status: 200, body: { sent: true } });
    const real = (globalThis as { AbortSignal?: unknown }).AbortSignal;
    // An old runtime, or one where the static is absent: the send must still happen.
    (globalThis as { AbortSignal?: unknown }).AbortSignal = {};
    try {
      await new PlatformRelayEmailTransport(opts(fetchImpl)).send(relayInvite());
    } finally {
      (globalThis as { AbortSignal?: unknown }).AbortSignal = real;
    }

    expect(calls).toHaveLength(1);
    expect(calls[0]?.init.signal).toBeUndefined();
  });

  it('POSTs {tenant, scope, message} to the relay with the platform-secret header', async () => {
    const { calls, fetchImpl } = fakeFetch({ ok: true, status: 200, body: { sent: true, delivered: ['user@example.com'], queued: [], bounced: [] } });
    const mail = new PlatformRelayEmailTransport(opts(fetchImpl));

    const result = await mail.send(relayInvite());

    expect(result).toEqual({ delivered: ['user@example.com'], queued: [], bounced: [] });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    if (!call) throw new Error('expected exactly one relay call');
    // Trailing slash on controlPlaneUrl is normalized, endpoint is /internal/email/send.
    expect(call.url).toBe('https://console.substrat.net/internal/email/send');
    expect(call.init.headers['x-substrat-platform']).toBe('plat-secret');
    expect(JSON.parse(call.init.body)).toEqual({
      tenantId: '01TENANT',
      scopeId: '01SCOPE',
      to: 'user@example.com',
      subject: 'Reset your password',
      html: '<p>Reset: <a href="https://x/reset?token=abc">here</a></p>',
      text: 'Reset: https://x/reset?token=abc',
      fromName: 'Substrat Auth',
    });
  });

  it('surfaces the relay refusal (e.g. an ungranted vertical) as an EmailError', async () => {
    const { fetchImpl } = fakeFetch({ ok: false, status: 403, body: { detail: "vertical 'auth-server' does not hold the email-sender capability" } });
    const mail = new PlatformRelayEmailTransport(opts(fetchImpl));
    await expect(mail.send(relayInvite())).rejects.toThrow(/relay refused \(403\).*email-sender capability/);
    const bare = new PlatformRelayEmailTransport(opts(fakeFetch({ ok: false, status: 500, body: { code: 'internal', error: 'internal error' } }).fetchImpl));
    await expect(bare.send(relayInvite())).rejects.toThrow('platform email relay refused (500): internal error');
    const older = new PlatformRelayEmailTransport(opts(fakeFetch({ ok: false, status: 502, body: { error: 'only the twin' } }).fetchImpl));
    await expect(older.send(relayInvite())).rejects.toThrow('platform email relay refused (502): only the twin');
    const empty = new PlatformRelayEmailTransport(opts(fakeFetch({ ok: false, status: 502, body: {} }).fetchImpl));
    await expect(empty.send(relayInvite())).rejects.toThrow('platform email relay refused (502): unknown error');
  });

  it("exposes a problem refusal's code as problemCode, and its detail as the sentence, with no error duplicate (#113)", async () => {
    const said = "vertical 'auth-server' does not hold the email-sender capability";
    const coded = await new PlatformRelayEmailTransport(
      opts(fakeFetch({ ok: false, status: 403, body: { type: 'https://substrat.net/errors/forbidden', status: 403, detail: said, code: 'forbidden' } }).fetchImpl),
    )
      .send(relayInvite())
      .catch((e: unknown) => e);
    expect(coded).toBeInstanceOf(EmailError);
    expect(coded).toMatchObject({ problemCode: 'forbidden', message: expect.stringContaining(said) });
    const old = await new PlatformRelayEmailTransport(opts(fakeFetch({ ok: false, status: 403, body: { error: said } }).fetchImpl))
      .send(relayInvite())
      .catch((e: unknown) => e as EmailError);
    expect((old as EmailError).problemCode).toBeUndefined();
  });

  it('validates the message before calling the relay, and refuses multi-recipient sends', async () => {
    const { calls, fetchImpl } = fakeFetch({ ok: true, status: 200, body: { sent: true } });
    const mail = new PlatformRelayEmailTransport(opts(fetchImpl));
    await expect(mail.send(relayInvite({ text: '' }))).rejects.toThrow(EmailError);
    await expect(mail.send(relayInvite({ to: ['a@example.com', 'b@example.com'] }))).rejects.toThrow(/one recipient at a time/);
    expect(calls).toHaveLength(0);
  });
});
