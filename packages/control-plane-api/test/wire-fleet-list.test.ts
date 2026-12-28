import { describe, expect, it } from 'vitest';
import { LIST_PAGE_MAX, type PlatformActorId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { readWireFaults, WireFleetTooLarge, WIRE_FAULT_REASONS as R } from '../src/wire-faults.js';
import { wireFleetScriptNames, WIRE_FLEET_LIMITS, WIRE_FLEET_RPCS_PER_CALL } from '../src/wire-walk.js';

const actor = 'actor' as PlatformActorId;

/** A directory of `verticals` apps, each serving one script, one of them with `scopes` live installs on version scripts of its own. */
function directory(verticals: number, scopes: number) {
  let calls = 0;
  const count = <T extends (...a: never[]) => unknown>(f: T) => ((...a: never[]) => ((calls += 1), f(...a))) as T;
  const slugs = Array.from({ length: verticals }, (_, i) => `app${String(i).padStart(5, '0')}`);
  const admin = {
    listVerticals: count(async (_a: unknown, o: { limit: number; cursor?: string }) => slugs.filter((s) => !o.cursor || s > o.cursor).slice(0, o.limit).map((slug) => ({ slug }))),
    verticalServing: count(async (_a: unknown, slug: string) => ({ ref: `${slug}-serving`, versionId: 'v0', earlier: [] })),
    appInstallsMark: count(async () => null),
    listScopes: count(async (_a: unknown, o: { vertical: string; cursor?: string; limit: number }) =>
      o.vertical !== slugs[0] ? [] : Array.from({ length: scopes }, (_, i) => ({ id: `s${String(i).padStart(6, '0')}`, tenantId: 't', verticalVersionId: `v${i}`, servingRef: null })).filter((s) => !o.cursor || s.id > o.cursor).slice(0, o.limit),
    ),
    getVersion: count(async (_a: unknown, id: string) => ({ deploymentRef: `${slugs[0]}-${id}` })),
    listEnvironments: count(async () => []),
  } as unknown as HostAdmin;
  return { admin, calls: () => calls };
}

describe('what one listing may spend', () => {
  it('stays within a third of a request’s default subrequests, and writes at most one access row a call', () => {
    const PLATFORM_SUBREQUESTS = 10_000; // Cloudflare's default per invocation, Workers limits
    expect(WIRE_FLEET_LIMITS.calls * WIRE_FLEET_RPCS_PER_CALL).toBeLessThanOrEqual(PLATFORM_SUBREQUESTS / 3);
    expect(WIRE_FLEET_LIMITS.calls).toBeLessThanOrEqual(2000);
  });
});

describe('the fleet is listed within a bound, and past it is not listed', () => {
  it('stops on what the listing spends — directory calls, time, scripts — and a fleet it lists in full is named whole', async () => {
    expect([...(await wireFleetScriptNames(directory(3, 4).admin, actor))].sort()).toEqual(['app00000-v0', 'app00000-v1', 'app00000-v2', 'app00000-v3', 'app00000-serving', 'app00001-serving', 'app00002-serving'].sort());
    // One app with many installs is few scripts and many calls: the calls are what the bound counts.
    const many = directory(1, 5 * LIST_PAGE_MAX);
    await expect(wireFleetScriptNames(many.admin, actor, { ...WIRE_FLEET_LIMITS, calls: 20 })).rejects.toMatchObject({ name: 'WireFleetTooLarge', bound: 'calls' });
    expect(many.calls()).toBeLessThanOrEqual(21);
    let t = 0;
    await expect(wireFleetScriptNames(directory(3, 1).admin, actor, { ...WIRE_FLEET_LIMITS, ms: 10 }, () => (t += 6))).rejects.toMatchObject({ bound: 'time' });
    await expect(wireFleetScriptNames(directory(5, 0).admin, actor, { ...WIRE_FLEET_LIMITS, scripts: 2 })).rejects.toMatchObject({ bound: 'scripts' });
  });

  it('a fleet too large to list leaves the faults unread, and says so apart from a failed list', async () => {
    const reader = async () => ({ points: [], sampled: false, complete: true });
    const until = new Date('2026-12-02T06:00:00.000Z');
    expect(await readWireFaults(reader, until, 6, async () => Promise.reject(new WireFleetTooLarge('calls')))).toEqual({ unread: R.fleetTooLarge });
    expect(R.fleetTooLarge).not.toBe(R.fleetUnread);
  });
});
