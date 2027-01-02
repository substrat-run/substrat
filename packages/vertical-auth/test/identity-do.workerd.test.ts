import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { fileURLToPath, URL } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { RUNTIME_BASELINE } from '@substrat-run/contracts';
import { ERASED_LOGIN_DDL } from '../src/people.js';

const src = (file: string) => JSON.stringify(fileURLToPath(new URL(`../src/${file}`, import.meta.url)));

/**
 * A worker over the identity DO: `/` reads the empty owner seat, `/stores` drives the people
 * and refresh stores a hosted plugin and master build over the stub (#3161), through real RPC,
 * and `/sweep` plants refresh rows of an expired session (the subclass writes the timestamp a
 * week-old sign-in would have) and signs in once more (#3179).
 */
const source = `
  import { IdentityDO } from ${src('identity-do.ts')};
  import { identityPeopleStore } from ${src('people.ts')};
  import { identityRefreshStore } from ${src('session-refresh.ts')};
  import { identityEndedSessions } from ${src('ended-sessions.ts')};
  import { EndedSessionsDO, deploymentEndedSessions } from ${src('ended-sessions-do.ts')};
  export { EndedSessionsDO };
  export class PlantingIdentityDO extends IdentityDO {
    run(query, ...params) {
      try { return [...this.ctx.storage.sql.exec(query, ...params)]; } catch (e) { return 'refused: ' + e.message; }
    }
    plantRefresh(sid, sub, updatedAt) {
      this.ctx.storage.sql.exec('INSERT INTO session_refresh (sid, sub, refresh_token, updated_at) VALUES (?, ?, ?, ?)', sid, sub, 'rt-' + sid, updatedAt);
    }
  }
  export default {
    async fetch(request, env) {
      const stub = env.IDENTITY.get(env.IDENTITY.idFromName('tenant-a'));
      const path = new URL(request.url).pathname;
      if (path === '/sweep') {
        const sweep = env.IDENTITY.get(env.IDENTITY.idFromName('tenant-sweep'));
        const day = 24 * 60 * 60 * 1000;
        await sweep.plantRefresh('sid-expired', 'ada', new Date(Date.now() - 8 * day).toISOString());
        await sweep.plantRefresh('sid-other-device', 'ada', new Date(Date.now() - 6 * day).toISOString());
        await sweep.putSessionRefresh('sid-new', { sub: 'ada', refreshToken: 'rt-new' });
        return Response.json({
          expired: await sweep.sessionRefresh('sid-expired'),
          otherDevice: await sweep.sessionRefresh('sid-other-device'),
          signedIn: await sweep.sessionRefresh('sid-new'),
        });
      }
      if (path === '/unbinding') {
        const directory = env.IDENTITY.get(env.IDENTITY.idFromName('tenant-unbinding'));
        const subs = ['ann', 'both', 'cached', 'bob'];
        for (const sub of subs) await directory.putSessionRefresh('sid-' + sub, { sub, refreshToken: 'rt' });
        const kept = async () => (await Promise.all(subs.map(async (sub) => ((await directory.sessionRefresh('sid-' + sub)) ? sub : null)))).filter(Boolean);
        await directory.bindPersona('scope-a', 'ann', 'P-ann');
        await directory.bindPersona('scope-a', 'both', 'P-ann');
        await directory.bindPersona('scope-b', 'both', 'P-x');
        await directory.bindPersona('scope-a', 'bob', 'P-bob');
        // A login no binding names, which only the copy of the master's answer still does.
        await directory.savePersonLogin('scope-a', 'cached', { principal: 'P-ann', status: 'active', expiresAt: '2027-01-01T00:00:00.000Z' });
        await directory.unbindPrincipal('scope-a', 'P-ann');
        const unboundPrincipal = await kept();
        await directory.forgetPerson('scope-a', 'P-ann');
        const forgotten = await kept();
        await directory.unbind('scope-a', 'bob');
        return Response.json({ unboundPrincipal, forgotten, unboundLogin: await kept() });
      }
      if (path === '/erased-login') {
        const loginsOf = async (d) => (await d.run('SELECT scope_id, sub, principal FROM identity ORDER BY scope_id, sub')).map((r) => [r.scope_id, r.sub, r.principal].join(' '));
        // A store from before the refusal, holding a login written after its person's erasure.
        const old = env.IDENTITY.get(env.IDENTITY.idFromName('tenant-erased-login-old'));
        const dropped = [await old.run('DROP TRIGGER identity_person_erased'), await old.run('DROP TRIGGER identity_person_erased_moved')];
        await old.markPersonErased('a', 'P-late');
        await old.bindPersona('a', 'late', 'P-late');
        for (const stmt of ${JSON.stringify(ERASED_LOGIN_DDL)}) await old.run(stmt);
        const late = await loginsOf(old);
        await old.unbindPrincipal('a', 'P-late');
        const lateGone = await loginsOf(old);

        // Nothing below makes the triggers: they are the ones the directory made when it started.
        const d = env.IDENTITY.get(env.IDENTITY.idFromName('tenant-erased-login'));
        // Each way a login is bound, in a scope of its own: for a person erased there, and for one who is not.
        const invite = (s) => d.createInvite(s, 'P', 'r', null, 'h-' + s, 'cap');
        const ways = {
          resolvePrincipal: [(s) => d.setPendingOwner(s, 'P'), (s) => d.resolvePrincipal(s, 'sub')],
          claimOwnerByAddress: [(s) => d.setPendingOwner(s, 'P', undefined, 'p@example.test'), (s) => d.claimOwnerByAddress(s, 'sub', 'p@example.test')],
          claimOwnerByCapability: [
            async (s) => { await d.setPendingOwner(s, 'P'); await d.recordOwnerClaim(s, 'P', { capabilityId: 'cap', tokenHash: 'h', expiresAt: Number.MAX_SAFE_INTEGER }); },
            (s) => d.claimOwnerByCapability(s, 'sub', 'cap', 'P'),
          ],
          claimInvite: [
            (s) => d.run("INSERT INTO invite (token_hash, scope_id, principal, role_key, claimed) VALUES (?, ?, 'P', 'r', 0)", 'h-' + s, s),
            (s) => d.claimInvite(s, 'sub', 'h-' + s),
          ],
          claimInviteByCapability: [invite, (s) => d.claimInviteByCapability(s, 'sub', 'cap', 'P')],
          admitInvite: [invite, (s) => d.admitInvite(s, 'sub', 'cap', 'P')],
          bindPersona: [() => undefined, async (s) => ((await d.bindPersona(s, 'sub', 'P')) ? d.boundPrincipal(s, 'sub') : null)],
        };
        const bound = {};
        for (const [way, [prepare, bind]] of Object.entries(ways)) {
          // Marked first: erasing closes a seat that waited before it.
          await d.markPersonErased(way + '-erased', 'P');
          await prepare(way + '-erased');
          await prepare(way);
          bound[way] = { erased: [await bind(way + '-erased'), await d.boundPrincipal(way + '-erased', 'sub')], other: [await bind(way), await d.boundPrincipal(way, 'sub')] };
        }
        const open = await d.needsSetup('resolvePrincipal-erased');
        await d.run('DELETE FROM identity');

        await d.bindPersona('a', 'bea', 'P-bea');
        await d.bindPersona('b', 'ann', 'P-ann');
        await d.bindPersona('parent', 'sib', 'P-sib');
        await d.markPersonErased('a', 'P-ann');
        await d.markPersonErased('child', 'P-sib');
        const raw = [];
        for (const verb of ['INSERT', 'INSERT OR IGNORE', 'INSERT OR REPLACE']) raw.push(await d.run(verb + " INTO identity (scope_id, sub, principal) VALUES ('a', 'ann', 'P-ann')"));
        raw.push(await d.run("UPDATE identity SET principal = 'P-ann' WHERE scope_id = 'a' AND sub = 'bea'"), await d.run("UPDATE identity SET scope_id = 'a' WHERE scope_id = 'b'"));
        const renamed = await d.run("UPDATE identity SET principal = 'P-bea2' WHERE scope_id = 'a' AND sub = 'bea'");
        await d.setPendingOwner('child', 'P-sib', 'parent');
        const childSeat = await d.ownerSeat('child');
        await d.setPendingOwner('child2', 'P-sib', 'parent');
        return Response.json({ dropped, late, lateGone, bound, open, raw, renamed, childSeat: [childSeat.state, childSeat.firstSignIn?.open], logins: await loginsOf(d) });
      }
      if (path === '/erased-seat') {
        const d = env.IDENTITY.get(env.IDENTITY.idFromName('tenant-erased-seat'));
        const seat = async (s) => {
          const [row] = await d.run('SELECT (SELECT COUNT(*) FROM owner_claim_capability WHERE scope_id = ?) AS links, (SELECT email FROM owner_address WHERE scope_id = ?) AS address', s, s);
          const now = await d.ownerSeat(s);
          return [now.state, now.owner, row.links, row.address];
        };
        const waiting = async (s) => {
          await d.setPendingOwner(s, 'P', undefined, 'p@example.test');
          await d.recordOwnerClaim(s, 'P', { capabilityId: 'cap-' + s, tokenHash: 'h', expiresAt: 9e12 });
        };
        for (const s of ['s', 'other']) await waiting(s);
        await d.markPersonErased('s', 'P-somebody');
        const before = await seat('s');
        await d.markPersonErased('s', 'P');
        await d.markPersonErased('s', 'P');
        const after = await seat('s');
        const stranger = [await d.resolvePrincipal('s', 'x'), await d.claimOwnerByAddress('s', 'x', 'p@example.test')];
        await d.bindPersona('s', 'new', 'P-new');
        return Response.json({ before, after, other: await seat('other'), stranger, handed: (await d.transferOwner('s', 'P', 'P-new', true)).outcome });
      }
      if (path === '/sign-up-rate') {
        // #2773: over real RPC, in the object's own memory: two of two admitted, the third refused, another
        // scope of the same tenant admitted, and a limit of 0 refused.
        const directory = env.IDENTITY.get(env.IDENTITY.idFromName('tenant-rate'));
        return Response.json({
          scopeA: [await directory.takeSignUp('scope-a', 2), await directory.takeSignUp('scope-a', 2), await directory.takeSignUp('scope-a', 2)],
          scopeB: await directory.takeSignUp('scope-b', 2),
          zero: await directory.takeSignUp('scope-c', 0),
        });
      }
      if (path === '/config') {
        const directory = env.IDENTITY.get(env.IDENTITY.idFromName('tenant-config'));
        await directory.setScopeConfig('scope-a', [{ key: 'SMTP_PASSWORD', value: 'v' }, { key: 'THEME', value: 'v' }, { key: 'substrat:auth', value: 'v' }]);
        await directory.setScopeConfig('scope-b', [{ key: 'SMTP_PASSWORD', value: 'v' }]);
        await directory.removeScopeConfig('scope-a', ['SMTP_PASSWORD', 'substrat:auth', 'MISSING']);
        return Response.json({
          a: Object.keys(await directory.getScopeConfig('scope-a')).sort(),
          b: Object.keys(await directory.getScopeConfig('scope-b')),
        });
      }
      if (path === '/logout') {
        const directory = env.IDENTITY.get(env.IDENTITY.idFromName('tenant-logout'));
        const ann = { sub: 'ann', issuedAt: '2026-12-01T00:00:10.000Z', issuerSid: 's-1' };
        const other = { ...ann, issuerSid: 's-2' };
        const before = (await directory.authWiring('scope-a', ann)).endedBy;
        await identityEndedSessions(directory).record({ issuer: 'https://issuer.test', sub: 'ann', sid: 's-1', issuedAt: '2026-12-01T00:00:50.000Z' });
        return Response.json({
          before,
          wired: (await directory.authWiring('scope-a', ann)).endedBy,
          otherScope: (await directory.authWiring('scope-b', ann)).endedBy,
          asked: await identityEndedSessions(directory).endedBy(ann),
          otherSession: await identityEndedSessions(directory).endedBy(other),
          noSession: (await directory.authWiring('scope-a')).endedBy,
        });
      }
      if (path === '/deployment-logout') {
        const ann = { sub: 'ann', issuedAt: '2026-12-01T00:00:10.000Z', issuerSid: 's-1' };
        const before = await deploymentEndedSessions(env.ENDED).endedBy(ann);
        await deploymentEndedSessions(env.ENDED).record({ issuer: 'https://issuer.test', sid: 's-1', issuedAt: '2026-12-01T00:00:50.000Z' });
        return Response.json({
          before,
          after: await deploymentEndedSessions(env.ENDED).endedBy(ann),
          otherSession: await deploymentEndedSessions(env.ENDED).endedBy({ ...ann, issuerSid: 's-2' }),
        });
      }
      if (path === '/forget') {
        // K-63 (#3624): the master erased Björn. His two logins, his seat and the platform's copy of
        // his name and address in scope-a go; his login and name in scope-b, and Ada's in scope-a, stay. A second
        // call removes nothing.
        const people = identityPeopleStore(env.IDENTITY.get(env.IDENTITY.idFromName('tenant-forget')));
        const bjorn = '01JZ0000000000000000BJ0RN0';
        const copy = (principal) => ({ principal, status: 'active', expiresAt: '2026-11-15T10:00:00.000Z' });
        await people.saveLogin('scope-a', 'bjorn', copy(bjorn));
        await people.saveLogin('scope-a', 'bjorn-work', copy(bjorn));
        await people.saveLogin('scope-a', 'ada', copy('01JZ00000000000000000ADA00'));
        await people.saveLogin('scope-b', 'bjorn', copy(bjorn));
        await people.saveSeated('scope-a', bjorn, ['writer']);
        await people.saveProfile('scope-a', bjorn, { name: 'Björn', email: 'bjorn@example.com' });
        await people.saveProfile('scope-b', bjorn, { name: 'Björn', email: 'bjorn@example.com' });
        const before = await people.isErased('scope-a', bjorn);
        await people.markErased('scope-a', bjorn);
        await people.markErased('scope-a', bjorn);
        const removed = await people.forget('scope-a', bjorn);
        return Response.json({
          erased: [before, await people.isErased('scope-a', bjorn), await people.isErased('scope-b', bjorn)],
          removed,
          again: await people.forget('scope-a', bjorn),
          gone: [
            await people.login('scope-a', 'bjorn'),
            await people.login('scope-a', 'bjorn-work'),
            await people.seated('scope-a', bjorn),
            await people.profile('scope-a', bjorn),
          ],
          kept: [
            (await people.login('scope-a', 'ada'))?.principal,
            (await people.login('scope-b', 'bjorn'))?.principal,
            await people.profile('scope-b', bjorn),
          ],
        });
      }
      if (path !== '/stores') return Response.json({ owner: await stub.getOwnerOfRecord('scope-a') });
      const people = identityPeopleStore(stub);
      const copy = { principal: '01JZ0000000000000000BJ0RN0', status: 'active', expiresAt: '2026-11-15T10:00:00.000Z' };
      await people.saveLogin('scope-a', 'bjorn', copy);
      await people.saveSeated('scope-a', copy.principal, ['writer']);
      const refresh = identityRefreshStore(stub);
      await refresh.put('sid-1', { sub: 'ada', refreshToken: 'rt-1' });
      await refresh.put('sid-1', { sub: 'ada', refreshToken: 'rt-2' }, { renews: true });
      const kept = await refresh.get('sid-1');
      await refresh.delete('sid-1');
      await refresh.put('sid-1', { sub: 'ada', refreshToken: 'rt-3' }, { renews: true });
      return Response.json({
        login: await people.login('scope-a', 'bjorn'),
        otherScope: await people.login('scope-b', 'bjorn'),
        seated: await people.seated('scope-a', copy.principal),
        kept,
        afterDelete: await refresh.get('sid-1'),
      });
    },
  };
`;

