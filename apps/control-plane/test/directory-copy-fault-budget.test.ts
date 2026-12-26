/**
 * BUDGET: the rows a pass writes for a by-reference copy's fault, per table, counted with the SQL cursor's
 * `rowsWritten` (index entries included) in workerd. The first pass that meets a fault files one row; every
 * later pass over the same copy and cause, the idle ones, writes none in any table.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { platformActorId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { fileDirectoryCopyFault } from '../src/directory-copy-fault.js';
import { warmControlPlane } from './do-warmup.js';

const table = (query: string): string => /\b(?:INTO|UPDATE|FROM)\s+"?([A-Za-z_][A-Za-z0-9_]*)/i.exec(query)?.[1] ?? query.slice(0, 40);

describe('the by-reference fault ledger budget', () => {
  it('a retry of a faulted copy writes no failure row, no issue, and one access-log entry', async () => {
    await warmControlPlane(env.CONTROL_PLANE);
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const actor = platformActorId.parse(ulid());
    const day = new Date().toISOString().slice(0, 10);
    const cp = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    // The cursors the directory opens are collected while `run` goes through the host from outside it.
    const measure = async (run: () => Promise<unknown>): Promise<Record<string, number>> => {
      await runInDurableObject(cp, async (_i, state) => {
        const sql = state.storage.sql;
        const exec = sql.exec.bind(sql);
        const open: { q: string; c: { rowsWritten: number } }[] = [];
        (globalThis as { __open?: typeof open; __exec?: typeof exec }).__open = open;
        (globalThis as { __exec?: typeof exec }).__exec = exec;
        sql.exec = ((q: string, ...b: unknown[]) => {
          const c = exec(q, ...b);
          open.push({ q, c });
          return c;
        }) as typeof sql.exec;
      });
      try {
        await run();
      } finally {
        return runInDurableObject(cp, async (_i, state) => {
          const g = globalThis as unknown as { __open: { q: string; c: { rowsWritten: number } }[]; __exec: typeof state.storage.sql.exec };
          state.storage.sql.exec = g.__exec;
          const per: Record<string, number> = {};
          for (const { q, c } of g.__open) if (c.rowsWritten) per[table(q)] = (per[table(q)] ?? 0) + c.rowsWritten;
          return per;
        });
      }
    };
    const pass = () => fileDirectoryCopyFault({ admin: host.admin, actor, mode: 'on', day, cause: 'differs', detail: '_substrat_admin_log (1 missing, 0 changed, 0 extra)' });

    const first = await measure(pass);
    expect(first['_substrat_ops_failures'], `first pass, per table: ${JSON.stringify(first)}`).toBeGreaterThan(0);
    // A pass with no fault asks nothing of the directory at all; a retry of the same copy and cause meets the row
    // filed and writes none of its own. What it does write is the staff read's own access-log entry (K-24), once.
    for (let i = 0; i < 3; i++) {
      const retry = await measure(pass);
      expect(Object.keys(retry).sort(), `a retry wrote in ${JSON.stringify(retry)}`).toEqual(['_substrat_access_log']);
      expect(retry['_substrat_access_log'], `_substrat_access_log, per retry: ${JSON.stringify(retry)}`).toBeLessThanOrEqual(4);
    }
  });
});
