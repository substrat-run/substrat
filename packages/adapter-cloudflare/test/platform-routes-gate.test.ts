/**
 * The control plane's routes into a vertical (`/internal/*`) and which of them the supervisor holds to
 * the control plane's signed call (`PLATFORM_SIGNED_SCOPE_CALLS`). Every registered route is held, is
 * named below with the reason no hold can stand for it, or is counted in `UNHELD`: a number that only
 * goes down. A new route that is none of these raises the count and fails; a route that gets held
 * lowers it, and the test says to lower the number. The table applies to supervised scopes. Set `SHOW_UNHELD_ROUTES=1` to print the names.
 */
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { mountPlatformSurface, type VerticalScopeHost } from '@substrat-run/vertical-host';
// The route table's source, as text: which host a route serves with is not visible from outside it.
import source from '../../vertical-host/src/index.ts?raw';
import hostSource from '../src/host.ts?raw';
import scopeSource from '../src/scope-do.ts?raw';
import { PLATFORM_READ_TWINS, PLATFORM_SIGNED_SCOPE_CALLS } from '../src/supervisor-identity.js';

/** The routes whose callee is the app's own code and which reach no scope method, with their caller. */
const ANSWERED_BY_THE_APP: Readonly<Record<string, string>> = {
  '/internal/configure': "the control plane's instance configuration; the app's own hook answers it",
  '/internal/preview-config': "the control plane's read of a preview's configuration; the app's own hook answers it",
  '/internal/owner-seat': "the control plane's read of an owner's seat; the app's own hook answers it",
  '/internal/people/logins': "the control plane's read of a person's logins; the app's own hook answers it",
};

/**
 * The routes that reach a scope's object form alone, with the host method each calls and the scope method that one
 * asks. No supervisor stands before an object form, so none can hold the call; a facet refuses the method by name.
 */
const ANSWERED_BY_THE_OBJECT_FORM: Readonly<Record<string, readonly [host: string, scope: string]>> = {
  // The control plane's staff door for a rollback the scope's own wakes run.
  '/internal/facet-rollback/request': ['requestFacetRollbackLocal', 'requestFacetRollback'],
  '/internal/facet-rollback/withdraw': ['withdrawFacetRollbackLocal', 'withdrawFacetRollback'],
};

/**
 * The control plane's staff door for a second copy left in a scope's old object, on a script whose `SCOPE` is the
 * supervisor: the same, through the binding kept for this door alone.
 */
const ANSWERED_BY_AN_OLD_OBJECT: typeof ANSWERED_BY_THE_OBJECT_FORM = {
  '/internal/left-copy': ['leftCopyLocal', 'leftCopyRead'],
  '/internal/left-copy/empty': ['emptyLeftCopyLocal', 'emptyLeftCopy'],
};

/**
 * The routes that read one object of the whole deployment, which is no scope: with the host method each calls, the
 * name of that object and the method it is asked. The control plane's signed call names one tenant and one scope, and
 * a supervisor holds it against the pair it has pinned. This object has neither, so no hold can stand for the read.
 */
const ANSWERED_FOR_THE_DEPLOYMENT: Readonly<Record<string, readonly [host: string, stub: string, name: string, method: string]>> = {
  // The control plane's read of the rewind holds (#1819), before another class is bound as `SCOPE`.
  '/internal/switch-holds': ['switchHoldsLocal', 'switchHoldsStub', 'SWITCH_HOLDS_NAME', 'switchHoldsRead'],
};

/** How many registered routes are neither held nor named above. Lower it when a route is held. */
const UNHELD = 59;

/** Every route `mountPlatformSurface` registers, with the optional dependencies left out or all supplied. */
function internalRoutes(supplied = false): string[] {
  const app = new Hono<{ Bindings: { PLATFORM_SECRET: string } }>();
  const required = {
    platformSecret: (env: { PLATFORM_SECRET: string }) => env.PLATFORM_SECRET,
    hostFor: () => ({}) as unknown as VerticalScopeHost,
    roles: [],
    ownerRoleKey: 'admin',
  };
  // Every other dependency answers with a stub, so a registration made conditional on one is reached.
  // `connectors` stays unset: it must be what `defineConnectors` returns, and its routes register unconditionally.
  const everything = new Proxy(required, {
    get: (target, key) => (key in target ? target[key as keyof typeof target] : key === 'connectors' ? undefined : () => undefined),
    has: () => true,
  });
  mountPlatformSurface(app, (supplied ? everything : required) as never);
  return [...new Set(app.routes.map((r) => r.path).filter((p) => p.startsWith('/internal/') && !p.endsWith('*')))].sort();
}

