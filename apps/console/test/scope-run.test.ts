import { describe, expect, it, vi } from 'vitest';
import type { Scope, ScopeId, TenantId } from '@substrat-run/contracts';
import { ApiError } from '../src/lib/api';
import { eraseStep, loadStep, runOneByOne, takeBackup, type RunItem, type StepTiming } from '../src/lib/scope-run';

const scope = (id: string) => ({ id: id as ScopeId, tenantId: 't' as TenantId, slug: id }) as Scope;
const timing: StepTiming = { sleep: () => Promise.resolve(), askMs: 0 };
const copying = { status: 'copying', capturedAt: 'at', pages: 1, storesMoved: 0, stores: 2, startedAt: 'at' } as const;
const backup = { tenantId: 't', scopeId: 'a', vertical: 'todo', capturedAt: 'at', size: 2048, tables: 3 };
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
    expect(backupScope.mock.calls).toEqual([['t', 'a'], ['t', 'a', 'at'], ['t', 'a', 'at'], ['t', 'a', 'at']]);
  });

  it('does not repeat the first call, which would start a second backup', async () => {
    const backupScope = vi.fn().mockRejectedValue(unanswered());
    await expect(takeBackup({ backupScope }, scope('a'), () => {}, timing)).rejects.toThrow();
    expect(backupScope).toHaveBeenCalledTimes(1);
  });
});

describe('loadStep', () => {
  it('replaces nothing when the backup of what is there fails', async () => {
    const restoreScopeBackup = vi.fn();
    const api = { backupScope: vi.fn().mockRejectedValue(new ApiError(409, 'no')), restoreScopeBackup };
    await expect(loadStep(api, { scopeId: 'a' as ScopeId, capturedAt: 'at' }, { backupFirst: true, timing })(scope('a'), () => {})).rejects.toThrow('no');
    expect(restoreScopeBackup).not.toHaveBeenCalled();
  });

  it('finishes a staged one, names another scope the backup is of, and never repeats an unanswered call', async () => {
    const restoreScopeBackup = vi.fn().mockResolvedValueOnce(copying).mockRejectedValueOnce(unanswered());
    const step = loadStep({ backupScope: vi.fn(), restoreScopeBackup }, { scopeId: 'a' as ScopeId, capturedAt: 'at' }, { backupFirst: false, timing });
    await expect(step(scope('b'), () => {})).rejects.toThrow(/may or may not have happened/);
    expect(restoreScopeBackup.mock.calls).toEqual([
      ['t', 'b', 'at', { sourceScopeId: 'a' }],
      ['t', 'b', 'at', { sourceScopeId: 'a' }],
    ]);
  });
});

it('eraseStep releases the names before the reap, and says so when the reap is refused', async () => {
  const order: string[] = [];
  const api = {
    unbindHostname: async (h: string) => void order.push(h),
    reapScope: async () => {
      order.push('reap');
      throw new ApiError(409, 'the copy is empty');
    },
  };
  await expect(eraseStep(api, ['todo.example.com'])(scope('a'), () => {})).rejects.toThrow('the copy is empty Its address was released.');
  expect(order).toEqual(['todo.example.com', 'reap']);
});
