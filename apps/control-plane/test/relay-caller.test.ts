import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { migrationDigestOf, platformActorId, principalId, scopeId, SOCIAL_RELAY_SELF_PATH, SOCIAL_RELAY_SELF_PROVEN_HEADER, tenantId, type ScopeId } from '@substrat-run/contracts';
import { deploymentCredentialDigest, mintDeploymentCredential } from '@substrat-run/contracts/wire-auth';
import { previewScopeSlug, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { ENVIRONMENT_PLATFORM_MAIL_REFUSAL } from '@substrat-run/control-plane-api';
import { PREVIEW_EMAIL_REFUSAL } from '../src/constants.js';
import { ENVIRONMENT_RELAY_MAIL_CALLER_REFUSAL } from '../src/environment-relay-mail.js';
import worker, { RelayGateway } from '../src/worker.js';
import { legacyWithholdOf, ownValuesHolderAt, platformCallRefusalFor, relayCallerCoverageOf, type DeploymentValues, type RelayRoute } from '../src/relay-caller.js';
import { upCallLineOf } from '../src/up-call-line.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * The relay holds a vertical to its own scope once the platform can say who is calling.
 *
 * The relay's platform check says a platform script is calling, not which vertical, so the
 * (tenant, scope) in a relay body was the caller's claim. The
 * egress worker now reaches the relay through `RelayGateway` with the caller the router
 * dispatched; these drive that entrypoint and the worker's real routes against the real
 * directory, with a recording `send_email` binding so "nothing was sent" is observed.
 *
 * Two tenants, each with an install of an email-sending vertical: everything below is about
 * whether A's script can act in B's scope.
 */
// A relay route is named by its own constant: a path that is no relay route does not type as one,
// so a handler cannot hand the caller check or the lines a name the setting cannot hold.
const relayRoutes: readonly RelayRoute[] = [
  '/internal/drain-scope',
  '/internal/connections/upload/start',
  // @ts-expect-error -- not a relay route
  '/internal/connections/upload/elsewhere',
  // @ts-expect-error -- not a relay route
  '/internal/%65mail/send',
];
void relayRoutes;

describe('the relay holds a proven caller to its own scope', () => {
  const SECRET = 'relay-caller-test-secret';
  const staff = platformActorId.parse(ulid());
  const admin = principalId.parse(ulid());
  const tA = tenantId.parse(ulid());
  const tB = tenantId.parse(ulid());
  const vertical = `relay-caller-${tA.slice(-8).toLowerCase()}`;
  const otherVertical = `relay-other-${tA.slice(-8).toLowerCase()}`;
  const PROVIDER = 'relay-caller-test-provider'; // no probe registered, so nothing leaves for a provider
  let sA: ScopeId;
  let sB: ScopeId;
  let sibling: ScopeId; // A's second scope of the same vertical, as `x-site` selects it
  let archived: ScopeId; // A's scope of the same vertical, archived
  let foreign: ScopeId; // A's scope of another vertical
  let staging: ScopeId; // A's named environment `staging`, given connections of its own (#3530 step 6)
  let unnamed: ScopeId; // A's preview that no environment names
  const sent: unknown[] = [];

  const testEnv = (over: Record<string, unknown> = {}) =>
    ({
      ...env,
      PLATFORM_SECRET: SECRET,
      EMAIL: { send: async (m: unknown) => (sent.push(m), { delivered: [], queued: [], permanent_bounces: [] }) },
      // This suite judges who may call a relay route, not what a drain does. With the binding, a stored
      // connection and a drain prompt hand their scope to its drain object, which runs the drain from
      // its alarm after the call has answered: a run still going when the file ends, whose read of the
      // directory the pool then closes ("Closing rpc while resolve was pending"). Without it the
      // drain runs inline, which is the path a deployment with no drain object takes, and the call waits for it.
      PLATFORM_DRAIN_KICK: undefined,
      ...over,
    }) as never;
  const request = (path: string, body: object, headers: Record<string, string> = {}) =>
    new Request(`https://cp.test${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-substrat-platform': SECRET, ...headers },
      body: JSON.stringify(body),
    });
  const callerHeader = (t: string, s: string) => ({
    'x-substrat-relay-caller': JSON.stringify({ vertical, tenantId: t, scopeId: s }),
  });
  /** Through the gateway, as the egress worker sends it: the caller is the dispatched one. */
  const viaGateway = async (path: string, body: object, caller: Record<string, string>, over = {}) => {
    const ctx = createExecutionContext();
    const res = await new RelayGateway(ctx, testEnv(over)).fetch(request(path, body, caller));
    // What the route handed to `waitUntil` (a stored connection's follow-on work) is done before the test ends.
    await waitOnExecutionContext(ctx);
    return res;
  };
  /** Off the public origin, as anything else would send it. */
  const direct = async (path: string, body: object, headers: Record<string, string> = {}, over = {}) => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(request(path, body, headers), testEnv(over), ctx);
    await waitOnExecutionContext(ctx);
    return res;
  };

  const hostFor = () =>
    new CloudflareScopeHost({
      scope: env.SCOPE,
      controlPlane: env.CONTROL_PLANE,
      secretBox: webCryptoSecretBox('sb1', Uint8Array.from(atob(env.SECRET_BOX_KEY!), (ch) => ch.charCodeAt(0))),
    });

  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
    const host = hostFor();
    await host.admin.registerVertical(staff, { slug: vertical, name: 'Relay caller', source: 'cli' });
    await host.admin.setVerticalEmailSender(staff, vertical, true);
    await host.admin.registerVertical(staff, { slug: otherVertical, name: 'Relay other', source: 'cli' });
    await host.admin.setVerticalEmailSender(staff, otherVertical, true);
    const scopeOf = async (t: typeof tA, v = vertical): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: v });
      await host.admin.activateScope(staff, t, s);
      return s;
    };
    const install = async (t: typeof tA): Promise<ScopeId> => {
      await host.admin.createTenant(staff, { id: t, slug: `rc-${t.toLowerCase()}`, name: 'Relay caller' });
      return scopeOf(t);
    };
    sA = await install(tA);
    sB = await install(tB);
    sibling = await scopeOf(tA);
    archived = await scopeOf(tA);
    await host.admin.archiveScope(staff, tA, archived);
    foreign = await scopeOf(tA, otherVertical);
    const previewOf = async (name: string): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, {
        tenantId: tA, scopeId: s, vertical, kind: 'preview', slug: previewScopeSlug(vertical, name), forkedFrom: sA, forkedAt: new Date().toISOString(),
      });
      await host.admin.activateScope(staff, tA, s);
      return s;
    };
    staging = await previewOf('staging');
    await host.admin.defineEnvironment(staff, { tenantId: tA, vertical, name: 'staging' });
    await host.admin.setEnvironmentEffects(staff, { tenantId: tA, vertical, name: 'staging' }, 'own-connections');
    unnamed = await previewOf('pr-17');
  });

  const mail = (t: string, s: string) => ({ tenantId: t, scopeId: s, to: 'someone@example.com', subject: 'Hi', html: '<p>hi</p>', text: 'hi' });

  describe('the email relay', () => {
    it('a proven caller sends for its own scope', async () => {
      const before = sent.length;
      const res = await viaGateway('/internal/email/send', mail(tA, sA), callerHeader(tA, sA));
      expect(res.status).toBe(200);
      expect(sent).toHaveLength(before + 1);
    });

    it("a proven caller naming another tenant's scope is refused, and nothing is sent", async () => {
      const before = sent.length;
      const res = await viaGateway('/internal/email/send', mail(tB, sB), callerHeader(tA, sA));
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: `relay refused: '${vertical}' may only act for its own scope`, detail: `relay refused: '${vertical}' may only act for its own scope` });
      expect(sent).toHaveLength(before);
    });

    it('the caller header carries no authority off the public origin', async () => {
      // Claiming B's scope in the header changes nothing: the public fetch never reads it.
      // With the switch on, that makes the call unproven, and it is refused like any other.
      const before = sent.length;
      const res = await direct('/internal/email/send', mail(tB, sB), callerHeader(tB, sB), { RELAY_REQUIRE_CALLER: 'true' });
      expect(res.status).toBe(403);
      expect(sent).toHaveLength(before);
    });

    it('an unproven call still sends while the switch is off — the Durable Object path has no caller yet', async () => {
      const before = sent.length;
      const res = await direct('/internal/email/send', mail(tB, sB));
      expect(res.status).toBe(200);
      expect(sent).toHaveLength(before + 1);
    });

    it('with the switch on, a proven caller still sends', async () => {
      const res = await viaGateway('/internal/email/send', mail(tA, sA), callerHeader(tA, sA), { RELAY_REQUIRE_CALLER: 'true' });
      expect(res.status).toBe(200);
    });

    it('a gateway call with no readable caller is a 400, never an unproven pass', async () => {
      const before = sent.length;
      const missing = await viaGateway('/internal/email/send', mail(tA, sA), {});
      const garbled = await viaGateway('/internal/email/send', mail(tA, sA), { 'x-substrat-relay-caller': '{not json' });
      expect([missing.status, garbled.status]).toEqual([400, 400]);
      expect(sent).toHaveLength(before);
    });
  });

  describe('RELAY_REQUIRE_CALLER names routes one by one, by the path the up-call line writes', () => {
    const UNPROVEN = 'relay refused: this call carries no proven caller (it must come from a dispatched app)';
    const LISTED = { RELAY_REQUIRE_CALLER: '/internal/email/send, /internal/connections/connect-links/list' };
    const upsert = (provider: string) => ({ tenantId: tA, scopeId: sA, provider, secret: { apiToken: 'T' }, grants: [], createdBy: admin });
    const drain = () => ({ tenantId: tA, scopeId: sA });

    it.each([
      ['/internal/email/send', () => mail(tA, sA)],
      ['/internal/connections/connect-links/list', () => ({ tenantId: tA, scopeId: sA, linkIds: [ulid()] })],
    ])('a listed route (%s) refuses an unproven call, and admits a proven one', async (path, body) => {
      const before = sent.length;
      const unproven = await direct(path, body(), {}, LISTED);
      expect(unproven.status).toBe(403);
      expect(await unproven.json()).toMatchObject({ detail: UNPROVEN });
      expect(sent).toHaveLength(before);
      const proven = await viaGateway(path, body(), callerHeader(tA, sA), LISTED);
      expect(proven.status).toBe(200);
    });

    // What the value meant before lists, read by the email relay: exactly 'true' is on, anything else off.
    it.each([
      [undefined, 200],
      ['', 200],
      ['false', 200],
      ['0', 200],
      ['1', 200],
      ['on', 200],
      ['TRUE', 200],
      [' true', 200],
      ['true\n', 200],
      ['true', 403],
    ])('RELAY_REQUIRE_CALLER=%j holds an unproven email relay call as it did before lists (%i)', async (value, status) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const res = await direct('/internal/email/send', mail(tA, sA), {}, { RELAY_REQUIRE_CALLER: value });
        expect(res.status).toBe(status);
      } finally {
        warn.mockRestore();
      }
    });

    it('a route the list does not name takes an unproven call as before, the drain prompt included', async () => {
      const stored = await direct('/internal/connections/upsert', upsert('relay-caller-unlisted'), {}, LISTED);
      expect(stored.status).toBe(200);
      const drained = await direct('/internal/drain-scope', drain(), {}, LISTED);
      expect(drained.status).toBe(200);
    });

    it("'true' still holds every route that checks its caller, and leaves the drain prompt as it was", async () => {
      const refused = await direct('/internal/connections/upsert', upsert('relay-caller-all'), {}, { RELAY_REQUIRE_CALLER: 'true' });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ detail: UNPROVEN });
      expect(await hostFor().admin.openConnection(tA, vertical, 'relay-caller-all')).toBeUndefined();
      const drained = await direct('/internal/drain-scope', drain(), {}, { RELAY_REQUIRE_CALLER: 'true' });
      expect(drained.status).toBe(200);
    });

    it('the drain prompt checks its caller once the list names it', async () => {
      const named = { RELAY_REQUIRE_CALLER: '/internal/drain-scope' };
      const unproven = await direct('/internal/drain-scope', drain(), {}, named);
      expect(unproven.status).toBe(403);
      expect(await unproven.json()).toMatchObject({ detail: UNPROVEN });
      const other = await viaGateway('/internal/drain-scope', { tenantId: tB, scopeId: sB }, callerHeader(tA, sA), named);
      expect(other.status).toBe(403);
    });

    it.each([
      ['/internal/%65mail/send', () => mail(tA, sA)],
      ['/internal/connections/connect-links/%6Cist', () => ({ tenantId: tA, scopeId: sA, linkIds: [ulid()] })],
      ['/internal/connections/%75psert', () => upsert('relay-caller-encoded')],
      ['/internal/connections/upload/%73tart', () => ({ tenantId: tA, scopeId: sA })],
      ['/internal/drain-%73cope', () => drain()],
    ])('the setting is judged on the matched route: %s is refused like its plain spelling', async (path, body) => {
      const listed = {
        RELAY_REQUIRE_CALLER: '/internal/email/send,/internal/connections/connect-links/list,/internal/connections/upsert,/internal/connections/upload/start,/internal/drain-scope',
        SOURCE_ITEM_UPLOAD: 'on',
      };
      const before = sent.length;
      const res = await direct(path, body(), {}, listed);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ detail: UNPROVEN });
      expect(sent).toHaveLength(before);
      expect(await hostFor().admin.openConnection(tA, vertical, 'relay-caller-encoded')).toBeUndefined();
    });

    it('the up-call and relay-refused lines name the matched route, never the request\'s spelling', async () => {
      const lines: { substrat: string; path: string; family: string | null }[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((l: unknown) => {
        if (typeof l === 'string' && /^\{"substrat":"(up-call|relay-refused)"/.test(l)) lines.push(JSON.parse(l));
      });
      try {
        for (const env of [{}, LISTED]) {
          const ctx = createExecutionContext();
          await worker.fetch(request('/internal/%65mail/send', mail(tA, sA)), testEnv(env), ctx);
          await waitOnExecutionContext(ctx);
        }
      } finally {
        spy.mockRestore();
      }
      expect(lines.map((l) => [l.substrat, l.path, l.family])).toEqual([
        ['up-call', '/internal/email/send', 'email-relay'],
        ['up-call', '/internal/email/send', 'email-relay'],
        ['relay-refused', '/internal/email/send', 'email-relay'],
      ]);
    });

    it('an unknown name is warned about, and the names beside it still hold', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const before = sent.length;
        const res = await direct('/internal/email/send', mail(tA, sA), {}, { RELAY_REQUIRE_CALLER: 'connections/upsert,/internal/email/send' });
        expect(res.status).toBe(403);
        expect(sent).toHaveLength(before);
        const lines = warn.mock.calls.map(([line]) => JSON.parse(String(line)));
        expect(lines).toContainEqual({ substrat: 'relay-require-caller-unknown', unknown: 1, holding: ['/internal/email/send'] });
        expect(JSON.stringify(lines)).not.toContain('connections/upsert');
      } finally {
        warn.mockRestore();
      }
    });
  });

  describe('a sibling scope its own install serves (#2803)', () => {
    it('a proven caller sends for a same-vertical sibling of its tenant', async () => {
      const before = sent.length;
      const res = await viaGateway('/internal/email/send', mail(tA, sibling), callerHeader(tA, sA));
      expect(res.status).toBe(200);
      expect(sent).toHaveLength(before + 1);
    });

    it("a proven caller naming its tenant's scope of another vertical is refused", async () => {
      const before = sent.length;
      const res = await viaGateway('/internal/email/send', mail(tA, foreign), callerHeader(tA, sA));
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: `relay refused: '${vertical}' may only act for its own scope`, detail: `relay refused: '${vertical}' may only act for its own scope` });
      expect(sent).toHaveLength(before);
    });

    it('a proven caller naming an archived sibling is refused', async () => {
      const before = sent.length;
      const res = await viaGateway('/internal/email/send', mail(tA, archived), callerHeader(tA, sA));
      expect(res.status).toBe(403);
      expect(sent).toHaveLength(before);
    });

    it('a proven caller naming a same-vertical scope of another tenant is refused', async () => {
      // B's install runs the same vertical; the tenant alone refuses it.
      const before = sent.length;
      const res = await viaGateway('/internal/email/send', mail(tA, sB), callerHeader(tA, sA));
      const crossed = await viaGateway('/internal/email/send', mail(tB, sB), callerHeader(tA, sA));
      expect([res.status, crossed.status]).toEqual([403, 403]);
      expect(sent).toHaveLength(before);
    });

    it('a proven caller reaches the connection relays for a sibling', async () => {
      const res = await viaGateway(
        '/internal/connections/connect-links/list',
        { tenantId: tA, scopeId: sibling },
        callerHeader(tA, sA),
      );
      expect(res.status).not.toBe(403);
    });
  });

  describe("sending as a tenant's own address (#2098)", () => {
    const asTenant = (over: object = {}) => ({ ...mail(tA, sA), from: 'office@acme.example', ...over });

    it('is never available on the platform credential alone: an unproven caller is refused', async () => {
      const before = sent.length;
      const res = await direct('/internal/email/send', asTenant());
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toContain('proven caller');
      expect(sent).toHaveLength(before);
    });

    it('a proven caller naming an address no connection covers is refused, and the platform does not send it instead', async () => {
      const before = sent.length;
      const res = await viaGateway('/internal/email/send', asTenant(), callerHeader(tA, sA));
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toContain("'office@acme.example'");
      expect(sent).toHaveLength(before);
    });

    it("attachments without `from` are a 400 — the platform's own sender carries none", async () => {
      const before = sent.length;
      const res = await viaGateway(
        '/internal/email/send',
        { ...mail(tA, sA), attachments: [{ attachmentId: '01ATT' }] },
        callerHeader(tA, sA),
      );
      expect(res.status).toBe(400);
      expect(sent).toHaveLength(before);
    });
  });

  // #4374, step B: a quota of 1 leaves an app's mail no place at all (80% of it, rounded down).
  it('refuses an app the part of the daily quota kept for sign-in mail, as a rate limit', async () => {
    const before = sent.length;
    const res = await viaGateway('/internal/email/send', mail(tA, sA), callerHeader(tA, sA), { PLATFORM_MAIL_DAILY_QUOTA: '1' });
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ code: 'rate_limited', detail: expect.stringContaining('kept for sign-in mail') });
    expect(sent).toHaveLength(before);
  });

  describe("a named environment's own mail through the relay (#3530 step 6)", () => {
    const from = 'office@acme.example';
    const refusedWith = async (res: Response) => (expect(res.status).toBe(403), ((await res.json()) as { error: string }).error);

    it.each([
      ['for a preview no environment names', () => viaGateway('/internal/email/send', { ...mail(tA, unnamed), from }, callerHeader(tA, unnamed)), PREVIEW_EMAIL_REFUSAL],
      ['with no `from`, which would go as the platform', () => viaGateway('/internal/email/send', mail(tA, staging), callerHeader(tA, staging)), ENVIRONMENT_PLATFORM_MAIL_REFUSAL],
      ['on the platform credential alone', () => direct('/internal/email/send', { ...mail(tA, staging), from }, {}), ENVIRONMENT_RELAY_MAIL_CALLER_REFUSAL],
      ["on a call proven from production's install, naming the environment as its sibling", () => viaGateway('/internal/email/send', { ...mail(tA, staging), from }, callerHeader(tA, sA)), ENVIRONMENT_RELAY_MAIL_CALLER_REFUSAL],
    ] as const)('is refused %s, and nothing is sent', async (_, call, error) => {
      const before = sent.length;
      expect(await refusedWith(await call())).toBe(error);
      expect(sent).toHaveLength(before);
    });

    it('on a call proven from its own scope, is sent only through a connection that scope owns', async () => {
      const before = sent.length;
      const error = await refusedWith(await viaGateway('/internal/email/send', { ...mail(tA, staging), from }, callerHeader(tA, staging)));
      // Admitted past every refusal above, it asked the environment's own connections, never the tenant's.
      expect(error).toContain(`no mail connection of environment scope ${staging} may send as '${from}'`);
      expect(sent).toHaveLength(before);
    });
  });

  describe("the social relay's self-heal (#1544)", () => {
    let authA: ScopeId;
    let authB: ScopeId;
    const asAuthServer = (s: string) => ({
      'x-substrat-relay-caller': JSON.stringify({ vertical: 'auth-server', tenantId: tA, scopeId: s }),
    });

    beforeAll(async () => {
      const host = hostFor();
      if (!(await host.admin.listVerticals(staff)).some((v) => v.slug === 'auth-server')) {
        await host.admin.registerVertical(staff, { slug: 'auth-server', name: 'Auth', source: 'builtin', ownerTenant: null, provides: ['oidc-issuer'] });
      }
      const issuerOf = async (t: typeof tA): Promise<ScopeId> => {
        const s = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'auth-server' });
        await host.admin.activateScope(staff, t, s);
        return s;
      };
      authA = await issuerOf(tA);
      authB = await issuerOf(tB);
    });

    it('a proven install reaches the reconcile of its own scope', async () => {
      const res = await viaGateway('/internal/social-relay/self', { tenantId: tA, scopeId: authA, hasClient: true }, asAuthServer(authA));
      expect(res.status).toBe(200);
      // Nothing is deployed for it here, so the reconcile stops before the relay.
      expect(await res.json()).toEqual({ status: 'skipped', reason: 'no deployment to deliver to' });
      // Where no relay is wired, it says so rather than skipping.
      const unwired = await viaGateway('/internal/social-relay/self', { tenantId: tA, scopeId: authA, hasClient: true }, asAuthServer(authA), {
        SOCIAL_RELAY_ORIGIN: undefined,
      });
      expect(unwired.status).toBe(501);
    });

    it('a proven install needs no platform credential (#3374 (d)(2)); a call with neither is refused', async () => {
      const bare = (headers: Record<string, string>) =>
        new Request('https://cp.test/internal/social-relay/self', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify({ tenantId: tA, scopeId: authA, hasClient: true }),
        });
      const proven = await new RelayGateway(createExecutionContext(), testEnv()).fetch(bare(asAuthServer(authA)));
      const neither = await worker.fetch(bare({}), testEnv());
      expect([proven.status, neither.status]).toEqual([200, 403]);
    });

    it('a call marked as made on the proof alone is never let in on the shared credential; an unmarked one still is (K-58 step 7)', async () => {
      const body = { tenantId: tA, scopeId: authA, hasClient: true };
      const marked = { [SOCIAL_RELAY_SELF_PROVEN_HEADER]: '1' };
      const logged = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        // `direct` carries the shared credential and no proof.
        const ctx = createExecutionContext();
        const onCredential = await worker.fetch(request(SOCIAL_RELAY_SELF_PATH, body, marked), testEnv(), ctx);
        await waitOnExecutionContext(ctx);
        expect(onCredential.status).toBe(403);
        expect(await onCredential.json()).toMatchObject({ detail: expect.stringContaining('proven caller') });
        const refusals = logged.mock.calls.map(([l]) => String(l)).filter((l) => l.includes('"substrat":"relay-refused"'));
        expect(refusals.map((l) => JSON.parse(l))).toEqual([expect.objectContaining({ family: 'social-relay-self', reason: 'unproven' })]);
        // Marked and proven: let in on the proof, as an install built since sends it.
        const proven = await viaGateway(SOCIAL_RELAY_SELF_PATH, body, { ...marked, ...asAuthServer(authA) });
        expect(proven.status).toBe(200);
        // The old path in parallel: an install built before the mark, on the shared credential, still reaches it.
        const old = await direct(SOCIAL_RELAY_SELF_PATH, body);
        expect(old.status).toBe(200);
      } finally {
        logged.mockRestore();
      }
    });

    it("refuses another tenant's install, and a scope that is not an Auth Server install", async () => {
      const other = await viaGateway('/internal/social-relay/self', { tenantId: tB, scopeId: authB, hasClient: false }, asAuthServer(authA));
      const notAuth = await viaGateway('/internal/social-relay/self', { tenantId: tA, scopeId: sA, hasClient: false }, callerHeader(tA, sA));
      expect([other.status, notAuth.status]).toEqual([403, 403]);
      expect(await notAuth.json()).toMatchObject({ detail: expect.stringContaining('not an Auth Server install') });
    });
  });

  describe('a synchronous read is made on the proof alone (#3374 (d)(2))', () => {
    // Every read a worker makes on its own request path, named by route and body. Each answers on
    // the proof with no credential; a write is still refused without it.
    const reads = (t: string, s: string): [string, object][] => [
      ['/internal/connections/bindings', { tenantId: t, scopeId: s }],
      ['/internal/connections/sync', { tenantId: t, scopeId: s, provider: PROVIDER }],
      [
        '/internal/connections/checkout',
        {
          tenantId: t,
          scopeId: s,
          provider: PROVIDER,
          reference: 'order-1',
          currency: 'SEK',
          lines: [{ name: 'Mug', quantity: 1, unitAmount: '99.50' }],
          successUrl: 'https://shop.example/paid',
          cancelUrl: 'https://shop.example/cart',
        },
      ],
      ['/internal/connections/connect-links/list', { tenantId: t, scopeId: s, linkIds: [ulid()] }],
      ['/internal/mail-in/address', { tenantId: t, scopeId: s, action: 'get' }],
    ];
    const writes = (t: string, s: string): [string, object][] => [
      ['/internal/connections/upsert', { tenantId: t, scopeId: s, provider: PROVIDER, secret: { apiToken: 'NO-CREDENTIAL' }, grants: [], createdBy: admin }],
      ['/internal/connections/bind', { tenantId: t, scopeId: s, connectionId: ulid(), options: {}, boundBy: admin }],
      ['/internal/connections/unbind', { tenantId: t, scopeId: s, connectionId: ulid(), unboundBy: admin }],
      ['/internal/connections/connect-links', { tenantId: t, scopeId: s, provider: 'fortnox', createdBy: admin }],
      ['/internal/connections/connect-links/revoke', { tenantId: t, scopeId: s, linkId: ulid() }],
      ['/internal/mail-in/address', { tenantId: t, scopeId: s, action: 'request', createdBy: admin }],
    ];
    /** No credential: only what the request itself carries. */
    const bare = (path: string, body: object, headers: Record<string, string> = {}) =>
      new Request(`https://cp.test${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const provenBare = (path: string, body: object, caller: Record<string, string>, over = {}) =>
      new RelayGateway(createExecutionContext(), testEnv(over)).fetch(bare(path, body, caller));
    const statuses = (calls: (Response | Promise<Response>)[]) => Promise.all(calls).then((all) => all.map((r) => r.status));

    it('a proven caller reads its own scope, and a sibling its install serves, with no credential', async () => {
      const own = await Promise.all(reads(tA, sA).map(([path, body]) => provenBare(path, body, callerHeader(tA, sA))));
      // The relay itself answered, past the gate: the test provider has no poll and takes no
      // payments, so the sync and the checkout say so in their own words.
      expect(own.map((r) => r.status)).toEqual([200, 501, 501, 200, 200]);
      expect(await own[0]!.json()).toEqual({ bindings: [] });
      expect(await own[3]!.json()).toEqual({ links: [] });
      expect(await own[4]!.json()).toEqual({ address: null });
      expect(await statuses(reads(tA, sibling).map(([path, body]) => provenBare(path, body, callerHeader(tA, sA))))).not.toContain(403);
    });

    it("a proven caller cannot read another tenant's scope, its tenant's scope of another vertical, or an archived one", async () => {
      for (const [t, s] of [[tB, sB], [tA, sB], [tA, foreign], [tA, archived]] as const) {
        expect(await statuses(reads(t, s).map(([path, body]) => provenBare(path, body, callerHeader(tA, sA))))).toEqual([403, 403, 403, 403, 403]);
      }
    });

    it('a call with neither the proof nor the credential is refused while the switch is unset, a caller header off the public origin included', async () => {
      const unset = { RELAY_REQUIRE_CALLER: undefined };
      const neither = reads(tA, sA).map(([path, body]) => worker.fetch(bare(path, body), testEnv(unset)));
      const forged = reads(tA, sA).map(([path, body]) => worker.fetch(bare(path, body, callerHeader(tA, sA)), testEnv(unset)));
      expect(await statuses([...neither, ...forged])).toEqual(Array(10).fill(403));
    });

    it('a write still needs the credential, proven or not; with it, the same proven write goes through to the relay', async () => {
      const before = await hostFor().admin.openConnection(tA, vertical, PROVIDER);
      expect(await statuses(writes(tA, sA).map(([path, body]) => provenBare(path, body, callerHeader(tA, sA))))).toEqual(Array(6).fill(403));
      // Nothing was stored on the proof alone: the connection is as it was.
      expect((await hostFor().admin.openConnection(tA, vertical, PROVIDER))?.secret).toEqual(before?.secret);
      const credentialed = await statuses(writes(tA, sA).slice(1, 3).map(([path, body]) => viaGateway(path, body, callerHeader(tA, sA))));
      expect(credentialed).not.toContain(403);
    });
  });

  describe('the source read relays (#4315)', () => {
    const read = (t: string, s: string) => ({ tenantId: t, scopeId: s, proof: 'sbsr_' + 'A'.repeat(43), connectionId: ulid(), itemId: 'reports/q3.pdf' });
    const PATHS = [
      ['presign', (t: string, s: string) => read(t, s)],
      ['process', (t: string, s: string) => ({ ...read(t, s), task: 'extract-text' })],
    ] as const;
    const ask = (path: (typeof PATHS)[number], t: string, s: string, over = {}) =>
      new RelayGateway(createExecutionContext(), testEnv(over)).fetch(
        new Request(`https://cp.test/internal/connections/${path[0]}`, { method: 'POST', headers: { 'content-type': 'application/json', ...callerHeader(tA, sA) }, body: JSON.stringify(path[1](t, s)) }),
      );

    it('answers 404 on both paths while SOURCE_ITEM_PRESIGN is not on, to a proven caller too', async () => {
      for (const path of PATHS) {
        expect((await ask(path, tA, sA)).status, path[0]).toBe(404);
        expect((await ask(path, tA, sA, { SOURCE_ITEM_PRESIGN: 'off' })).status, path[0]).toBe(404);
      }
    });

    it("switched on: refuses another tenant's scope at the gate, and a connection the scope does not have as a refused proof", async () => {
      const on = { SOURCE_ITEM_PRESIGN: 'on' };
      for (const path of PATHS) {
        expect((await ask(path, tB, sB, on)).status, path[0]).toBe(403);
        const unknown = await ask(path, tA, sA, on);
        expect(unknown.status, path[0]).toBe(403);
        const problem = (await unknown.json()) as { reason?: string; detail?: string };
        expect(problem.reason, path[0]).toBe('source_read_refused');
        expect(JSON.stringify(problem)).not.toContain('q3.pdf');
      }
    });
  });

  describe('the connection relays', () => {
    const upsert = (t: string, s: string) => ({
      tenantId: t,
      scopeId: s,
      provider: PROVIDER,
      secret: { apiToken: 'PLANTED' },
      grants: [],
      createdBy: admin,
    });

    it("a proven caller cannot plant a credential on another tenant's install", async () => {
      const res = await viaGateway('/internal/connections/upsert', upsert(tB, sB), callerHeader(tA, sA));
      expect(res.status).toBe(403);
      expect(await hostFor().admin.openConnection(tB, vertical, PROVIDER)).toBeUndefined();
    });

    it('a proven caller stores a credential for its own install', async () => {
      const res = await viaGateway('/internal/connections/upsert', upsert(tA, sA), callerHeader(tA, sA));
      expect(res.status).toBe(200);
      expect((await hostFor().admin.openConnection(tA, vertical, PROVIDER))?.secret).toEqual({ apiToken: 'PLANTED' });
    });

    it("cannot connect a connector that reaches the address its customer types in: the app's own server may not set it (D-98)", async () => {
      const host = hostFor();
      const id = ulid();
      const provider = 'relay.files';
      const connectors = [{
        provider, label: 'Files', description: 'A file store.', grants: [], events: [], sweeps: false, binds: false, dispatches: false,
        fields: [{ key: 'endpoint', label: 'Address', secret: false, reaches: true }],
      }];
      await host.admin.publishVersion(staff, {
        id, verticalSlug: otherVertical, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p',
        migrationDigest: await migrationDigestOf({ doClasses: [], migrations: [] }), deploymentRef: `files-${id.toLowerCase()}`,
        manifestJson: JSON.stringify({ migrations: [], registry: { permissions: [], roles: [], entityGrants: [] }, connectors }),
      });
      await host.admin.admitVersion(staff, id);
      await host.admin.promoteVersion(staff, otherVertical, 'prod', id);
      const caller = { 'x-substrat-relay-caller': JSON.stringify({ vertical: otherVertical, tenantId: tA, scopeId: foreign }) };
      const body = { tenantId: tA, scopeId: foreign, provider, secret: { endpoint: 'https://files.example.com' }, grants: [], createdBy: admin };
      const res = await viaGateway('/internal/connections/upsert', body, caller);
      expect(res.status).toBe(403);
      expect(await res.text()).toContain('in the dashboard');
      expect(await host.admin.openConnection(tA, otherVertical, provider)).toBeUndefined();
    });

    it("a proven caller cannot list another scope's connect links", async () => {
      const res = await viaGateway('/internal/connections/connect-links/list', { tenantId: tB, scopeId: sB }, callerHeader(tA, sA));
      expect(res.status).toBe(403);
    });

    it('a proven caller cannot start a consent round for another scope', async () => {
      const res = await viaGateway(
        '/internal/connections/connect-url',
        { tenantId: tB, scopeId: sB, provider: 'fortnox', createdBy: admin },
        callerHeader(tA, sA),
      );
      expect(res.status).toBe(403);
    });
  });

  describe("a version's own platform value (#3374 (c), Q10)", () => {
    // A re-wrapped never-rebuilt version holds a value minted for its script alone, and its record
    // keeps the digest. The value is accepted for the scopes that script serves, and nowhere else.
    const value = mintDeploymentCredential();
    let rewrapped: ScopeId;
    let rewrappedRef: string;

    beforeAll(async () => {
      const host = hostFor();
      rewrapped = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: tA, scopeId: rewrapped, vertical });
      await host.admin.activateScope(staff, tA, rewrapped);
      const id = ulid();
      const deploymentRef = `${vertical}-${id.toLowerCase()}`;
      rewrappedRef = deploymentRef;
      await host.admin.publishVersion(staff, {
        id, verticalSlug: vertical, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p',
        migrationDigest: await migrationDigestOf({ doClasses: [], migrations: [] }), deploymentRef,
        manifestJson: JSON.stringify({ migrations: [], registry: { permissions: [], roles: [], entityGrants: [] } }),
      });
      await host.admin.admitVersion(staff, id).catch(() => undefined); // a private one self-admits
      await host.admin.bindScopeVersion(staff, tA, rewrapped, id);
      await host.admin.recordWireAuth!(staff, {
        deploymentRef, verticalSlug: vertical, versionId: id, recordedAt: new Date().toISOString(),
        record: {
          envelope: 2, entrySkipped: null, state: 'dual', audience: deploymentRef, routerKids: ['r1', 'r2'], platformKids: ['p1', 'p2'], withheld: null,
          upCalls: ['email-relay'], perDeployment: { routerDigest: 'a'.repeat(64), platformDigest: await deploymentCredentialDigest(value) },
        },
      });
    });

    it('is accepted for a scope its script serves, and refused for its tenant’s other scope and another tenant’s', async () => {
      const own = { 'x-substrat-platform': value };
      const before = sent.length;
      expect((await direct('/internal/email/send', mail(tA, rewrapped), own)).status).toBe(200);
      expect(sent).toHaveLength(before + 1);
      for (const [t, s] of [[tA, sA], [tB, sB], [tB, rewrapped]] as const) {
        expect((await direct('/internal/email/send', mail(t, s), own)).status, `${t}/${s}`).toBe(403);
      }
      expect(sent).toHaveLength(before + 1);
    });

    it('each call it lets in writes one up-call line after the answer: the family, how it was let in, and the script serving the scope (W3)', async () => {
      const lines: unknown[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((l: unknown) => {
        if (typeof l === 'string' && l.startsWith('{"substrat":"up-call"')) lines.push(JSON.parse(l));
      });
      try {
        for (const credential of [value, SECRET]) {
          const ctx = createExecutionContext();
          const res = await worker.fetch(request('/internal/email/send', mail(tA, rewrapped), { 'x-substrat-platform': credential }), testEnv(), ctx);
          expect(res.status).toBe(200);
          await waitOnExecutionContext(ctx);
        }
        // A worker's call through the gateway on a route the proof alone cannot open: let in on the
        // credential, and proven.
        const ctx = createExecutionContext();
        const res = await new RelayGateway(ctx, testEnv()).fetch(request('/internal/email/send', mail(tA, rewrapped), callerHeader(tA, rewrapped)));
        expect(res.status).toBe(200);
        await waitOnExecutionContext(ctx);
        // A refused call writes none: the wire lines and the route's answer count those.
        expect((await direct('/internal/email/send', mail(tB, sB), { 'x-substrat-platform': 'wrong' })).status).toBe(403);
      } finally {
        spy.mockRestore();
      }
      const line = { substrat: 'up-call', family: 'email-relay', path: '/internal/email/send', origin: 'public', vertical, deploymentRef: rewrappedRef };
      expect(lines).toEqual([
        { ...line, admitted: 'per-deployment', proven: false },
        { ...line, admitted: 'credential', proven: false },
        { ...line, admitted: 'credential', proven: true },
      ]);
    });

    it('each call the caller check refuses writes one relay-refused line: why, the app the gateway proved, and the script serving the named scope', async () => {
      const lines: unknown[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((l: unknown) => {
        if (typeof l === 'string' && l.startsWith('{"substrat":"relay-refused"')) lines.push(JSON.parse(l));
      });
      const before = sent.length;
      try {
        const unproven = createExecutionContext();
        const off = await worker.fetch(request('/internal/email/send', mail(tA, rewrapped)), testEnv({ RELAY_REQUIRE_CALLER: 'true' }), unproven);
        expect(off.status).toBe(403);
        await waitOnExecutionContext(unproven);
        const other = createExecutionContext();
        const foreignCall = await new RelayGateway(other, testEnv()).fetch(request('/internal/email/send', mail(tA, rewrapped), callerHeader(tB, sB)));
        expect(foreignCall.status).toBe(403);
        await waitOnExecutionContext(other);
      } finally {
        spy.mockRestore();
      }
      expect(sent).toHaveLength(before);
      const line = { substrat: 'relay-refused', family: 'email-relay', path: '/internal/email/send', origin: 'public', vertical, deploymentRef: rewrappedRef };
      expect(lines).toEqual([
        { ...line, reason: 'unproven', caller: null },
        { ...line, reason: 'other-scope', caller: vertical },
      ]);
    });

    // Last in the file: it moves this isolate's window ahead of the clock the cases above ran on.
    it('a value no record holds costs the directory one read of the held digests per floor, and no scope read; one an upload just gave is accepted after the floor (W6)', async () => {
      const reads = { held: 0, scope: 0 };
      const held = new Map([[await deploymentCredentialDigest('known-value'), { vertical, deploymentRef: 'held-script' }]]);
      const fresh = { vertical, deploymentRef: 'fresh-script' };
      const values = {
        held: async () => (reads.held++, new Map(held)),
        servingScript: async () => (reads.scope++, fresh),
      };
      const call = (v: string, at: number) =>
        platformCallRefusalFor(new Request('https://cp.test/x', { headers: { 'x-substrat-platform': v } }), { PLATFORM_SECRET: SECRET }, { proofSuffices: false }, { tenantId: tA, scopeId: sA }, values, at);
      const t0 = Date.now() + 10 * 60_000;
      for (let i = 0; i < 5; i++) expect((await call(`not-held-${i}`, t0 + i))?.status).toBe(403);
      expect(reads).toEqual({ held: 1, scope: 0 });
      // A held value reads the scope, and is refused for one its script does not serve.
      expect((await call('known-value', t0 + 10))?.status).toBe(403);
      expect(reads).toEqual({ held: 1, scope: 1 });
      // A serving upload gives a new value just after this isolate read the set: refused inside the
      // floor with no read, then one read past it lets it in; the misses that follow wait for the next floor.
      held.set(await deploymentCredentialDigest('fresh-value'), fresh);
      expect((await call('fresh-value', t0 + 1_000))?.status).toBe(403);
      expect(reads).toEqual({ held: 1, scope: 1 });
      expect(await call('fresh-value', t0 + 5_000)).toBeUndefined();
      expect(reads).toEqual({ held: 2, scope: 2 });
      for (let i = 0; i < 5; i++) expect((await call(`not-held-${i}`, t0 + 5_001 + i))?.status).toBe(403);
      expect(reads).toEqual({ held: 2, scope: 2 });
      // K-58 step 7: the control plane's signer withholds the shared value only from a script this set
      // names by its reference, read from the same window, with no read of its own.
      expect(await ownValuesHolderAt(values, 'fresh-script', t0 + 5_010)).toEqual(fresh);
      expect(await ownValuesHolderAt(values, 'unheld-script', t0 + 5_011)).toBeUndefined();
      expect(reads).toEqual({ held: 2, scope: 2 });
    });

    // After the case above, whose window it moves past again.
    it('a held set cut at its page cap is no proof: a miss reads the named scope’s script alone, and admits the value it holds (row 11 step 1)', async () => {
      const reads = { held: 0, scope: 0, record: 0 };
      const script = { vertical, deploymentRef: 'late-script' };
      const values: DeploymentValues = {
        held: async () => (reads.held++, Object.assign(new Map(), { truncated: true as const })),
        servingScript: async () => (reads.scope++, script),
        platformDigestOf: async (s) => (reads.record++, s.deploymentRef === script.deploymentRef ? await deploymentCredentialDigest('late-value') : undefined),
      };
      const call = (v: string, at: number) =>
        platformCallRefusalFor(new Request('https://cp.test/x', { headers: { 'x-substrat-platform': v } }), { PLATFORM_SECRET: SECRET }, { proofSuffices: false }, { tenantId: tA, scopeId: sA }, values, at);
      const t0 = Date.now() + 30 * 60_000;
      expect(await call('late-value', t0)).toBeUndefined();
      expect((await call('another-value', t0 + 1))?.status).toBe(403);
      expect(reads.record).toBe(2);
      // Nor is it proof for the signer: a script the cut set does not name keeps the shared value.
      expect(await ownValuesHolderAt(values, script.deploymentRef, t0 + 2)).toBeUndefined();
    });
  });
});

