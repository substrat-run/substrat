/**
 * #4374, step B (`src/mail-quota.ts`): the platform's mail is counted over the last 24 hours, and an
 * app's mail stops at its share of the quota so that sign-in mail still goes. Step C: each tenant's app
 * has a share below that. Step D: staff read that count, and are told once a day when it reaches 80%.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { MockEmailTransport, type EmailMessage } from '@substrat-run/adapter-email';
import {
  MailQuotaHeld,
  appMailSharesOf,
  countedTransport,
  mailClassOf,
  mailQuotaAlertOf,
  readMailQuota,
  type MailClass,
  type MailQuotaDO,
} from '../src/mail-quota.js';

const objects = Reflect.get(env, 'MAIL_QUOTA') as DurableObjectNamespace<MailQuotaDO>;
/** The namespace with its one name kept apart per test. */
const fresh = () => {
  const tag = ulid();
  return { idFromName: (name: string) => objects.idFromName(`${tag}:${name}`), get: (id: DurableObjectId) => objects.get(id) } as typeof objects;
};
const mail: EmailMessage = { to: 'someone@example.com', from: { email: 'no-reply@example.com' }, subject: 'Hi', html: '<p>hi</p>', text: 'hi' };

describe('the part of the daily mail quota kept for sign-in mail (#4374)', () => {
  it('counts the last 24 hours: full at the line, open again a day after the first of them', async () => {
    const quota = objects.get(objects.idFromName(ulid()));
    const at = Date.parse('2026-12-11T08:30:00.000Z');
    const hour = 60 * 60_000;
    expect(await quota.take(2, at)).toBe(at / hour - 0.5);
    expect(await quota.take(2, at + 5 * hour)).not.toBeNull();
    expect(await quota.take(2, at + 24 * hour)).toBeNull();
    expect(await quota.take(2, at + 25 * hour)).not.toBeNull();
  });

  it('stops an app at 80% and lets sign-in mail go on, and a mail that was not sent takes no place', async () => {
    const MAIL_QUOTA = fresh();
    const service = new MockEmailTransport();
    const send = (who: MailClass, transport = service) =>
      countedTransport({ MAIL_QUOTA, PLATFORM_MAIL_DAILY_QUOTA: '5' }, transport, async () => who).send(mail);
    const down = { send: async () => Promise.reject(new Error('connection lost')) } as unknown as MockEmailTransport;
    for (let i = 0; i < 4; i++) await expect(send('app', down)).rejects.toThrow('connection lost');
    for (let i = 0; i < 4; i++) await send('app');
    const held = await send('app').catch((e: unknown) => e);
    expect(held).toBeInstanceOf(MailQuotaHeld);
    // The service's own code for a spent quota, which is what makes the drain's handler wait for it.
    expect(held).toMatchObject({ code: 'E_DAILY_LIMIT_EXCEEDED' });
    for (let i = 0; i < 3; i++) await send('kept');
    expect(service.sent).toHaveLength(7);
  });

  it('counts nothing while it is off, and sends when the count cannot be reached', async () => {
    const service = new MockEmailTransport();
    const app = async (): Promise<MailClass> => 'app';
    for (const PLATFORM_MAIL_DAILY_QUOTA of [undefined, '', '0', '-1', '1e3', 'many']) {
      expect(countedTransport({ MAIL_QUOTA: objects, PLATFORM_MAIL_DAILY_QUOTA }, service, app)).toBe(service);
    }
    expect(countedTransport({ PLATFORM_MAIL_DAILY_QUOTA: '5' }, service, app)).toBe(service);
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const lost = { idFromName: () => 'x', get: () => ({ take: async () => Promise.reject(new Error('unreachable')) }) } as unknown as typeof objects;
    await countedTransport({ MAIL_QUOTA: lost, PLATFORM_MAIL_DAILY_QUOTA: '1' }, service, app).send(mail);
    expect(service.sent).toHaveLength(1);
    expect(said).toHaveBeenCalledOnce();
    said.mockRestore();
  });

  it("step D: reads the day's use against the quota, and says the alert once in 24 hours", async () => {
    const MAIL_QUOTA = fresh();
    const quotaEnv = { MAIL_QUOTA, PLATFORM_MAIL_DAILY_QUOTA: '5' };
    expect(await readMailQuota({ MAIL_QUOTA, PLATFORM_MAIL_DAILY_QUOTA: '' }, true)).toBeNull();
    const send = () => countedTransport(quotaEnv, new MockEmailTransport(), async () => 'kept').send(mail);
    for (let i = 0; i < 3; i++) await send();
    expect(await readMailQuota(quotaEnv, true)).toEqual({ quota: 5, used: 3, appLine: 4, alertAt: 4, alert: false });
    await send();
    const crossed = await readMailQuota(quotaEnv, true);
    expect(crossed).toMatchObject({ used: 4, alert: true });
    expect(mailQuotaAlertOf(crossed!)).toContain('4 mails over the last 24 hours, 80% of its daily quota of 5');
    // Said once: the next pass, and staff's read, see the count and no alert.
    expect(await readMailQuota(quotaEnv, true)).toMatchObject({ used: 4, alert: false });
    expect(await readMailQuota(quotaEnv)).toMatchObject({ used: 4, alert: false });

    // And again a day later, while the line is still crossed.
    const quota = objects.get(objects.idFromName(ulid()));
    const at = Date.parse('2026-12-11T08:30:00.000Z');
    const hour = 60 * 60_000;
    await quota.take(null, at);
    expect(await quota.seen(1, at)).toEqual({ used: 1, alert: true });
    await quota.take(null, at + 23 * hour);
    expect(await quota.seen(1, at + 23 * hour)).toEqual({ used: 2, alert: false });
    expect(await quota.seen(1, at + 25 * hour)).toEqual({ used: 1, alert: true });
  });

  it('step C: reads the shares the setting names, and refuses a value that does not parse', () => {
    for (const off of [undefined, '', ' off ']) expect(appMailSharesOf(off)).toBeNull();
    expect(appMailSharesOf('0.25, acme/todo=0.5,acme/notes=1')).toEqual({
      fallback: 0.25,
      apps: new Map([['acme/todo', 0.5], ['acme/notes', 1]]),
    });
    expect(appMailSharesOf('acme/todo=.1')).toEqual({ fallback: null, apps: new Map([['acme/todo', 0.1]]) });
    for (const bad of ['0', '0.0', '1.5', 'half', '0.2,0.3', 'acme/todo=0.5,acme/todo=0.4', 'Acme/Todo=0.5', 'acme/todo=']) {
      expect(appMailSharesOf(bad)).toHaveProperty('refused');
    }
  });

  it("step C: a tenant's app waits at its share; other tenants, other apps and sign-in mail go on", async () => {
    const MAIL_QUOTA = fresh();
    const service = new MockEmailTransport();
    const quotaEnv = { MAIL_QUOTA, PLATFORM_MAIL_DAILY_QUOTA: '10', PLATFORM_MAIL_APP_SHARE: '0.2' };
    const send = (tenantId: string | null, app = 'acme/todo', who: MailClass = 'app', transport = service) =>
      countedTransport(quotaEnv, transport, async () => who, tenantId ? { tenantId, app } : undefined).send(mail);
    const down = { send: async () => Promise.reject(new Error('connection lost')) } as unknown as MockEmailTransport;

    // A send that fails takes no place in the share either.
    await expect(send('t-a', 'acme/todo', 'app', down)).rejects.toThrow('connection lost');
    await send('t-a');
    await send('t-a');
    const held = await send('t-a').catch((e: unknown) => e);
    expect(held).toBeInstanceOf(MailQuotaHeld);
    expect(held).toMatchObject({ code: 'E_DAILY_LIMIT_EXCEEDED', message: expect.stringContaining("app 'acme/todo' has sent its share") });
    await send('t-b');
    await send('t-a', 'acme/notes');
    await send('t-a', 'acme/login', 'kept');
    await send('t-a', 'acme/login', 'kept');
    await send(null);
    expect(service.sent).toHaveLength(7);
    // The platform's own line is still the one over all of them.
    expect(await readMailQuota(quotaEnv)).toMatchObject({ used: 7 });
  });

  it('knows sign-in mail by the app that sends it', () => {
    expect(mailClassOf({ slug: 'acme/login', provides: ['oidc-issuer'] })).toBe('kept');
    expect(mailClassOf({ slug: 'acme/auth-server' })).toBe('kept');
    expect([mailClassOf({ slug: 'acme/todo', provides: [] }), mailClassOf(undefined)]).toEqual(['app', 'app']);
  });
});
