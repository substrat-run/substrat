import { describe, expect, it, vi } from 'vitest';
import type { Scope, ScopeId, TenantId } from '@substrat-run/contracts';
import { ApiError } from '../src/lib/api';
import { backupStep, runOneByOne, sayFailure, takeBackup, type RunItem, type StepTiming } from '../src/lib/scope-run';

const scope = (id: string) => ({ id: id as ScopeId, tenantId: 't' as TenantId, slug: id }) as Scope;
const timing: StepTiming = { sleep: () => Promise.resolve(), askMs: 0 };
const capturedAt = '2026-01-02T03:04:05.000Z';
const copying = { status: 'copying', capturedAt, pages: 1, storesMoved: 0, stores: 2, startedAt: capturedAt } as const;
const backup = { tenantId: 't', scopeId: 'a', vertical: 'todo', capturedAt, size: 2048, tables: 3 };
const unanswered = () => new ApiError(0, 'unreachable');

describe('runOneByOne', () => {
  it('runs one at a time, and a failure is that row only: the rest run and nothing is tried twice', async () => {
    const items: Partial<RunItem>[] = [{}, {}, {}];
    const seen: string[] = [];
    let under = 0;
    await runOneByOne(
      ['a', 'b', 'c'].map(scope),
      async (s) => {
        expect(++under).toBe(1);
        await Promise.resolve();
        under--;
        seen.push(s.id);
        if (s.id === 'b') throw new ApiError(409, 'still bound by another app');
        return 'ok';
      },
      { update: (i, next) => Object.assign(items[i]!, next), stopped: () => false },
    );
    expect(seen).toEqual(['a', 'b', 'c']);
    expect(items.map((i) => [i.state, i.detail])).toEqual([
      ['done', 'ok'],
      ['failed', 'still bound by another app'],
      ['done', 'ok'],
    ]);
  });

  it('starts no other once stopped, and says those were not started', async () => {
    const items: Partial<RunItem>[] = [{}, {}];
    let stopped = false;
    await runOneByOne(['a', 'b'].map(scope), async () => ((stopped = true), 'ok'), {
      update: (i, next) => Object.assign(items[i]!, next),
      stopped: () => stopped,
    });
    expect(items.map((i) => i.state)).toEqual(['done', 'skipped']);
  });
});

describe('takeBackup', () => {
  it('asks about a job by its own time until it is a backup, over an ask that went unanswered', async () => {
    const backupScope = vi.fn().mockResolvedValueOnce(copying).mockRejectedValueOnce(unanswered()).mockResolvedValueOnce(copying).mockResolvedValueOnce(backup);
    expect(await takeBackup({ backupScope }, scope('a'), () => {}, timing)).toEqual(backup);
    expect(backupScope.mock.calls).toEqual([['t', 'a'], ['t', 'a', capturedAt], ['t', 'a', capturedAt], ['t', 'a', capturedAt]]);
  });

  it('continues polling the same capture after a transient 503 between progress responses', async () => {
    const backupScope = vi.fn().mockResolvedValueOnce(copying).mockRejectedValueOnce(new ApiError(503, 'unavailable'))
      .mockResolvedValueOnce(copying).mockResolvedValueOnce(backup);
    expect(await takeBackup({ backupScope }, scope('a'), () => {}, timing)).toEqual(backup);
    expect(backupScope.mock.calls).toEqual([['t', 'a'], ...Array(3).fill(['t', 'a', capturedAt])]);
  });

  it('reports an uncertain outcome after five consecutive unanswered polls including server errors', async () => {
    const backupScope = vi.fn().mockResolvedValueOnce(copying).mockRejectedValueOnce(unanswered())
      .mockRejectedValueOnce(new ApiError(500, 'read failed')).mockRejectedValue(new ApiError(502, 'gateway'));
    const detail = await takeBackup({ backupScope }, scope('a'), () => {}, timing).catch(sayFailure);
    expect(detail).toContain(capturedAt);
    expect(detail).toContain('may still be running. Check backup history');
    expect(backupScope.mock.calls).toEqual([['t', 'a'], ...Array(5).fill(['t', 'a', capturedAt])]);
  });

  it.each([unanswered(), new ApiError(503, 'unavailable')])('does not repeat the first call after %s', async error => {
    const backupScope = vi.fn().mockRejectedValue(error);
    await expect(takeBackup({ backupScope }, scope('a'), () => {}, timing)).rejects.toThrow();
    expect(backupScope).toHaveBeenCalledTimes(1);
  });

  it('never retries an unreadable initial response and bounds retries of the named poll', async () => {
    const backupScope = vi.fn().mockRejectedValue(new TypeError('body interrupted'));
    const attempt = () => takeBackup({ backupScope }, scope('a'), () => {}, timing).catch(sayFailure);
    expect(await attempt()).toContain('may or may not have happened');
    expect(backupScope).toHaveBeenCalledTimes(1);
    backupScope.mockClear().mockResolvedValueOnce(copying);
    expect(await attempt()).toContain('Check backup history');
    expect(backupScope.mock.calls.slice(1)).toEqual(Array(5).fill(['t', 'a', capturedAt]));
    backupScope.mockClear().mockResolvedValueOnce(copying).mockRejectedValueOnce(new ApiError(403, 'refused'));
    expect(await attempt()).toBe('refused');
    expect(backupScope).toHaveBeenCalledTimes(2);
  });

  it('shows the actual capture time when it joins a running backup', async () => {
    const backupScope = vi.fn().mockResolvedValueOnce(copying).mockResolvedValueOnce(backup);
    expect(await backupStep({ backupScope }, timing)(scope('a'), () => {})).toContain(capturedAt);
  });

  it.each([
    [{ ...backup, tables: 0 }, /cannot be restored/],
    [{ ...backup, scopeId: 'b' }, /Could not confirm/],
    [{ ...backup, capturedAt: 'different' }, /Could not confirm/],
    [{ ...copying, capturedAt: 'different' }, /job changed/],
  ] as const)('rejects an unusable or mismatched answer %o', async (answer, reason) => {
    const backupScope = vi.fn().mockResolvedValueOnce(copying).mockResolvedValueOnce(answer);
    await expect(takeBackup({ backupScope }, scope('a'), () => {}, timing)).rejects.toThrow(reason);
  });
});