describe('the up-call line (W3): what a reader of what arrives is told', () => {
  const named = { tenantId: '01JZ0000000000000000TNT001', scopeId: '01JZ0000000000000000SCP001' };
  const script = { vertical: 'crm', deploymentRef: 'crm-01jz0000000000000000ver001' };
  const valuesCounting = () => {
    const reads = { scope: 0 };
    const values: DeploymentValues = { held: async () => new Map(), servingScript: async () => (reads.scope++, script) };
    return { reads, values };
  };
  const at = (url: string) => new Request(url, { method: 'POST' });

  it('a credential call over a service binding (the router kick) is the platform\'s: told apart by origin, never attributed, no read', async () => {
    const { reads, values } = valuesCounting();
    expect(await upCallLineOf(at('https://control-plane/internal/drain-scope'), '/internal/drain-scope', { admitted: 'credential' }, named, values)).toEqual({
      substrat: 'up-call', family: 'drain-prompt', path: '/internal/drain-scope', admitted: 'credential', proven: false, origin: 'binding', vertical: null, deploymentRef: null,
    });
    expect(reads.scope).toBe(0);
  });

  it('a proven call is the caller\'s; a path the table does not list is written with no family; one scope is read once a minute per isolate', async () => {
    const { reads, values } = valuesCounting();
    const t0 = Date.now() + 60 * 60_000;
    const proof = { admitted: 'proof', caller: { vertical: 'crm', tenantId: tenantId.parse(named.tenantId), scopeId: scopeId.parse(named.scopeId) } } as const;
    expect(await upCallLineOf(at('https://control-plane/internal/connections/bindings'), '/internal/connections/bindings', proof, named, values, t0)).toMatchObject({ family: 'synchronous-read', admitted: 'proof', proven: true, origin: 'binding', ...script });
    expect(await upCallLineOf(at('https://cp.test/internal/elsewhere'), '/internal/elsewhere', { admitted: 'credential' }, named, values, t0 + 1)).toMatchObject({ family: null, path: '/internal/elsewhere', ...script });
    expect(reads.scope).toBe(1);
    await upCallLineOf(at('https://cp.test/internal/drain-scope'), '/internal/drain-scope', { admitted: 'credential' }, named, values, t0 + 60_001);
    expect(reads.scope).toBe(2);
  });
});

