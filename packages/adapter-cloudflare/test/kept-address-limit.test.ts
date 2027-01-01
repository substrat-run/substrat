// #5796: how many addresses a team's archived apps keep: in the shared directory, for a team whose directory
// is its own object, and for one moved there before its hostnames were (K-68 step 3e, `directory-cutover.ts`).
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { keptAddressLimitContractSuite, type KeptAddressLimitFixture } from '@substrat-run/contract-tests';
import { ulid } from '@substrat-run/kernel';
import type { ControlPlaneDO } from '../src/control-plane-do.js';
import { warmControlPlane } from './do-warmup.js';
import { CloudflareScopeHost } from './test-host.js';

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

type Directories = DurableObjectNamespace<ControlPlaneDO>;
const objectOf = (ns: Directories) => ns.get(ns.idFromName('control-plane'));

/** `BACKFILL_CONTROL_PLANE` (the cut-over on) with a directory of its own behind the host's one name. */
const movedDirectories = (): Directories => {
  const ns = env.BACKFILL_CONTROL_PLANE as unknown as Directories;
  const id = ns.idFromName(`kept-${ulid()}`);
  return { idFromName: () => id, get: (at: DurableObjectId) => ns.get(at) } as unknown as Directories;
};

const fixtureOf = async (ns: Directories, move?: (ns: Directories, tenant: string) => Promise<void>): Promise<KeptAddressLimitFixture> => {
  // Built before any team is, so each team is newer than the dual-write and there is nothing to backfill.
  await runInDurableObject(objectOf(ns), () => undefined);
  await new Promise((resolve) => setTimeout(resolve, 2));
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: ns });
  return {
    host,
    exec: (statements) => runInDurableObject(objectOf(ns), (_i, state) => {
      for (const [sql, params] of statements) state.storage.sql.exec(sql, ...params);
    }),
    ...(move ? { move: (tenant) => move(ns, tenant) } : {}),
    cleanup: async () => host.close(),
  };
};

/** Settle `step` until it says it is done: a pass defers while another method of the directory runs. */
const until = async (step: () => Promise<unknown>): Promise<void> => {
  let last: unknown;
  for (let i = 0; i < 50; i++) {
    last = await step();
    if (last === true) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`the directory did not settle: ${JSON.stringify(last)}`);
};

/** The flip's own gate: the dual-write drained, compared since, then on. */
const moveTeam = async (ns: Directories, tenant: string): Promise<void> => {
  const directory = objectOf(ns);
  await until(async () => {
    await directory.settleDirectoryMirror();
    await runInDurableObject(directory, (_i, state) => {
      state.storage.sql.exec(`DELETE FROM directory_mirror_verify_run`);
      state.storage.sql.exec(`DELETE FROM directory_mirror_verify`);
    });
    await until(async () => {
      await directory.settleDirectoryVerify();
      const status = await directory.directoryVerifyStatus();
      return (status.enabled && status.phase === 'done') || status;
    });
    const flip = await directory.cutOverTenantDirectory(tenant, 'on', 'staff:test');
    return 'refused' in flip ? flip : true;
  });
};

/** A flip from before the hostnames' family: the scopes are the object's, the hostnames still the directory's. */
const moveTeamWithoutHostnames = async (ns: Directories, tenant: string): Promise<void> => {
  await moveTeam(ns, tenant);
  await runInDurableObject(objectOf(ns), (_i, state) => void state.storage.sql.exec(
    `UPDATE directory_mirror_cutover SET tables = replace(tables, '|hostnames|', '|') WHERE tenant_id = ?`, tenant));
};

keptAddressLimitContractSuite('adapter-cloudflare, the shared directory', async () => fixtureOf(env.CONTROL_PLANE as unknown as Directories));
keptAddressLimitContractSuite('adapter-cloudflare, a team moved to its own object', async () => fixtureOf(movedDirectories(), moveTeam));
keptAddressLimitContractSuite('adapter-cloudflare, a team moved before its hostnames were', async () => fixtureOf(movedDirectories(), moveTeamWithoutHostnames));

it('reads one team’s rows by an index, never every team’s', async () => {
  const plan = await runInDurableObject(objectOf(env.CONTROL_PLANE as unknown as Directories), (_i, state) => state.storage.sql.exec(
    `EXPLAIN QUERY PLAN SELECT h.hostname FROM scopes s CROSS JOIN hostnames h INDEXED BY hostnames_scope ON h.scope_id = s.scope_id
      WHERE s.tenant_id = ? AND s.status IN ('archiving', 'archived', 'reaped')`, 'team',
  ).toArray().map((r) => String(r['detail'])));
  expect(plan).toEqual([expect.stringMatching(/^SEARCH s USING .*\(tenant_id=\?/), expect.stringMatching(/^SEARCH h USING .*hostnames_scope \(scope_id=\?/)]);
});