let runtime: Miniflare;
beforeAll(async () => {
  const result = await build({
    stdin: { contents: source, resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'ts' },
    bundle: true,
    platform: 'neutral',
    format: 'esm',
    conditions: ['workerd', 'worker', 'browser'],
    mainFields: ['module', 'main'],
    external: ['cloudflare:*'],
    write: false,
  });
  runtime = new Miniflare({
    modules: [{ type: 'ESModule', path: 'worker.js', contents: result.outputFiles[0]!.text }],
    compatibilityDate: RUNTIME_BASELINE,
    compatibilityFlags: [],
    durableObjects: {
      IDENTITY: { className: 'PlantingIdentityDO', useSQLite: true },
      ENDED: { className: 'EndedSessionsDO', useSQLite: true },
    },
  });
});
afterAll(async () => {
  await runtime?.dispose();
});

/** The OIDC-only identity directory must boot in real workerd without Node compatibility. */
it('boots IdentityDO and reads its empty owner seat on a flagless Worker', async () => {
  const response = await runtime.dispatchFetch('https://acme.example/');
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toEqual({ owner: null });
});

it('keeps a plugin\'s person copies and a master\'s session refresh tokens, over the stub', async () => {
  const response = await runtime.dispatchFetch('https://acme.example/stores');
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toEqual({
    login: { principal: '01JZ0000000000000000BJ0RN0', status: 'active', expiresAt: '2026-11-15T10:00:00.000Z' },
    otherScope: null,
    seated: ['writer'],
    kept: { sub: 'ada', refreshToken: 'rt-2' },
    afterDelete: null,
  });
});