describe('WIRE_LEGACY_WITHHOLD (K-58 step 7): the control plane’s reading', () => {
  it('unset or off withholds from nothing; a refused value neither, and it warns once per reason, never naming the value', () => {
    const warned: string[] = [];
    const warn = (line: string) => warned.push(line);
    expect([legacyWithholdOf(undefined, warn), legacyWithholdOf('off', warn)]).toEqual([null, null]);
    expect(legacyWithholdOf('canary:acme/crm', warn)).toEqual({ kind: 'canary', vertical: 'acme/crm' });
    expect(legacyWithholdOf('everyone', warn)).toBeNull();
    expect(legacyWithholdOf('everyone', warn)).toBeNull();
    expect(legacyWithholdOf('canary:a,b', warn)).toBeNull();
    expect(warned.map((l) => (JSON.parse(l) as { reason: string }).reason)).toEqual([expect.stringContaining('`fleet`'), 'a canary names one app']);
    expect(warned.join('')).not.toContain('everyone');
  });
});

describe('RELAY_REQUIRE_CALLER as the readiness report shows it: route names, never the value', () => {
  it("'true' covers every route that checks its caller but the drain prompt's; a list covers what it names, an unknown entry counted", () => {
    const all = relayCallerCoverageOf({ RELAY_REQUIRE_CALLER: 'true' });
    expect(all.setting).toEqual({ all: true, routes: [], unknown: 0 });
    expect([all.covers('/internal/connections/upsert'), all.covers('/internal/drain-scope')]).toEqual([true, false]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const listed = relayCallerCoverageOf({ RELAY_REQUIRE_CALLER: '/internal/drain-scope,s3cr3t-looking-entry,/internal/connections/upsert' });
      expect(listed.setting).toEqual({ all: false, routes: ['/internal/connections/upsert', '/internal/drain-scope'], unknown: 1 });
      expect(JSON.stringify(listed.setting)).not.toContain('s3cr3t');
      expect([listed.covers('/internal/drain-scope'), listed.covers('/internal/connections/upsert'), listed.covers('/internal/email/send')]).toEqual([true, true, false]);
    } finally {
      warn.mockRestore();
    }
    expect(relayCallerCoverageOf({}).setting).toEqual({ all: false, routes: [], unknown: 0 });
  });
});
