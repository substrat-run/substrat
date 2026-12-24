import { describe, it, expect, vi } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { ControlPlaneError } from '../src/authority.js';
import { reconcileMachineClients } from '../src/machine-clients.js';
import type { DashboardAppRow } from '../src/module.js';

/**
 * #3134: the Apps list settles every live app's machine client, which is how an install that
 * predates it gets one. The control plane decides what and where; the pass only says when.
 */

const row = (vertical_slug: string, status = 'active') => ({ app_scope_id: ulid(), vertical_slug, status }) as unknown as DashboardAppRow;

describe("the Apps list's machine-client pass (#3134)", () => {
  it('settles every live app that is no auth-server, counts a deployment too old to answer as settled, and reports the rest', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const [crm, desk, old, issuer, archived] = [row('crm'), row('desk'), row('legacy'), row('team-auth'), row('crm', 'archived')];
    const asked: string[] = [];
    const outcome = await reconcileMachineClients({
      apps: [crm, desk, old, issuer, archived],
      isIssuer: (a) => a.vertical_slug === 'team-auth',
      controlPlane: {
        settleAppMachineClient: async (sid) => {
          asked.push(sid);
          if (sid === desk.app_scope_id) throw new ControlPlaneError(503, 'issuer unreachable');
          if (sid === old.app_scope_id) throw new ControlPlaneError(501, 'redeploy the auth server');
          return { status: 'none', reason: 'test' };
        },
        removeAppMachineClient: async () => ({ removed: null }),
      },
    });
    expect(asked).toEqual([crm.app_scope_id, desk.app_scope_id, old.app_scope_id]);
    expect(outcome).toEqual({
      settled: [crm.app_scope_id, old.app_scope_id],
      failed: [{ appScopeId: desk.app_scope_id, reason: 'issuer unreachable' }],
    });
  });
});
