/**
 * #3466: the supervised broker, a local run's separate opt-in (`substrat.entry.broker: "supervised"`),
 * off by default and only beside `scopes: "supervised"`. What `substrat serve` binds in each mode, the
 * early refusal of the opt-in given alone, and the push paths that cannot ask a plane refusing it. The
 * broker it binds, running and delivering, is Todo's `test/workerd-supervised-broker/`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertScopesDeployable, entryVerdict, servesBrokerSupervised, supervisedBrokerDeclarationRefusal } from '../src/entry.js';
import { declaresSupervisedBroker } from '../src/push.js';
import { LOCAL_SERVE_MARKER } from '@substrat-run/contracts';
import { localConfigFor, serve } from '../src/serve.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
/** A project declaring `entry`, with a deploy config binding its scopes. */
function project(entry?: Record<string, unknown>, extra: Record<string, unknown> = {}, slug = 'demo'): string {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-serve-broker-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: slug, substrat: { slug, ...(entry ? { entry } : {}) } }));
  writeFileSync(
    join(dir, 'wrangler.jsonc'),
    JSON.stringify({
      name: 'demo',
      main: 'src/worker.ts',
      durable_objects: { bindings: [{ name: 'SCOPE', class_name: 'ScopeDO' }] },
      migrations: [{ tag: 'v1', new_sqlite_classes: ['ScopeDO'] }],
      ...extra,
    }),
  );
  return dir;
}
const SECRET = 'local-secret';
const SCOPES = { scopes: 'supervised' };
const BOTH = { scopes: 'supervised', broker: 'supervised' };