it("sweeps an expired session's refresh token when someone signs in, and keeps the same person's other device", async () => {
  const response = await runtime.dispatchFetch('https://acme.example/sweep');
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toEqual({
    expired: null,
    otherDevice: { sub: 'ada', refreshToken: 'rt-sid-other-device' },
    signedIn: { sub: 'ada', refreshToken: 'rt-new' },
  });
});

it("forgets a person the master erased in one scope, over the stub, and nothing else (K-63)", async () => {
  const response = await runtime.dispatchFetch('https://acme.example/forget');
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toEqual({
    erased: [false, true, false],
    removed: { logins: 2, seats: 1, profiles: 1 },
    again: { logins: 0, seats: 0, profiles: 0 },
    gone: [null, null, [], null],
    kept: ['01JZ00000000000000000ADA00', '01JZ0000000000000000BJ0RN0', { name: 'Björn', email: 'bjorn@example.com' }],
  });
});

it("removes a delivered setting from one scope's config, never a substrat: entry, over the stub", async () => {
  const response = await runtime.dispatchFetch('https://acme.example/config');
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toEqual({ a: ['THEME', 'substrat:auth'], b: ['SMTP_PASSWORD'] });
});

it('records a logout for the whole tenant, and answers it with the wiring', async () => {
  const response = await runtime.dispatchFetch('https://acme.example/logout');
  expect(response.status, await response.clone().text()).toBe(200);
  const ended = ['https://issuer.test'];
  expect(await response.json()).toEqual({ before: [], wired: ended, otherScope: ended, asked: ended, otherSession: [], noSession: [] });
});

