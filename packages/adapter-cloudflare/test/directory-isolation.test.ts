import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { platformActorId, tenantId, type TenantId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * #1899 (the why is in test/worker.ts): every directory binding is its own directory, and
 * each harness's scopes read theirs. A binding pointed back at `ControlPlaneDO`, or a scope
 * class left off `onDirectory`, turns a row red; the diagonal is the twin that proves the
 * read would see the tenant at all. `SCOPES` restates worker.ts's pairing on purpose: it is
 * the oracle, not a copy.
 */
// ROUTES_CONTROL_PLANE (#3395) is the one directory with the routing read model on; no scope reads it.
// MIRROR_CONTROL_PLANE (K-68 step 3b) is the one with the dual-write on; no scope reads it either.
// BACKFILL_CONTROL_PLANE (step 3c) has the dual-write and the backfill on; no scope reads it.
// LISTED_CONTROL_PLANE (#3466) is the directory behind its listed RPC surface; no scope reads it.
// REGISTRY_CUTOVER_CONTROL_PLANE (step 3e) is the backfill directory with the registry deciding each flip; no scope reads it.
const DIRECTORIES = [
  'CONTROL_PLANE', 'SCHED_CONTROL_PLANE', 'SWEEP_CONTROL_PLANE', 'VE_CONTROL_PLANE', 'PC_CONTROL_PLANE', 'ROUTES_CONTROL_PLANE', 'MIRROR_CONTROL_PLANE',
  'BACKFILL_CONTROL_PLANE', 'RELAY_CONTROL_PLANE', 'LISTED_CONTROL_PLANE', 'REGISTRY_CUTOVER_CONTROL_PLANE',
] as const;
type Directory = (typeof DIRECTORIES)[number];

type TenantReader = { getTenant(id: string): Promise<unknown> };
const readerOf = (ns: DurableObjectNamespace) => ns.get(ns.idFromName('control-plane')) as unknown as TenantReader;

/** Every scope binding, and the directory its harness hands its host. */
const SCOPES = [
  ['SCOPE', 'CONTROL_PLANE'],
  ['SCHED_SCOPE', 'SCHED_CONTROL_PLANE'],
  ['SWEEP_SCOPE', 'SWEEP_CONTROL_PLANE'],
  ['CRM_SCOPE', 'VE_CONTROL_PLANE'],
  ['BOARD_SCOPE', 'VE_CONTROL_PLANE'],
  ['PC_SCOPE', 'PC_CONTROL_PLANE'],
  ['PC_V1_SCOPE', 'PC_CONTROL_PLANE'],
  ['PC_V2_SCOPE', 'PC_CONTROL_PLANE'],
  ['PC_V3_SCOPE', 'PC_CONTROL_PLANE'],
  ['EC_SCOPE', 'PC_CONTROL_PLANE'],
  // #3492: the broker relay's two apps over real scopes (broker-relay.test.ts).
  ['RELAY_SENDER_SCOPE', 'RELAY_CONTROL_PLANE'],
  ['RELAY_RECEIVER_SCOPE', 'RELAY_CONTROL_PLANE'],
] as const;

/**
 * The scope bindings that read the worker's own `CONTROL_PLANE`, on purpose: no harness hands
 * them a directory of their own. A new scope binding must land in `SCOPES` or here — the
 * completeness test below refuses one in neither, so a harness cannot slip past this file.
 */
const SHARED_SCOPES = [
  'BROKEN_SCOPE',
  // K-74: scopes that hand off to a delivery broker, and with none bound (delivery-broker.test.ts) — the worker's own directory.
  'BROKER_SCOPE',
  'CAUSED_BY_SCOPE',
  // D-83: ScopeDO again, the next version a named environment is carried to (environment-peer-cap.test.ts) — the worker's own directory.
  'CARRIED_SCOPE',
  'HOLDING_BROKER_SCOPE',
  'JOURNAL_FENCE_DROP_SCOPE',
  'JOURNAL_WRITE_SCOPE',
  // #3466: the live module behind the listed RPC surface (listed-scope-object.test.ts) — a CP-less host, so no directory is read.
  'LISTED_LIVE_SCOPE',
  'LIVE_SCOPE',
  'LOCAL_SWEEP_SCOPE',
  'METERED_SCOPE',
  'NARROWED_PEER_SCOPE',
  'OWN_PARENT_SCOPE',
  // K-82: scopes whose roles are their own (scope-membership suite in contract-hosts.test.ts) — the worker's own directory.
  'OWN_ROLES_SCOPE',
  // #1343 2b: the same, reading role definitions from code (declared-roles suite in contract-hosts.test.ts) — the worker's own directory.
  'DECLARED_ROLES_SCOPE',
  // K-69: scopes whose ordinary schedules run from their own alarm (cadence-due.test.ts) — CP-less as well.
  'CADENCE_DUE_SCOPE',
  // K-69, K-74: the same, with executor first attempts on the alarm too (cadence-due.test.ts) — CP-less as well.
  'FIRST_DUE_SCOPE',
  // Two scripts of one app (moved-scope-reconcile.test.ts) — CP-less hosts, as a deployed app's are.
  'MOVED_FROM_SCOPE',
  'MOVED_TO_SCOPE',
  'MOVE_WINDOW_A_SCOPE',
  'MOVE_WINDOW_B_SCOPE',
  // #3540: scopes whose purges are due by event (purge-due.test.ts) — a CP-less host, so no directory is read.
  'PURGE_DUE_SCOPE',
  'REMOVED_PEER_SCOPE',
  // #2993 part 3: scopes of a class that declares scope types (scope-types.test.ts) — the worker's own directory.
  'SCOPE_TYPES_SCOPE',
  // The migration proof stamp (migration-proof.test.ts): a CP-less host, so no directory is read.
  'SEARCH_PROOF_SCOPE',
  // K-69: scopes whose recurring work runs from their own alarm, with no sweeper, and the same class without it: CP-less hosts.
  'SELF_DUE_PLAIN_SCOPE',
  'SELF_DUE_SCOPE',
  'SET_CHECK_SCOPE',
  // #3471 (A5): scopes that hand off by mode, to the platform's broker wiring and to the supplied class (broker-mode.test.ts).
  'SHADOW_BROKER_SCOPE',
  // #3704: scopes whose version the test moves, handing off to that same broker (broker-mode.test.ts) — the worker's own directory.
  'SHADOW_WAKE_SCOPE',
  // #4361 row 6: scopes with the signal socket on (read-signals.test.ts) — the worker's own directory.
  'SIGNALS_SCOPE',
  'SPINE_DROP_SCOPE',
  'SPINE_PARENT_SCOPE',
  'SPINE_SHADOW_SCOPE',
  'SUPPLIED_BROKER_SCOPE',
  // #3474: scopes that hand off to a broker with telemetry bound (delivery-broker-telemetry.test.ts) — the worker's own directory.
  'TELEMETRY_BROKER_SCOPE',
  'UNBROKERED_SCOPE',
  'UNMETERED_SCOPE',
  // K-69: scopes that wake themselves (scope-wake.test.ts) — the worker's own directory.
  'WAKE_SCOPE',
  'WAKE_VERSION_SCOPE',
  'WIPED_COPY_SCOPE',
] as const;

/** Every binding in the worker's env whose name matches, read from env rather than typed out. */
const bindingsNamed = (pattern: RegExp) => Object.keys(env).filter((name) => pattern.test(name)).sort();

describe('each directory binding is its own directory (#1899)', () => {
  const staff = platformActorId.parse(ulid());
  const created = new Map<Directory, TenantId>();

  beforeAll(async () => {
    for (const name of DIRECTORIES) {
      await warmControlPlane(env[name]);
      const host = new CloudflareScopeHost({
        scope: env.SCOPE,
        controlPlane: env[name],
        secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
      });
      const t = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `iso-${t.toLowerCase()}`, name: name });
      created.set(name, t);
      await host.close();
    }
  });

  it('every scope binding in the worker is paired with a directory here, or declared shared', () => {
    const accounted = [...SCOPES.map(([scope]) => scope), ...SHARED_SCOPES].sort();
    expect(bindingsNamed(/(^|_)SCOPE$/)).toEqual(accounted);
  });

  it('every directory binding in the worker is one this file checks', () => {
    expect(bindingsNamed(/(^|_)CONTROL_PLANE$/)).toEqual([...DIRECTORIES].sort());
  });

  for (const writer of DIRECTORIES) {
    it(`a tenant created through ${writer} is in ${writer} and in no other directory`, async () => {
      const t = created.get(writer)!;
      for (const reader of DIRECTORIES) {
        const seen = (await readerOf(env[reader]).getTenant(t)) !== undefined;
        expect({ reader, seen }).toEqual({ reader, seen: reader === writer });
      }
    });
  }

  for (const [scope, own] of SCOPES) {
    it(`a ${scope} scope reads ${own} as its CONTROL_PLANE, and no other directory`, async () => {
      const ns = env[scope];
      const seen = await runInDurableObject(ns.get(ns.newUniqueId()), async (instance) => {
        const cp = (instance as unknown as { env: { CONTROL_PLANE: DurableObjectNamespace } }).env.CONTROL_PLANE;
        const out: Partial<Record<Directory, boolean>> = {};
        for (const name of DIRECTORIES) out[name] = (await readerOf(cp).getTenant(created.get(name)!)) !== undefined;
        return out;
      });
      expect(seen).toEqual(Object.fromEntries(DIRECTORIES.map((name) => [name, name === own])));
    });
  }
});