describe('the supervised broker opt-in (#3466)', () => {
  it('binds the broker only with both opt-ins; default and scope-only configs bind none, as before', () => {
    const plain = localConfigFor(project(), SECRET);
    const scopeOnly = localConfigFor(project(SCOPES), SECRET, {}, 'scope-facet');
    for (const cfg of [plain, scopeOnly]) {
      expect(cfg.durable_objects).toEqual({ bindings: [{ name: 'SCOPE', class_name: 'ScopeDO' }] });
      expect(cfg.migrations).toEqual([{ tag: 'v1', new_sqlite_classes: ['ScopeDO'] }]);
      expect(cfg).not.toHaveProperty('vars.SUBSTRAT_BROKER_FACET');
      expect(cfg).not.toHaveProperty('vars.SUBSTRAT_LOCAL_SERVE');
    }
    const both = localConfigFor(project(BOTH), SECRET, {}, 'scope-facet', 'broker-facet');
    expect(both.durable_objects).toEqual({
      bindings: [
        { name: 'SCOPE', class_name: 'ScopeDO' },
        { name: 'SUBSTRAT_DELIVERY_BROKER', class_name: 'DeliveryBrokerDO' },
      ],
    });
    expect(both.migrations).toEqual([
      { tag: 'v1', new_sqlite_classes: ['ScopeDO'] },
      { tag: 'substrat-local-supervised-broker', new_sqlite_classes: ['DeliveryBrokerDO'] },
    ]);
    expect(both).toMatchObject({
      // Serve's local-serve marker beside the local credential, and no control plane.
      vars: { SCOPE_FACET: 'scope-facet', SUBSTRAT_BROKER_FACET: 'broker-facet', SUBSTRAT_LOCAL_SERVE: LOCAL_SERVE_MARKER, PLATFORM_SECRET: SECRET },
      worker_loaders: [{ binding: 'SCOPE_LOADER' }],
    });
    expect(both).not.toHaveProperty('vars.CONTROL_PLANE_URL');
    // Bindings of other kinds under other names stay valid beside it.
    const others = { r2_buckets: [{ binding: 'FILES', bucket_name: 'files' }], kv_namespaces: [{ binding: 'CACHE', id: 'c' }], ai: { binding: 'AI' } };
    expect(() => localConfigFor(project(BOTH, others), SECRET, {}, 'scope-facet', 'broker-facet')).not.toThrow();
  });

  it.each([
    ['no scope facet beside it', () => localConfigFor(project(BOTH), SECRET, {}, undefined, 'broker-facet'), /only beside supervised scopes/],
    ['an authored broker binding', () => localConfigFor(project(BOTH, { durable_objects: { bindings: [{ name: 'SUBSTRAT_DELIVERY_BROKER', class_name: 'Mine' }] } }), SECRET, {}, 's', 'b'), /Rename the binding/],
    ['an authored facet var', () => localConfigFor(project(BOTH, { vars: { SUBSTRAT_BROKER_FACET: 'mine' } }), SECRET, {}, 's', 'b'), /Rename the binding/],
    // A reserved name is refused under any kind of binding, not only the kind serve binds it as.
    ['a var under the broker binding name', () => localConfigFor(project(BOTH, { vars: { SUBSTRAT_DELIVERY_BROKER: 'mine' } }), SECRET, {}, 's', 'b'), /Rename the binding/],
    ['a Durable Object under the facet var name', () => localConfigFor(project(BOTH, { durable_objects: { bindings: [{ name: 'SUBSTRAT_BROKER_FACET', class_name: 'Mine' }] } }), SECRET, {}, 's', 'b'), /Rename the binding/],
    ['an R2 bucket under the broker binding name', () => localConfigFor(project(BOTH, { r2_buckets: [{ binding: 'SUBSTRAT_DELIVERY_BROKER', bucket_name: 'mine' }] }), SECRET, {}, 's', 'b'), /Rename the binding/],
    ['an authored local-serve marker', () => localConfigFor(project(BOTH, { vars: { SUBSTRAT_LOCAL_SERVE: LOCAL_SERVE_MARKER } }), SECRET, {}, 's', 'b'), /mark of a local run/],
    ['an authored local-serve marker, with no opt-in at all', () => localConfigFor(project(undefined, { vars: { SUBSTRAT_LOCAL_SERVE: LOCAL_SERVE_MARKER } }), SECRET), /mark of a local run/],
  ])('refuses to bind it with %s', (_name, bind, message) => {
    expect(bind).toThrow(message);
  });

  it('refuses the opt-in early, given alone or malformed, and reads it beside supervised scopes', () => {
    expect(supervisedBrokerDeclarationRefusal({ broker: 'supervised' })).toMatch(/substrat\.entry\.scopes is neither "supervised" nor "new-supervised"[^]*Remedy: declare substrat\.entry\.scopes beside it/);
    expect(supervisedBrokerDeclarationRefusal({ broker: 'yes' as 'supervised', scopes: 'supervised' })).toMatch(/"supervised" or absent/);
    expect(supervisedBrokerDeclarationRefusal({ scopes: 'supervised' })).toBeNull();
    // Step A: beside both scope classes too, and still refused where every scope is an object.
    expect(supervisedBrokerDeclarationRefusal({ broker: 'supervised', scopes: 'supervised' })).toBeNull();
    expect(supervisedBrokerDeclarationRefusal({ broker: 'supervised', scopes: 'new-supervised' })).toBeNull();
    expect(() => servesBrokerSupervised(project({ broker: 'supervised' }))).toThrow(/substrat serve refused: substrat\.entry\.broker is "supervised", and substrat\.entry\.scopes is neither/);
    expect(servesBrokerSupervised(project(BOTH))).toBe(true);
    expect(servesBrokerSupervised(project(SCOPES))).toBe(false);
    expect(servesBrokerSupervised(project())).toBe(false);
  });

  // Each refusal is the first error `serve` meets: the entry check, wrangler and workerd all come after
  // it, and none of them could start in a bare temporary project without failing on something else.
  it.each([
    ['the opt-in alone', () => ({ dir: project({ broker: 'supervised' }) }), /substrat serve refused: substrat\.entry\.broker is "supervised", and substrat\.entry\.scopes is neither/],
    ['an authored broker binding', () => ({ dir: project(BOTH, { durable_objects: { bindings: [{ name: 'SUBSTRAT_DELIVERY_BROKER', class_name: 'Mine' }] } }) }), /Rename the binding/],
    ['an authored local-serve marker, with no opt-in at all', () => ({ dir: project(undefined, { vars: { SUBSTRAT_LOCAL_SERVE: LOCAL_SERVE_MARKER } }) }), /mark of a local run/],
    ['--record-peers with no peer to record', () => ({ dir: project(), recordPeers: true }), /--record-peers records the calls between served apps/],
    ['a peer giving it alone, before the main project starts', () => ({ dir: project(), peers: [{ dir: project({ broker: 'supervised' }, {}, 'peer') }] }), /substrat serve refused: substrat\.entry\.broker/],
  ])('serve refuses %s before any workerd starts', async (_name, options, message) => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const opts = options();
      expect(await serve({ ...opts, dataDir: join(opts.dir, '.data') })).toBe(1);
      expect(stderr.mock.calls.map(([chunk]) => String(chunk)).join('')).toMatch(message);
    } finally {
      stderr.mockRestore();
    }
  });

  it('is refused by --check and by a platform build not told the plane ships facets, and judged like any entry by one that is', async () => {
    const dir = project(BOTH);
    expect(declaresSupervisedBroker(dir)).toBe(true);
    expect(declaresSupervisedBroker(project(SCOPES))).toBe(false);
    expect(() => assertScopesDeployable(dir)).toThrow(/substrat push --check refused: substrat\.entry\.broker is "supervised"/);
    const refused = await entryVerdict(dir, () => undefined);
    expect(refused?.refusal).toMatch(/serves its broker through the supervisor[^]*Remove substrat\.entry\.broker/);
    // Told so, the broker's opt-in refuses nothing of its own: what is left is the entry check every
    // declared entry meets, here a missing file.
    const told = await entryVerdict(dir, () => undefined, { scopeFacets: true });
    expect(told?.refusal).not.toMatch(/serves its broker/);
  });
});