describe('the control plane routes the supervisor holds', () => {
  const routes = internalRoutes(true);
  const held = new Set(Object.keys(PLATFORM_SIGNED_SCOPE_CALLS));
  const named = new Set([...Object.keys(ANSWERED_BY_THE_APP), ...Object.keys(ANSWERED_BY_THE_OBJECT_FORM), ...Object.keys(ANSWERED_BY_AN_OLD_OBJECT), ...Object.keys(ANSWERED_FOR_THE_DEPLOYMENT)]);

  it('holds or names every route, and counts the rest', () => {
    const rest = routes.filter((r) => !held.has(r) && !named.has(r));
    if (process.env.SHOW_UNHELD_ROUTES === '1') console.log(rest.join('\n'));
    const how = rest.length > UNHELD ? 'a route is new: hold it, or name it above with its caller' : `lower UNHELD to ${rest.length}`;
    expect(rest.length, `${rest.length} routes are neither held nor named, the count says ${UNHELD}: ${how} (SHOW_UNHELD_ROUTES=1 lists them)`).toBe(UNHELD);
  });

  it('registers every route whether or not an optional dependency is supplied', () => {
    // A route registered only when a dependency is present would be counted by neither run alone.
    expect(internalRoutes(false)).toEqual(routes);
  });

  it("holds a staff read to exactly one method, a read that keeps no nonce: the call signs no statement, so a second would open it too", () => {
    expect(PLATFORM_SIGNED_SCOPE_CALLS['/internal/staff-read/:name']).toEqual(['introspectQueryIfHeldPlatform']);
    expect(Object.values(PLATFORM_READ_TWINS)).toContain('introspectQueryIfHeldPlatform');
  });

  it('names only routes that are registered, and holds none of those it names', () => {
    for (const r of [...held, ...named]) expect(routes, r).toContain(r);
    for (const r of named) expect(held.has(r), r).toBe(false);
  });

  it('serves every held route with the proof of the call, or the supervisor refuses all of it', () => {
    for (const r of held) {
      // From the route's registration to the next one: the route's own block.
      const at = [...(source as string).replaceAll('`${STAFF_READ_PATH}:name`', "'/internal/staff-read/:name'").matchAll(new RegExp(`app\\.(?:get|post)\\('${r.replace(/[/-]/g, '\\$&')}', async \\(c\\) =>([\\s\\S]*?)(?=\\n  app\\.|\\n  //)`, 'g'))];
      expect(at.length, r).toBeGreaterThan(0);
      for (const m of at) expect(m[0], r).toContain('signedHostFor(c)');
    }
  });

  /** A method's body: from its signature to the first line that closes it at the same indent. */
  const bodyOf = (text: string, indent: string, name: string) =>
    text.match(new RegExp(`\\n${indent}(?:async )?${name}\\([^\\n]*\\{\\n([\\s\\S]*?)\\n${indent}\\}`))?.[1] ?? '';

  it('reaches only an old object from a route it names as answered there', () => {
    for (const [route, [host, scope]] of Object.entries(ANSWERED_BY_AN_OLD_OBJECT)) {
      const block = (source as string).split(/\n  app\.(?=get|post)/).find((b) => /^(?:get|post)\('/.test(b) && b.includes(`'${route}',`)) ?? '';
      expect([...block.matchAll(/\bhost\.(\w+)\(/g)].map((m) => m[1]), route).toEqual([host]);
      const asked = [...bodyOf(hostSource as string, '  ', host).matchAll(/this\.(\w+)\([^)]*\)(?:\.(\w+)\()?/g)].map((m) => m[2] ?? m[1]);
      expect(asked, host).toEqual(host === 'emptyLeftCopyLocal' ? [scope, 'leftCopyLocal'] : [scope]);
      expect(bodyOf(scopeSource as string, '    ', scope).trim().split('\n')[0], scope).toBe(`this.assertObjectForm('${scope}');`);
    }
  });

  it('reaches only the object form from a route it names as answered there', () => {
    for (const [route, [host, scope]] of Object.entries(ANSWERED_BY_THE_OBJECT_FORM)) {
      const block = (source as string).split(/\n  app\.(?=get|post)/).find((b) => b.startsWith(`post('${route}'`)) ?? '';
      expect(block, route).toContain(`facetMoveHost(c.env, '${host}')`);
      expect(bodyOf(hostSource as string, '  ', host).trim(), host).toMatch(new RegExp(`^return this\\.objectFormStub\\(scopeId\\)\\.${scope}\\([^;]*;$`));
      expect(bodyOf(scopeSource as string, '    ', scope).trim().split('\n')[0], scope).toBe(`this.assertObjectForm('${scope}');`);
    }
  });

  it('reaches only the one object of the deployment from a route it names as answered there, and only to read it', () => {
    for (const [route, [host, stub, name, method]] of Object.entries(ANSWERED_FOR_THE_DEPLOYMENT)) {
      const block = (source as string).split(/\n  app\.(?=get|post)/).find((b) => b.startsWith(`get('${route}'`)) ?? '';
      expect([...block.matchAll(/\bhost\.(\w+)(?:!|\?\.)?\(/g)].map((m) => m[1]), route).toEqual([host]);
      const body = (at: string) => (hostSource as string).split(`${at}(`).find((_, i, all) => i > 0 && /(?:async|private) $/.test(`${all[i - 1]!.slice(-8)}`))?.split('\n  }')[0] ?? '';
      expect(body(host), host).toMatch(new RegExp(`\\{\\n    return this\\.${stub}\\(\\)\\.${method}\\(\\);$`));
      expect(body(stub), stub).toContain(`idFromName(${name})`);
    }
  });

  it("asks the plain host for none of the host methods that reach a twin's plain name", () => {
    // With the relay on a plain name that has a twin is refused to every caller, so a route that reaches one of these
    // methods through `deps.hostFor` (rather than the host made for the call) fails on a supervised scope. The methods
    // are read off the host: each one whose body asks a stub for a twin's plain name.
    const methods = new Set<string>();
    for (const plain of Object.keys(PLATFORM_READ_TWINS)) {
      // `readSubject` is an optional call on the stub (an older scope class lacks it), so its call reads `.readSubject?.(`.
      const at = (hostSource as string).search(new RegExp(`\\.${plain}(?:\\?\\.)?\\(`));
      expect(at, plain).toBeGreaterThan(-1);
      const before = (hostSource as string).slice(0, at);
      const owner = [...before.matchAll(/\n  async (\w+)\(/g)].at(-1)?.[1];
      expect(owner, plain).toBeDefined();
      methods.add(owner!);
    }
    expect(methods.size).toBeGreaterThan(10);
    const blocks = (source as string).split(/\n  app\.(?=get|post)/);
    for (const block of blocks) {
      if (!block.includes('deps.hostFor(')) continue;
      for (const method of methods) expect(block.includes(`.${method}(`), `${block.slice(0, 60)} … ${method}`).toBe(false);
    }
  });

  it("reaches no host from a route it names as the app's own", async () => {
    // The named routes are answered by hooks the app supplies, each ending in the app's own directory and in no scope method. Mounted over a host that throws when
    // touched, each still answers: nothing in the route's own code reaches a scope.
    const touched: string[] = [];
    const host = new Proxy({}, { get: (_t, key) => { touched.push(String(key)); throw new Error(`host touched: ${String(key)}`); } });
    const app = new Hono<{ Bindings: { PLATFORM_SECRET: string } }>();
    mountPlatformSurface(app, {
      platformSecret: (env) => env.PLATFORM_SECRET,
      hostFor: () => host as VerticalScopeHost,
      roles: [],
      ownerRoleKey: 'admin',
      onConfigure: async () => undefined,
      onReadPreviewConfig: async () => ({}),
      ownerSeat: async () => ({ state: 'unknown', owner: null, firstSignIn: null, claimLink: null }),
      loginsOf: async () => [],
    });
    const ref = { tenantId: ulid(), scopeId: ulid() };
    const call = (path: string, body?: unknown) =>
      app.request(path + (body === undefined ? `?tenantId=${ref.tenantId}&scopeId=${ref.scopeId}` : ''), {
        method: body === undefined ? 'GET' : 'POST',
        headers: { [PLATFORM_SECRET_HEADER]: 's', 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }, { PLATFORM_SECRET: 's' });
    const answers = await Promise.all([
      call('/internal/configure', { ...ref, entries: [{ key: 'k', value: 'v' }] }),
      call('/internal/preview-config', { ...ref, keys: ['k'] }),
      call('/internal/owner-seat'),
      call('/internal/people/logins', { ...ref, principal: ulid() }),
    ]);
    expect(await Promise.all(answers.map(async (a) => a.status === 200 ? 200 : await a.text()))).toEqual([200, 200, 200, 200]);
    expect(touched).toEqual([]);
  });

  it('has no caller of a held read by its plain name but the one host method that serves its route', () => {
    // The plain name is refused to everyone once the relay is on, so a second caller (the host admin's
    // reads, say) would break with the switch. Each is called from one place in the host: the `…Local` read.
    for (const plain of Object.keys(PLATFORM_READ_TWINS)) {
      const calls = [...(hostSource as string).matchAll(new RegExp(`\\.${plain}(?:\\?\\.)?\\(`, 'g'))].length;
      expect(calls, plain).toBe(plain === 'introspectQueryIfHeld' ? 2 : 1);
    }
  });
});
