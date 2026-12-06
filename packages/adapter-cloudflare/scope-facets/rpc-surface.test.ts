/**
 * Track B (#3466): what a scope supervisor forwards, and what its facet's door runs, is the scope
 * class's written RPC surface (`SCOPE_RPC_METHODS`) plus what a facet bundle adds, never one of the
 * class's private helpers. TypeScript's `private` is erased: each helper is a function on the
 * prototype at run time, so a surface read off the prototype forwarded all of them.
 *
 * The other direction, that every public method is listed and no private one can be, is the
 * compiler's (`scopeClass` in `src/scope-do.ts`). The host's own calls and the fixture's custom
 * forwards going through unchanged are `supervisor.test.ts`'s.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { defineScopeDO, defineScopeFacet } from '../src/scope-do.js';
import { SCOPE_RPC_METHODS, SUPERVISOR_OWNED } from '../src/scope-facets.js';
import { defineScopeSupervisorDO } from '../src/scope-supervisor-do.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());

/** The helpers the finding named: a dump's checked and judged load, and its staging steps. */
const HELPERS = ['checkedLoad', 'judgedLoad', 'loadTables', 'stagePage', 'stageRows', 'stageChanges', 'dropStage'] as const;

const host = new CloudflareScopeHost({ scope: e.SCOPE, permissions });
for (const m of MODULES) host.registerModule(m);

interface Admitted {
  method: string;
  error: string | null;
}
const stub = (s: ScopeId) =>
  e.SCOPE.get(e.SCOPE.idFromName(s)) as unknown as DurableObjectStub &
    Record<string, (...args: unknown[]) => Promise<unknown>> & { facetAdmits(calls: [string, unknown[]][]): Promise<Admitted[]> };

async function freshScope(): Promise<ScopeId> {
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: tenantId.parse(ulid()), scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  return s;
}

describe("a scope supervisor's RPC surface (Track B)", () => {
  it('lists only functions of the platform scope class, none of its private helpers and no owned door', () => {
    const prototype = defineScopeDO([], {}).prototype as object;
    const fn = (name: string) => typeof Object.getOwnPropertyDescriptor(prototype, name)?.value === 'function';
    expect(SCOPE_RPC_METHODS.filter((name) => !fn(name))).toEqual([]);
    // The helpers are on the prototype, which is what made them forwardable, and are not listed.
    expect(HELPERS.filter(fn)).toEqual([...HELPERS]);
    const listed = new Set<string>(SCOPE_RPC_METHODS);
    expect([...HELPERS, ...SUPERVISOR_OWNED].filter((name) => listed.has(name))).toEqual([]);
  });

  it('refuses, when defined, a custom forward naming a member of the scope class', () => {
    const code = { mainModule: 'facet.js', modules: { 'facet.js': '' }, compatibilityDate: '2026-07-01' };
    for (const name of ['stagePage', 'liveCatchUp', 'toString']) {
      expect(() => defineScopeSupervisorDO({ code, app: 'facets-fixture', forward: [name] }), name).toThrow(
        `scope supervisor: '${name}' is the scope class's own member`,
      );
    }
    expect(() => defineScopeSupervisorDO({ code, app: 'facets-fixture', forward: ['probe'] })).not.toThrow();
  });

  it('refuses every member of the class the facet runs, whatever object form the scope is served in', () => {
    const code = { mainModule: 'facet.js', modules: { 'facet.js': '' }, compatibilityDate: '2026-07-01' };
    const facetClass = defineScopeFacet([], {}).prototype as object;
    // The object form behind only its listed surface (`rpc: 'listed'`): the private helpers are not on
    // its prototype, so a refusal read off that form would let them through.
    const listed = defineScopeDO([], {}, { rpc: 'listed' }).prototype as object;
    expect(HELPERS.filter((name) => Object.prototype.hasOwnProperty.call(listed, name))).toEqual([]);
    // The refusal reads the class the facet runs, so each of its members is refused all the same.
    const members = Object.getOwnPropertyNames(facetClass);
    expect(members).toEqual(expect.arrayContaining([...HELPERS, ...SCOPE_RPC_METHODS]));
    const admitted = members.filter((name) => {
      try {
        defineScopeSupervisorDO({ code, app: 'facets-fixture', forward: [name] });
        return true;
      } catch (err) {
        return !String(err).includes(`'${name}' is the scope class's own member`);
      }
    });
    expect(admitted).toEqual([]);
  });

  it('refuses a private helper at the supervisor and at the facet, and the facet runs a listed or added method', async () => {
    const s = await freshScope();
    for (const name of HELPERS) {
      await expect(() => stub(s)[name]!(), name).rejects.toThrow(`The RPC receiver does not implement "${name}"`);
    }
    const admitted = await stub(s).facetAdmits([
      ...HELPERS.map((name): [string, unknown[]] => [name, []]),
      ['liveCatchUp', []],
      ['toString', []],
      ['scopeTypeHere', []],
      ['hold', [0]],
    ]);
    expect(admitted).toEqual([
      ...[...HELPERS, 'liveCatchUp', 'toString'].map((method) => ({ method, error: `scope facet: no forwarded method '${method}'` })),
      { method: 'scopeTypeHere', error: null },
      { method: 'hold', error: null },
    ]);
  });
});
