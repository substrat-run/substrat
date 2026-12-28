/** D-98 (#4846), the control plane's settings: the hour's count of new addresses, and the switch a call's typed host waits for. */
import { env } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import type { MailQuotaDO } from '../src/mail-quota.js';
import { NEW_ADDRESSES_PER_HOUR, typedHostDoorFor, typedHostsSentBy } from '../src/typed-hosts.js';

const MAIL_QUOTA = Reflect.get(env, 'MAIL_QUOTA') as DurableObjectNamespace<MailQuotaDO>;

describe('the address a connection\'s customer types in', () => {
  it('may be a new one twenty times an hour for a team, in parallel too, and another team has its own', async () => {
    const { attempt } = typedHostDoorFor({ MAIL_QUOTA });
    const team = tenantId.parse(ulid());
    const answers = await Promise.all(Array.from({ length: 23 }, () => attempt(team)));
    expect(NEW_ADDRESSES_PER_HOUR).toBe(20);
    expect(answers.filter(Boolean)).toHaveLength(20);
    expect(await attempt(tenantId.parse(ulid()))).toBe(true);
  });

  it('is counted over the last hour, and a refused try takes no place', async () => {
    const count = MAIL_QUOTA.get(MAIL_QUOTA.idFromName(ulid()));
    const hour = 60 * 60_000;
    const at = Date.parse('2026-12-19T08:30:00.000Z');
    expect(await count.attempt(2, hour, at)).toBe(true);
    expect(await count.attempt(2, hour, at + hour / 2)).toBe(true);
    expect(await count.attempt(2, hour, at + hour - 1)).toBe(false);
    expect(await count.attempt(2, hour, at + hour)).toBe(true);
    expect(await count.attempt(2, hour, at + hour + 1)).toBe(false);
  });

  it('is not tried where the count cannot be read', async () => {
    const down = { idFromName: () => 'x', get: () => ({ attempt: async () => Promise.reject(new Error('reset')) }) } as unknown as typeof MAIL_QUOTA;
    for (const broken of [undefined, down]) await expect(typedHostDoorFor({ MAIL_QUOTA: broken }).attempt(tenantId.parse(ulid()))).rejects.toMatchObject({ status: 503 });
  });

  it('is sent unless the stop is set, held to the domains the deployment names', () => {
    const SUBSTRAT_PLATFORM_DOMAINS = 'substrat.run,substrat.net';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Unset is on; `on` and `off` are read without regard to case and spaces; a value nobody meant stops, and says so.
    for (const CONNECTION_TYPED_HOSTS of ['', 'off', ' OFF ', 'Off', '1', 'true', 'yes']) expect(typedHostsSentBy({ CONNECTION_TYPED_HOSTS, SUBSTRAT_PLATFORM_DOMAINS })).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).not.toContain('yes');
    warn.mockRestore();
    for (const CONNECTION_TYPED_HOSTS of [undefined, 'on', ' ON ', 'On']) expect(typedHostsSentBy({ CONNECTION_TYPED_HOSTS, SUBSTRAT_PLATFORM_DOMAINS })).toEqual(['substrat.run', 'substrat.net']);
    // No domains named: an empty list, which the rule refuses every address by.
    expect(typedHostsSentBy({})).toEqual([]);
  });
});
