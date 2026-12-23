// K-73: the platform's bookkeeping reads, one access-log row per pass, written to the ControlPlaneDO.
import { env } from 'cloudflare:test';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { platformActorId, tenantId } from '@substrat-run/contracts';
import { ACCESS_SUMMARY_METHOD, AccessSummarySlot, ulid, type AccessSummaryKeeper, type KeptAccessSummary } from '@substrat-run/kernel';
import { accessSummaryContractSuite } from '@substrat-run/contract-tests';
import { warmControlPlane } from './do-warmup.js';
import { CloudflareScopeHost } from './test-host.js';

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

accessSummaryContractSuite('adapter-cloudflare', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  return { host, cleanup: async () => host.close() };
});

afterEach(() => void vi.restoreAllMocks());

const hostOn = (accessSummary?: AccessSummarySlot) =>
  new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, ...(accessSummary ? { accessSummary } : {}) });
const rowsOf = (actor: ReturnType<typeof platformActorId.parse>) => hostOn().admin.accessLog(platformActorId.parse(ulid()), { actor });

it('hosts given one slot write one row between them, and a host without it is not folded', async () => {
  const sweep = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const slot = new AccessSummarySlot();
  const pass = hostOn(slot);
  await pass.admin.summarizeAccess!(sweep);
  await pass.admin.getTenant(sweep, t);
  await hostOn(slot).admin.getTenant(sweep, t);
  await hostOn().admin.getTenant(sweep, t);
  expect((await rowsOf(sweep)).map((r) => r.method)).toEqual(['getTenant']);
  expect(await pass.admin.flushAccessSummary!(sweep)).toMatchObject({ reads: 2 });
});

/** A keeper over a map: what is kept outside the process, and what of it belongs to a dead pass. */
const keeperOver = (kept: Map<string, KeptAccessSummary>, dead: KeptAccessSummary[] = []): AccessSummaryKeeper => ({
  keep: async (s) => void kept.set(s.id, s),
  drop: async (id) => void kept.delete(id),
  unfinished: async () => dead,
});

it('keeps an open summary from before its first read until its row is written', async () => {
  const sweep = platformActorId.parse(ulid());
  const kept = new Map<string, KeptAccessSummary>();
  const host = hostOn(new AccessSummarySlot(keeperOver(kept)));
  await host.admin.summarizeAccess!(sweep);
  const [open] = [...kept.values()];
  expect(open).toMatchObject({ actor: sweep, resultCount: 0 });
  expect(JSON.parse(open!.params)).toMatchObject({ unfinished: true, reads: {} });
  await host.admin.getTenant(sweep, tenantId.parse(ulid()));

  // The row cannot be written: the copy stays, for a later pass to write.
  const cp = (host as unknown as { cp: object }).cp;
  Object.defineProperty(host, 'cp', { value: new Proxy(cp, { get: (o, k) => (k === 'recordAccess' ? async () => { throw new Error('directory down'); } : Reflect.get(o, k, o)) }) });
  await expect(host.admin.flushAccessSummary!(sweep)).rejects.toThrow('directory down');
  expect(kept.size).toBe(1);
});

it('writes a dead pass as its own row, and a keeper that is down never stops the pass', async () => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {});
  const sweep = platformActorId.parse(ulid());
  const dead = { id: ulid(), actor: sweep, since: '2026-01-01T00:00:00.000Z', params: '{"unfinished":true}', resultCount: 7 };
  const kept = new Map([[dead.id, dead]]);
  await hostOn(new AccessSummarySlot(keeperOver(kept, [dead]))).admin.summarizeAccess!(sweep);
  expect((await rowsOf(sweep)).map((r) => [r.method, r.params, r.resultCount])).toEqual([[ACCESS_SUMMARY_METHOD, dead.params, 7]]);
  expect(kept.has(dead.id)).toBe(false);

  const down = async () => { throw new Error('unreachable'); };
  const host = hostOn(new AccessSummarySlot({ keep: down, drop: down, unfinished: down }));
  await host.admin.summarizeAccess!(sweep);
  await host.admin.getTenant(sweep, tenantId.parse(ulid()));
  expect(await host.admin.flushAccessSummary!(sweep)).toMatchObject({ reads: 1 });
  expect(said).toHaveBeenCalled();
});
