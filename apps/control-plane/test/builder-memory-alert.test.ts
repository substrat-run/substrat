/**
 * `src/builder-memory-alert.ts` (#2931, step 3): the builder's Durable Objects stopped for memory, read once a day from
 * Cloudflare's own invocation statuses and filed for staff, so the resets the issue found by hand are seen the day after.
 */
import { describe, expect, it } from 'vitest';
import { platformActorId } from '@substrat-run/contracts';
import {
  BUILDER_MEMORY_OPERATION,
  BUILDER_MEMORY_READ_OPERATION,
  builderMemoryMessageOf,
  fileBuilderMemoryAlert,
  readBuilderStatuses,
} from '../src/builder-memory-alert.js';

const ACTOR = platformActorId.parse('01JZ00000000000000000000SV');

function admin() {
  const rows: { operation: string; message: string }[] = [];
  return {
    rows,
    admin: {
      // A row's text starts with the day it is about, which stands in for the time it was filed.
      listOpsFailures: async (_: unknown, q: { operation: string; since: string }) =>
        rows.filter((r) => r.operation === q.operation && r.message.slice(0, 10) >= q.since.slice(0, 10)).map((r) => ({ ...r })) as never,
      recordOpsFailure: async (e: { operation: string; message: string }) => void rows.push({ operation: e.operation, message: e.message }),
    },
  };
}

describe('the daily read of the builder\'s invocation statuses', () => {
  it('asks Cloudflare once, for the closed day and the builder\'s script, and sums each status', async () => {
    const asked: Array<{ url: string; body: { query: string; variables: Record<string, string> } }> = [];
    const statuses = await readBuilderStatuses({
      accountId: 'acct',
      apiToken: 'token',
      script: 'builder-script',
      day: '2026-12-23',
      fetch: async (url, init) => {
        asked.push({ url, body: JSON.parse(init.body) });
        const rows = [
          { sum: { requests: 900 }, dimensions: { status: 'success' } },
          { sum: { requests: 4 }, dimensions: { status: 'exceededMemory' } },
          { sum: { requests: 1 }, dimensions: { status: 'exceededMemory' } },
          { sum: { requests: 2 }, dimensions: { status: 'scriptThrewException' } },
        ];
        return { ok: true, status: 200, text: async () => JSON.stringify({ data: { viewer: { accounts: [{ rows }] } } }) };
      },
    });
    expect(statuses).toEqual({ success: 900, exceededMemory: 5, scriptThrewException: 2 });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.body.variables).toEqual({ account: 'acct', day: '2026-12-23', script: 'builder-script' });
    expect(asked[0]!.body.query).toContain('durableObjectsInvocationsAdaptiveGroups');
  });

  it('refuses an answer that is an error, rather than reading it as a quiet day', async () => {
    const read = readBuilderStatuses({
      accountId: 'a', apiToken: 't', script: 's', day: '2026-12-23',
      fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ errors: [{ message: 'unknown field status' }] }) }),
    });
    await expect(read).rejects.toThrow(/unknown field status/);
  });
});

describe('the daily alert', () => {
  const read = (s: Record<string, number>) => async () => s;
  const DAY = '2026-12-23';

  it('files one row, in counts only, when the builder was stopped for memory, and not again that day', async () => {
    const { rows, admin: a } = admin();
    const opts = { admin: a, actor: ACTOR, day: DAY, read: read({ success: 900, exceededMemory: 5, scriptThrewException: 2 }) };
    const first = await fileBuilderMemoryAlert(opts);
    expect(first).toMatchObject({ status: 'filed' });
    expect(rows).toEqual([{ operation: BUILDER_MEMORY_OPERATION, message: builderMemoryMessageOf({ success: 900, exceededMemory: 5, scriptThrewException: 2 }, DAY) }]);
    expect(rows[0]!.message).toBe(
      '2026-12-23: the builder\'s Durable Objects were stopped for memory 5 times of 907 invocations; 2 more threw before answering. A build that held one was interrupted. See Operations → Failures for the builds that stopped.',
    );
    expect(await fileBuilderMemoryAlert(opts)).toEqual({ status: 'skipped', reason: 'steady' });
    expect(rows).toHaveLength(1);
  });

  it('does not file again for a run of resets until a week has passed since the last row, so the digest is not mailed daily', async () => {
    const { rows, admin: a } = admin();
    const resets = read({ success: 900, exceededMemory: 5 });
    await fileBuilderMemoryAlert({ admin: a, actor: ACTOR, day: '2026-12-16', read: resets });
    for (const day of ['2026-12-17', '2026-12-18', '2026-12-22']) {
      expect(await fileBuilderMemoryAlert({ admin: a, actor: ACTOR, day, read: resets })).toEqual({ status: 'skipped', reason: 'steady' });
    }
    expect(rows).toHaveLength(1);
    expect(await fileBuilderMemoryAlert({ admin: a, actor: ACTOR, day: '2026-12-23', read: resets })).toMatchObject({ status: 'filed' });
    expect(rows).toHaveLength(2);
  });

  it('files nothing on a day with no memory reset, and asks Cloudflare nothing when no script is named', async () => {
    const { rows, admin: a } = admin();
    expect(await fileBuilderMemoryAlert({ admin: a, actor: ACTOR, day: DAY, read: read({ success: 900, scriptThrewException: 9 }) })).toEqual({ status: 'skipped', reason: 'none' });
    expect(await fileBuilderMemoryAlert({ admin: a, actor: ACTOR, day: DAY, read: null })).toEqual({ status: 'skipped', reason: 'not-configured' });
    expect(rows).toHaveLength(0);
  });

  it('names an answer with no invocations at all, which a wrong script name gives, instead of reading it as no resets', async () => {
    const { rows, admin: a } = admin();
    expect(await fileBuilderMemoryAlert({ admin: a, actor: ACTOR, day: DAY, read: read({}) })).toEqual({ status: 'skipped', reason: 'no-invocations' });
    expect(rows).toHaveLength(0);
  });

  it('files a failed read where staff see it, rather than leaving it in a log line', async () => {
    const { rows, admin: a } = admin();
    const outcome = await fileBuilderMemoryAlert({ admin: a, actor: ACTOR, day: DAY, read: async () => { throw new Error('Cloudflare GraphQL Analytics refused the read: unknown field status'); } });
    expect(outcome).toMatchObject({ status: 'unread' });
    expect(rows).toEqual([{ operation: BUILDER_MEMORY_READ_OPERATION, message: `${DAY}: the builder's memory resets could not be read: Cloudflare GraphQL Analytics refused the read: unknown field status` }]);
  });
});
