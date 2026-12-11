/**
 * K-64 (#2995): a store call for a child of the dispatched scope, behind `CHILD_STORE_CALLS`. The
 * store answers whatever it is sent, so a refusal below is the router's, made before anything is
 * signed, and `sent` says what left.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import { scopeId, scopeStoreObjectName, tenantId } from '@substrat-run/contracts';
import { RouteMemoryCache, ROUTE_MEMORY_TTL_MS, type ScopeLink } from '@substrat-run/adapter-cloudflare/routing';
import { handleStoreCall } from '../src/store-calls.js';
import { rememberedScopeLink } from '../src/child-store-scope.js';

const TENANT = tenantId.parse('01JTESTATTACHTENANT000000A');
const PARENT = scopeId.parse('01J00000000000000000000S01');
const CHILD = scopeId.parse('01J00000000000000000000S02');
const KEY = (
  JSON.parse(
    readFileSync(fileURLToPath(new URL('../../../packages/contracts/test/vectors/scope-store-envelope.json', import.meta.url).href), 'utf8'),
  ) as { privateKeyPkcs8: string }
).privateKeyPkcs8;
const PROOF = 'sbsp_' + 'A'.repeat(43);
const LINK: ScopeLink = { parentScopeId: PARENT, vertical: 'docs', status: 'active', servingRef: 'docs-serving' };
const CALLER = {
  vertical: 'docs', tenantId: TENANT, scopeId: PARENT, deploymentRef: 'docs-serving',
  stores: [{ binding: 'GRAPH', driver: 'graph' }],
};
const CALL = { scopeId: CHILD, binding: 'GRAPH', operation: 'read', proof: PROOF };

/** One call through a directory answering `link`, with an isolate's memory that may outlive it. */
async function call(
  link: () => Promise<ScopeLink | undefined>,
  opts: { setting?: string; caller?: Partial<typeof CALLER> | { deploymentRef?: null }; request?: object; cache?: RouteMemoryCache; now?: () => number } = {},
) {
  const read = vi.fn(link);
  const sent: string[] = [];
  const outcome = await handleStoreCall(
    {
      STORE_CALLER_KEY: KEY,
      CHILD_STORE_CALLS: 'setting' in opts ? opts.setting : 'on',
      scopeLink: rememberedScopeLink(read, opts.cache ?? new RouteMemoryCache(), opts.now),
      DISPATCH: {
        get: () => ({
          fetch: async (request) => {
            sent.push(((await request.json()) as { objectName: string }).objectName);
            return Response.json({ result: 1 });
          },
        }),
      },
    },
    { ...CALLER, ...opts.caller },
    opts.request ?? CALL,
  );
  return { outcome, sent, read };
}

const REFUSED = { ok: false, status: 403, code: 'substrat.scope_mismatch' };

it("reaches a child's own store object, judged by the directory's record of it in the caller's tenant", async () => {
  const { outcome, sent, read } = await call(async () => LINK);
  expect(outcome).toEqual({ ok: true, status: 200, body: { result: 1 } });
  expect(sent).toEqual([scopeStoreObjectName(TENANT, 'docs', CHILD, 'GRAPH')]);
  expect(read.mock.calls).toEqual([[TENANT, CHILD]]);
});

it.each<[string, ScopeLink | undefined]>([
  ['a sibling, a scope with no parent', { ...LINK, parentScopeId: null }],
  ["another scope's child", { ...LINK, parentScopeId: scopeId.parse('01J00000000000000000000S03') }],
  ['a scope the tenant does not hold', undefined],
  ['a child of another app', { ...LINK, vertical: 'crm' }],
  ['a child that is not active', { ...LINK, status: 'suspended' }],
  ['a child on another script', { ...LINK, servingRef: 'docs-v1' }],
  ['a child dispatched per version', { ...LINK, servingRef: null }],
])('refuses %s, sending nothing', async (_name, link) => {
  const { outcome, sent } = await call(async () => link);
  expect(outcome).toMatchObject(REFUSED);
  expect(sent).toEqual([]);
});

it('refuses a child while the caller names no deployment, even one dispatched per version', async () => {
  expect((await call(async () => ({ ...LINK, servingRef: null }), { caller: { deploymentRef: null } })).outcome).toMatchObject(REFUSED);
});

it.each([undefined, 'off', 'true'])('reads nothing and refuses as before with the setting %s', async (setting) => {
  const { outcome, read } = await call(async () => LINK, { setting });
  expect(outcome).toMatchObject(REFUSED);
  expect(read).not.toHaveBeenCalled();
});

it("refuses a child's call made for a person before anything is read: an erasure could not find them there (K-67)", async () => {
  const { outcome, sent, read } = await call(async () => LINK, { request: { ...CALL, onBehalf: { token: 'a.person.token' } } });
  expect(outcome).toMatchObject({ ok: false, status: 403, code: 'substrat.person_refused' });
  expect(read).not.toHaveBeenCalled();
  expect(sent).toEqual([]);
});

it("a call for the dispatched scope, and a child's call with no proof, read nothing", async () => {
  const own = await call(async () => undefined, { request: { ...CALL, scopeId: PARENT } });
  expect(own.outcome).toMatchObject({ ok: true });
  expect(own.read).not.toHaveBeenCalled();
  const { proof: _proof, ...bare } = CALL;
  const unproven = await call(async () => LINK, { request: bare });
  expect(unproven.outcome).toMatchObject({ ok: false, code: 'substrat.proof_required' });
  expect(unproven.read).not.toHaveBeenCalled();
});

it('remembers an admission for a route’s time and never a refusal', async () => {
  const cache = new RouteMemoryCache();
  let at = 0;
  const now = () => at;
  // Not a child yet: the next call asks again, and finds the child provisioned since.
  expect((await call(async () => ({ ...LINK, status: 'provisioning' }), { cache, now })).outcome).toMatchObject(REFUSED);
  expect((await call(async () => LINK, { cache, now })).outcome).toMatchObject({ ok: true });
  expect((await call(async () => LINK, { cache, now })).read).not.toHaveBeenCalled();
  // The parent and its child moved to a new script: what is remembered refuses, so the directory decides.
  const moved = await call(async () => ({ ...LINK, servingRef: 'docs-v2' }), { cache, now, caller: { deploymentRef: 'docs-v2' } });
  expect(moved.outcome).toMatchObject({ ok: true });
  expect(moved.read).toHaveBeenCalledTimes(1);
  at = ROUTE_MEMORY_TTL_MS;
  expect((await call(async () => undefined, { cache, now })).outcome).toMatchObject(REFUSED);
});

it('a directory that cannot be read is 503, unsent, and its message is not logged', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const { outcome, sent } = await call(async () => { throw new Error('a directory sentence'); });
    expect(outcome).toMatchObject({ ok: false, status: 503, code: 'substrat.unavailable' });
    expect(sent).toEqual([]);
    expect(warn.mock.calls.join('\n')).not.toContain('a directory sentence');
  } finally {
    warn.mockRestore();
  }
});
