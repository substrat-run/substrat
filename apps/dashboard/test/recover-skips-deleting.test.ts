import { describe, expect, it } from 'vitest';
import { recoverFinishedInstall } from '../src/studio-installs.js';
import type { DashboardAppRow } from '../src/module.js';

describe('recoverFinishedInstall', () => {
  it('never reads or flips an app whose deletion began', async () => {
    const asked: string[] = [];
    const dash = { invoke: async (op: string) => { asked.push(op); return { entries: [], nextCursor: null }; } };
    const cp = { listLiveScopes: async () => { asked.push('live'); return []; }, listHostnames: async () => [], listVerticals: async () => [] };
    const row = { app_scope_id: 'a', status: 'failed', provision_result: 'delete_unfinished', vertical_slug: 'x' } as DashboardAppRow;
    expect(await recoverFinishedInstall(dash as never, cp as never, row)).toBeNull();
    expect(asked).toEqual([]);
  });
});
