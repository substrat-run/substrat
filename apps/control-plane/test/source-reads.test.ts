/** #4315 §4.14: the hourly caps on reads at a customer's own storage, per install (tenant, app) and per path. */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  SOURCE_PROCESS_CALLS_PER_INSTALL_PER_HOUR,
  SOURCE_PROCESS_CALLS_PER_INSTALL_PERSON_PER_HOUR,
  SOURCE_READ_LINKS_PER_INSTALL_PER_HOUR,
  SOURCE_READ_LINKS_PER_INSTALL_PERSON_PER_HOUR,
  tenantId,
} from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import type { MailQuotaDO } from '../src/mail-quota.js';
import { sourceReadInstallCap, sourceReadPersonCap } from '../src/source-reads.js';

const MAIL_QUOTA = Reflect.get(env, 'MAIL_QUOTA') as DurableObjectNamespace<MailQuotaDO>;

describe('the caps on reads at the storage', () => {
  it('counts a fixed window, so a refused call takes no place and the next window starts again', async () => {
    const count = MAIL_QUOTA.get(MAIL_QUOTA.idFromName(ulid()));
    const hour = 60 * 60_000;
    const at = Date.parse('2026-12-24T08:00:00.000Z');
    expect(await count.countInWindow(2, hour, at)).toBe(true);
    expect(await count.countInWindow(2, hour, at + 1)).toBe(true);
    expect(await count.countInWindow(2, hour, at + hour - 1)).toBe(false);
    expect(await count.countInWindow(2, hour, at + hour)).toBe(true);
  });

  it('keeps one count per install and per path, with the numbers of §4.14', async () => {
    expect([SOURCE_READ_LINKS_PER_INSTALL_PER_HOUR, SOURCE_PROCESS_CALLS_PER_INSTALL_PER_HOUR]).toEqual([6000, 3000]);
    const names: string[] = [];
    const ns = {
      idFromName: (name: string) => (names.push(name), name),
      get: () => ({ countInWindow: async (line: number) => line > 0 }),
    } as unknown as typeof MAIL_QUOTA;
    const team = tenantId.parse(ulid());
    await sourceReadInstallCap({ MAIL_QUOTA: ns }, 'link')({ tenantId: team, vertical: 'files' });
    await sourceReadInstallCap({ MAIL_QUOTA: ns }, 'process')({ tenantId: team, vertical: 'files' });
    await sourceReadInstallCap({ MAIL_QUOTA: ns }, 'link')({ tenantId: team, vertical: 'notes' });
    expect(new Set(names).size).toBe(3);
  });

  it("keeps each person's share of an install apart from the install's count and from another person's, at a tenth of its line", async () => {
    expect([SOURCE_READ_LINKS_PER_INSTALL_PERSON_PER_HOUR * 10, SOURCE_PROCESS_CALLS_PER_INSTALL_PERSON_PER_HOUR * 10]).toEqual([
      SOURCE_READ_LINKS_PER_INSTALL_PER_HOUR,
      SOURCE_PROCESS_CALLS_PER_INSTALL_PER_HOUR,
    ]);
    const counts = new Map<string, { line: number; n: number }>();
    const ns = {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        countInWindow: async (line: number) => {
          const c = counts.get(name) ?? { line, n: 0 };
          counts.set(name, c);
          return c.n < line ? (c.n++, true) : false;
        },
      }),
    } as unknown as typeof MAIL_QUOTA;
    const team = tenantId.parse(ulid());
    const share = sourceReadPersonCap({ MAIL_QUOTA: ns }, 'link');
    // One person reads their whole share, whichever scopes they read in: the platform counts the install.
    for (let i = 0; i < SOURCE_READ_LINKS_PER_INSTALL_PERSON_PER_HOUR; i++) {
      expect(await share({ tenantId: team, vertical: 'files', person: 'heavy' })).toBe(true);
    }
    expect(await share({ tenantId: team, vertical: 'files', person: 'heavy' })).toBe(false);
    expect(await share({ tenantId: team, vertical: 'files', person: 'other' })).toBe(true);
    expect(await sourceReadInstallCap({ MAIL_QUOTA: ns }, 'link')({ tenantId: team, vertical: 'files' })).toBe(true);
    expect([...counts.values()].map((c) => c.line).sort()).toEqual([600, 600, 6000]);
  });

  it('refuses where the count cannot be read', async () => {
    const down = { idFromName: () => 'x', get: () => ({ countInWindow: async () => Promise.reject(new Error('reset')) }) } as unknown as typeof MAIL_QUOTA;
    for (const broken of [undefined, down]) {
      await expect(sourceReadInstallCap({ MAIL_QUOTA: broken }, 'link')({ tenantId: tenantId.parse(ulid()), vertical: 'files' })).rejects.toMatchObject({ status: 503 });
    }
  });
});