it('keeps what an issuer ended for a whole deployment in EndedSessionsDO, over real RPC', async () => {
  const response = await runtime.dispatchFetch('https://acme.example/deployment-logout');
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toEqual({ before: [], after: ['https://issuer.test'], otherSession: [] });
});

it("takes an open sign-up's per-minute admissions in the object's memory, per scope, and none for a limit of 0 (#2773)", async () => {
  const response = await runtime.dispatchFetch('https://acme.example/sign-up-rate');
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toEqual({ scopeA: [true, true, false], scopeB: true, zero: false });
});

it('keeps a refresh token only while its login is bound somewhere in the directory', async () => {
  const res = await runtime.dispatchFetch('https://acme.example/unbinding');
  expect(await res.json()).toEqual({
    // `both` is still bound in another scope. `cached` was never bound here, so the copy's removal finds it.
    unboundPrincipal: ['both', 'cached', 'bob'],
    forgotten: ['both', 'bob'],
    unboundLogin: ['both'],
  });
});

it("closes an erased owner's unclaimed seat with the mark, leaves every other seat waiting, and lets the seat be handed on", async () => {
  const waiting = ['unclaimed', 'P', 1, 'p@example.test'];
  expect(await (await runtime.dispatchFetch('http://x/erased-seat')).json()).toEqual({
    before: waiting, after: ['claimed', 'P', 0, null], other: waiting, stranger: [null, null], handed: 'transferred',
  });
});

it('binds no login to a person erased in the scope, whichever way it is written, and leaves everyone else alone', async () => {
  const answer = (await (await runtime.dispatchFetch('http://x/erased-login')).json()) as { raw: string[] };
  const ways = ['resolvePrincipal', 'claimOwnerByAddress', 'claimOwnerByCapability', 'claimInvite', 'claimInviteByCapability', 'admitInvite', 'bindPersona'];
  expect(answer).toMatchObject({
    dropped: [[], []],
    // A login that was already there stays until the person is unbound, as an erasure asked again does.
    late: ['a late P-late'],
    lateGone: [],
    bound: Object.fromEntries(ways.map((way) => [way, { erased: [null, null], other: ['P', 'P'] }])),
    open: true,
    renamed: [],
    // The child scope's seat is recorded, held by nobody, and no first sign-in can take it.
    childSeat: ['unclaimed', false],
    logins: ['a bea P-bea2', 'b ann P-ann', 'child2 sib P-sib', 'parent sib P-sib'],
  });
  expect(answer.raw).toEqual(Array(5).fill(expect.stringMatching(/^refused: .*person-erased-here/)));
});
