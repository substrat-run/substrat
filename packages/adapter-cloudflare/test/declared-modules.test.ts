/**
 * Track B, 25d alternative A (docs/architecture/scope-facets.md §9): the script's host holds a module as
 * its declaration, not its code. Every contract fixture module, registered from its declaration as a
 * release carries it (JSON), leaves the host what its code leaves; each piece of code in that
 * registration refuses, naming the facet; and what only the code can show is refused when the
 * declaration is made.
 */
import { env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { contractTestModules, relayReceiverMod } from '@substrat-run/contract-tests';
import {
  appDeclarationsOf,
  declaredApp,
  declaredModuleRegistration,
  declaredPayloadsOf,
  moduleDeclarationOf,
  type ModuleRegistration,
} from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';

/** Every fixture, and one more: no fixture registers a `withheld` handler (K-75), so the relay's receiver gets one. */
const modules: ModuleRegistration[] = [
  ...contractTestModules,
  { ...relayReceiverMod, withheld: Object.fromEntries(Object.keys(relayReceiverMod.imports ?? {}).map((from) => [from, async () => {}])) },
];
const declarations = modules.map((m) => JSON.parse(JSON.stringify(moduleDeclarationOf(m))) as unknown);

function hostOf(modules: readonly ModuleRegistration[]): CloudflareScopeHost {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  for (const m of modules) host.registerModule(m);
  return host;
}

/** What registration left in the host, as plain data: its own registries, read past `private`. */
function registered(host: CloudflareScopeHost): unknown {
  const h = host as unknown as Record<string, unknown>;
  const plain = (v: unknown): unknown =>
    v instanceof Map
      ? [...v.entries()].map(([k, x]) => [k, plain(x)]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))
      : v instanceof Set
        ? [...v].map(plain).sort()
        : Array.isArray(v)
          ? v.map(plain)
          : typeof v === 'object' && v !== null
            ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]))
            : v;
  const fields = [
    'moduleIds', 'operations', 'operationEntitlement', 'withdrawn', 'moduleSchedules', 'moduleFreshness', 'migrationTotal',
    'moduleSystemKeys', 'moduleOffers', 'queries', 'reservedKeys', 'declaredKeys', 'peerSources', 'predicateNames',
  ];
  for (const f of fields) expect(h, f).toHaveProperty(f);
  const jobs = [...((h.declaredJobs as Map<string, { declaration: object }> | undefined)?.entries() ?? [])].map(
    ([name, job]) => [name, { ...job, declaration: { ...job.declaration, payload: undefined } }],
  );
  return {
    ...Object.fromEntries(fields.map((f) => [f, plain(h[f])])),
    jobs: plain(jobs),
    imports: host.registeredImports(),
    withheld: plain([...(h.crossVertical as { withheldHandlers: Map<string, unknown> }).withheldHandlers.keys()]),
  };
}

it('registers every fixture module from its declaration as from its code, and the declaration round-trips', () => {
  expect(modules.length).toBeGreaterThan(50);
  const declared = declarations.map((d) => declaredModuleRegistration(d));
  expect(registered(hostOf(declared))).toEqual(registered(hostOf(modules)));
  expect(declared.map((r) => moduleDeclarationOf(r))).toEqual(declarations);
  // The event contract `/api/docs` offers, from the payloads each declaration carries as JSON Schema.
  const payloads = declaredPayloadsOf(modules);
  expect(payloads.length).toBeGreaterThan(0);
  expect(declaredPayloadsOf(declared)).toEqual(payloads);
});

it('holds an app from its declarations as its provision module holds it', () => {
  const key = modules.flatMap((m) => m.manifest.permissions.map((p) => p.key))[0]!;
  const permissions = { modules, roles: [{ key: 'member', permissions: [key], source: 'vertical' as const }] };
  const data = { envSpec: [{ key: 'GREETING', description: 'What a page says first', required: false, secret: false }], serviceRoles: ['member'] };
  const app = declaredApp(JSON.parse(JSON.stringify(appDeclarationsOf(permissions, data))));
  expect(registered(hostOf(app.modules))).toEqual(registered(hostOf(modules)));
  expect(app.permissions.roles).toEqual(permissions.roles);
  expect(app.permissions.modules).toBe(app.modules);
  expect({ envSpec: app.envSpec, serviceRoles: app.serviceRoles }).toEqual(data);
  // Held together as the provision module's are: a declaration naming a key no module declares does not load.
  const unheld = { ...appDeclarationsOf(permissions, data), keys: ['nobody:declares-this'] };
  expect(() => declaredApp(unheld)).toThrow();
});

it('refuses every piece of code in a declared registration, naming the facet', () => {
  let refused = 0;
  const expectRefused = (call: () => unknown) => {
    expect(call).toThrow(/runs in the scope's facet, and this host holds the module's declaration, not its code/);
    refused++;
  };
  for (const r of declarations.map((d) => declaredModuleRegistration(d))) {
    for (const handler of Object.values(r.operations?.handlers ?? {})) expectRefused(() => handler(undefined as never, undefined as never));
    for (const schema of Object.values(r.operations?.inputs ?? {})) expectRefused(() => schema.parse({ id: 'x' }));
    for (const consumer of Object.values(r.consumers ?? {})) expectRefused(() => (consumer as () => unknown)());
    for (const byType of Object.values(r.imports ?? {})) for (const h of Object.values(byType)) expectRefused(() => h(undefined as never, undefined as never));
    for (const h of Object.values(r.withheld ?? {})) expectRefused(() => h(undefined as never, undefined as never));
    for (const p of Object.values(r.predicates ?? {})) expectRefused(() => p(undefined as never, {}, undefined));
    if (r.onSubjectErased) expectRefused(() => r.onSubjectErased!(undefined as never, { subjectId: 'x' }));
    for (const job of Object.values(r.jobs ?? {})) expectRefused(() => job.payload.parse({}));
  }
  expect(refused).toBeGreaterThan(200);
});

it('refuses, when the declaration is made, what only the code can show', () => {
  const bound = modules.find((m) => m.operations !== undefined)!;
  expect(() => moduleDeclarationOf({ ...bound, operations: { ...bound.operations! } as never })).toThrow(/not a value operationsFor or undeclaredOperations made/);
});
