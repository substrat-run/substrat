import { describe, expect, it } from 'vitest';
import { webCryptoSecretBox } from '@substrat-run/kernel';
import {
  CREDENTIAL_CANDIDATE_MAX_LENGTH,
  connectionId,
  credentialResolution,
  scopeId,
  tenantId,
  verticalConnectorDeclaration,
  type ConnectionId,
  type ScopeId,
  type ConnectionReach,
  type CredentialInjectionScheme,
  type OpenConnection,
  type VerticalConnectorDeclaration,
} from '@substrat-run/contracts';
import { CREDENTIAL_CANDIDATE_TTL_MS, openCredentialCandidate, resolveInjectedCredential, sealCredentialCandidate, type CredentialResolverDeps, type VerticalConnectorReads } from '../src/index.js';

/**
 * The resolver credential injection asks (Track D, #3476): it opens the caller's own connection's
 * credential and answers the value with the field's D-81 binding and the scheme it declares (`injectAs`), or a refusal that
 * names no value. The reads are fakes shaped as `verticalConnectorReadsOf` returns them.
 */
describe('resolveInjectedCredential', () => {
  const TENANT = '01JZ00000000000000000000T1';
  const OTHER_TENANT = '01JZ00000000000000000000T2';
  const SCOPE = '01JZ00000000000000000000S1';
  const PREVIEW = '01JZ00000000000000000000S2';
  const SLUG = 'acme-docs';
  const PROVIDER = 'acme.box';
  const SECRET_VALUE = 'sk_live_abc123';
  const NOW = '2026-12-07T12:00:00.000Z';
  const CONNECTION = connectionId.parse('01JZ00000000000000000000C7');
  const CONNECTION_ROW = { id: CONNECTION, externalAccountRef: 'acct-1', ownerScopeId: null as ScopeId | null };
  const BEARER: CredentialInjectionScheme = { as: 'bearer' };

  const declaration: VerticalConnectorDeclaration = verticalConnectorDeclaration.parse({
    provider: PROVIDER,
    label: 'Box',
    description: '',
    fields: [
      { key: 'apiKey', label: 'API key', secret: true, sentTo: { hosts: ['api.box.example'], methods: ['GET', 'POST'] }, injectAs: { as: 'bearer' } },
      { key: 'signingKey', label: 'Signing key', secret: true, sentTo: { hosts: [] } },
      { key: 'legacyKey', label: 'Legacy key', secret: true },
      { key: 'region', label: 'Region', secret: false },
    ],
    grants: [],
    events: [],
    sweeps: false,
    binds: false,
    dispatches: false,
  });

  interface World {
    scopes?: Record<string, { vertical: string; kind: string; forkedFrom: string | null; status?: string }>;
    reach?: ConnectionReach;
    connectors?: VerticalConnectorDeclaration[];
    open?: OpenConnection | undefined | 'several' | 'broken';
    rows?: { id: ConnectionId; externalAccountRef: string | null; ownerScopeId: ScopeId | null }[];
  }

  function deps(world: World = {}) {
    const opened: unknown[][] = [];
    const scopes = world.scopes ?? { [SCOPE]: { vertical: SLUG, kind: 'install', forkedFrom: null } };
    const reads: VerticalConnectorReads = {
      scope: async (tenantId, scopeId) => {
        const s = tenantId === TENANT ? scopes[scopeId] : undefined;
        return s ? ({ status: 'active', ...s, verticalVersionId: 'v1', servingRef: null } as never) : null;
      },
      serving: async () => null,
      prodVersionId: async () => 'v1',
      version: async () => ({ deploymentRef: 'dep-v1', outbound: ['api.box.example'] }),
      connectors: async () => ({ kind: 'connectors', rows: world.connectors ?? [declaration] }),
      reach: async () => world.reach ?? 'none',
    };
    const d: CredentialResolverDeps = {
      reads,
      open: async (...args) => {
        opened.push(args);
        const scripted = world.open;
        if (scripted === 'several') throw new Error(`tenant ${TENANT} has multiple live '${PROVIDER}' connections for vertical '${SLUG}' — pass externalAccountRef to select one`);
        if (scripted === 'broken') throw new Error('the directory did not answer');
        return 'open' in world
          ? scripted
          : { id: CONNECTION, tenantId: TENANT, vertical: SLUG, provider: PROVIDER, secret: { apiKey: SECRET_VALUE, region: 'eu' }, expiresAt: null };
      },
      // The live connections by id, as a listing of this tenant, app and provider answers them.
      connection: async (tenantId, vertical, provider, id) =>
        tenantId === TENANT && vertical === SLUG && provider === PROVIDER ? (world.rows ?? [CONNECTION_ROW]).find((r) => r.id === id) : undefined,
      now: () => NOW,
    };
    return { d, opened };
  }

  const caller = (over: Record<string, string> = {}) => ({ vertical: SLUG, tenantId: TENANT, scopeId: SCOPE, ...over });
  const ref = (over: Record<string, string> = {}) => ({ provider: PROVIDER, field: 'apiKey', ...over });

  it('answers the value of the caller own connection, with the field binding and the declared scheme', async () => {
    const { d, opened } = deps();
    const answer = await resolveInjectedCredential(d, caller(), ref({ account: 'acct-1' }));
    expect(answer).toEqual({ ok: true, value: SECRET_VALUE, binding: { hosts: ['api.box.example'], methods: ['GET', 'POST'] }, scheme: BEARER });
    // The install's connection is the tenant's: no owner scope is named.
    expect(opened).toEqual([[TENANT, SLUG, PROVIDER, 'acct-1', undefined]]);
  });

  it('refuses a scope that is not active, as the other doors do, opening nothing', async () => {
    const { d, opened } = deps({ scopes: { [SCOPE]: { vertical: SLUG, kind: 'install', forkedFrom: null, status: 'suspended' } } });
    const answer = await resolveInjectedCredential(d, caller(), ref());
    expect(answer).toMatchObject({ ok: false, status: 403 });
    expect(JSON.stringify(answer)).toContain('scope not active (status: suspended)');
    expect(opened).toEqual([]);
  });

  it('opens only a named environment own connection, never the tenant one', async () => {
    const scopes = { [PREVIEW]: { vertical: SLUG, kind: 'environment', forkedFrom: SCOPE } };
    const own = deps({ scopes, reach: 'own' });
    expect((await resolveInjectedCredential(own.d, caller({ scopeId: PREVIEW }), ref())).ok).toBe(true);
    expect(own.opened).toEqual([[TENANT, SLUG, PROVIDER, undefined, PREVIEW]]);

    const inherits = deps({ scopes, reach: 'none' });
    const refused = await resolveInjectedCredential(inherits.d, caller({ scopeId: PREVIEW }), ref());
    expect(refused).toMatchObject({ ok: false, status: 403 });
    expect(inherits.opened).toEqual([]);
  });

  // #3476: a probe or a whole-connection sweep serves no scope; the router names its one connection.
  describe('for a connection-level call', () => {
    const connectionCaller = (over: Record<string, string> = {}) => ({ vertical: SLUG, tenantId: TENANT, connectionId: CONNECTION, ...over });

    it.each([
      ['the tenant owns', null, undefined],
      ['an environment owns', scopeId.parse(PREVIEW), PREVIEW],
    ])('opens the one connection it is made for, which %s, whatever the reference leaves out', async (_name, ownerScopeId, owner) => {
      const { d, opened } = deps({ rows: [{ ...CONNECTION_ROW, ownerScopeId }] });
      expect(await resolveInjectedCredential(d, connectionCaller(), ref())).toMatchObject({ ok: true, value: SECRET_VALUE });
      // The account and the owner are the connection's own, so several live ones are never ambiguous.
      expect(opened).toEqual([[TENANT, SLUG, PROVIDER, 'acct-1', owner]]);
    });

    it.each([
      ['another connection', connectionCaller({ connectionId: '01JZ00000000000000000000C8' }), ref(), 403],
      ['another tenant', connectionCaller({ tenantId: OTHER_TENANT }), ref(), 403],
      ['another app', connectionCaller({ vertical: 'other-app' }), ref(), 403],
      ['another of the app connectors', connectionCaller(), ref({ provider: 'acme.other' }), 403],
      ['another account', connectionCaller(), ref({ account: 'acct-2' }), 403],
      ['a caller naming a scope too', connectionCaller({ scopeId: SCOPE }), ref(), 400],
    ])('refuses %s and opens nothing', async (_name, c, r, status) => {
      const { d, opened } = deps();
      expect(await resolveInjectedCredential(d, c, r)).toMatchObject({ ok: false, status });
      expect(opened).toEqual([]);
    });

    it('refuses when the connection opened is not the one the call is made for', async () => {
      const replaced = { id: connectionId.parse('01JZ00000000000000000000C9'), tenantId: TENANT, vertical: SLUG, provider: PROVIDER, secret: { apiKey: SECRET_VALUE }, expiresAt: null };
      const answer = await resolveInjectedCredential(deps({ open: replaced as OpenConnection }).d, connectionCaller(), ref());
      expect(answer).toMatchObject({ ok: false, status: 409 });
      expect(JSON.stringify(answer)).not.toContain(SECRET_VALUE);
    });
  });

  // #3476: what a person typed, tried before any connection holds it; the router carries it sealed.
  describe('for the trial of a typed credential', () => {
    const box = webCryptoSecretBox('k', new Uint8Array(32).fill(7));
    const typed = { tenantId: tenantId.parse(TENANT), vertical: SLUG, provider: PROVIDER, secret: { apiKey: SECRET_VALUE, region: 'eu' } };
    const trial = (candidate: string, over: Record<string, string> = {}) => ({ vertical: SLUG, tenantId: TENANT, candidate, ...over });
    const withBox = (at = NOW) => {
      const { d, opened } = deps();
      return { d: { ...d, candidate: (token: string) => openCredentialCandidate(box, token, at) }, opened };
    };

    it('answers the typed value with the field binding and scheme, and opens no stored connection', async () => {
      const { d, opened } = withBox();
      const token = await sealCredentialCandidate(box, typed, NOW);
      expect(token).not.toContain(SECRET_VALUE);
      expect(await resolveInjectedCredential(d, trial(token), ref())).toEqual({ ok: true, value: SECRET_VALUE, binding: { hosts: ['api.box.example'], methods: ['GET', 'POST'] }, scheme: BEARER });
      expect(opened).toEqual([]);
    });

    it.each([
      ['another tenant', {}, { tenantId: OTHER_TENANT }, ref(), 403],
      ['another app', {}, { vertical: 'other-app' }, ref(), 403],
      ['another of the app connectors', { provider: 'acme.other' }, {}, ref(), 403],
      ['an account, which the trial is made to find out', {}, {}, ref({ account: 'acct-1' }), 403],
      ['a field nobody typed', { secret: {} }, {}, ref(), 404],
      ['a field that is not secret', {}, {}, ref({ field: 'region' }), 409],
      ['a caller naming a connection too', {}, { connectionId: CONNECTION }, ref(), 400],
    ])('refuses %s, naming no value and opening nothing', async (_name, sealedAs, over, r, status) => {
      const { d, opened } = withBox();
      const answer = await resolveInjectedCredential(d, trial(await sealCredentialCandidate(box, { ...typed, ...sealedAs }, NOW), over as Record<string, string>), r);
      expect(answer).toMatchObject({ ok: false, status });
      expect(JSON.stringify(answer)).not.toContain(SECRET_VALUE);
      expect(opened).toEqual([]);
    });

    it('refuses a token past its end, sealed by another key, or that is another thing the same box sealed', async () => {
      const token = await sealCredentialCandidate(box, typed, NOW);
      const later = new Date(Date.parse(NOW) + CREDENTIAL_CANDIDATE_TTL_MS).toISOString();
      const stored = JSON.stringify(await box.seal(JSON.stringify(typed.secret)));
      const other = await sealCredentialCandidate(webCryptoSecretBox('k', new Uint8Array(32).fill(8)), typed, NOW);
      expect(await resolveInjectedCredential(withBox(later).d, trial(token), ref())).toMatchObject({ ok: false, status: 403 });
      for (const bad of [stored, other, 'not a token']) {
        expect(await resolveInjectedCredential(withBox().d, trial(bad), ref())).toMatchObject({ ok: false, status: 403 });
      }
      // A control plane wired without it refuses every trial.
      expect(await resolveInjectedCredential(deps().d, trial(token), ref())).toMatchObject({ ok: false, status: 403 });
    });

    it('seals nothing too long to ride on a dispatch, and does not say what it held', async () => {
      const long = 'v'.repeat(CREDENTIAL_CANDIDATE_MAX_LENGTH);
      const failed = sealCredentialCandidate(box, { ...typed, secret: { apiKey: long } }, NOW);
      await expect(failed).rejects.toThrow(/^this credential is too long to be tried without handing it to the app$/);
    });
  });

  it.each([
    ['a caller with no scope', caller({ scopeId: '' }), ref(), {}, 400],
    ['a reference that is no reference', caller(), { provider: PROVIDER }, {}, 400],
    ['a platform connector', caller(), ref({ provider: 'fortnox' }), {}, 403],
    ['another tenant', caller({ tenantId: OTHER_TENANT }), ref(), {}, 403],
    ['another app', caller({ vertical: 'other-app' }), ref(), {}, 403],
    ['a connector the running version does not declare', caller(), ref({ provider: 'acme.other' }), {}, 403],
    ['an undeclared field', caller(), ref({ field: 'nope' }), {}, 404],
    ['a field that is not secret', caller(), ref({ field: 'region' }), {}, 409],
    ['a secret field bound to no host', caller(), ref({ field: 'legacyKey' }), {}, 409],
    ['a field that declares no injection scheme', caller(), ref({ field: 'signingKey' }), {}, 409],
    ['several live connections and no account', caller(), ref(), { open: 'several' as const }, 409],
    ['no live connection', caller(), ref(), { open: undefined }, 404],
  ] as const)('refuses %s, opening nothing it should not and naming no value', async (_name, c, r, world, status) => {
    const { d } = deps(world as World);
    const answer = await resolveInjectedCredential(d, c, r);
    expect(answer).toMatchObject({ ok: false, status });
    expect(credentialResolution.parse(answer)).toEqual(answer);
    expect(JSON.stringify(answer)).not.toContain(SECRET_VALUE);
    expect(JSON.stringify(answer)).not.toContain(TENANT);
  });

  it('rethrows a failure to open, with or without an account named, so it never reads as a refusal', async () => {
    for (const r of [ref(), ref({ account: 'acct-1' })]) {
      await expect(resolveInjectedCredential(deps({ open: 'broken' }).d, caller(), r)).rejects.toThrow('the directory did not answer');
    }
    // An account named makes the several-live refusal impossible, so even that wording is a failure.
    await expect(resolveInjectedCredential(deps({ open: 'several' }).d, caller(), ref({ account: 'acct-1' }))).rejects.toThrow(/multiple live/);
  });

  it.each([
    ['has expired', { expiresAt: '2026-12-07T11:59:59.000Z', secret: { apiKey: SECRET_VALUE } }, 409],
    ['holds no value for the field', { expiresAt: null, secret: { region: 'eu' } }, 404],
    ['holds a value that could end a header line', { expiresAt: null, secret: { apiKey: `${SECRET_VALUE}\r\nx-evil: 1` } }, 422],
    ['holds a value a header would trim', { expiresAt: null, secret: { apiKey: ` ${SECRET_VALUE} ` } }, 422],
  ] as const)('refuses a connection whose credential %s', async (_name, over, status) => {
    const open = { id: connectionId.parse('01JZ00000000000000000000C7'), tenantId: TENANT, vertical: SLUG, provider: PROVIDER, ...over } as OpenConnection;
    const answer = await resolveInjectedCredential(deps({ open }).d, caller(), ref());
    expect(answer).toMatchObject({ ok: false, status });
    expect(JSON.stringify(answer)).not.toContain(SECRET_VALUE);
  });

  describe('for a secret sent behind a login', () => {
    const paired = (encoding: 'plain' | 'basic') =>
      verticalConnectorDeclaration.parse({
        ...declaration,
        fields: [
          { key: 'user', label: 'User', secret: false },
          { key: 'apiKey', label: 'API key', secret: true, sentTo: { hosts: ['api.box.example'] }, injectAs: { as: 'pair', name: 'authorization', login: 'user', encoding } },
        ],
      });
    // Stored before any version declared the pair: the same two keys, as a person typed them.
    const stored = (secret: Record<string, string>) => ({ id: CONNECTION, tenantId: TENANT, vertical: SLUG, provider: PROVIDER, secret, expiresAt: null }) as OpenConnection;

    it.each([
      ['plain', `office:${SECRET_VALUE}`],
      ['basic', `Basic ${btoa(`office:${SECRET_VALUE}`)}`],
    ] as const)('answers the %s pair as one header, which the fence already injects', async (encoding, value) => {
      const { d } = deps({ connectors: [paired(encoding)], open: stored({ user: 'office', apiKey: SECRET_VALUE }) });
      expect(await resolveInjectedCredential(d, caller(), ref())).toEqual({ ok: true, value, binding: { hosts: ['api.box.example'] }, scheme: { as: 'header', name: 'authorization' } });
    });

    it('joins a typed pair on its trial, from what was typed', async () => {
      const box = webCryptoSecretBox('k', new Uint8Array(32).fill(7));
      const { d, opened } = deps({ connectors: [paired('plain')] });
      const token = await sealCredentialCandidate(box, { tenantId: tenantId.parse(TENANT), vertical: SLUG, provider: PROVIDER, secret: { user: 'typed', apiKey: SECRET_VALUE } }, NOW);
      const answer = await resolveInjectedCredential({ ...d, candidate: (t) => openCredentialCandidate(box, t, NOW) }, { vertical: SLUG, tenantId: TENANT, candidate: token }, ref());
      expect(answer).toMatchObject({ ok: true, value: `typed:${SECRET_VALUE}` });
      expect(opened).toEqual([]);
    });

    it.each([
      ['no login', { apiKey: SECRET_VALUE }, 404],
      ['an empty login', { user: '', apiKey: SECRET_VALUE }, 404],
      ['a login that would be split', { user: 'of:fice', apiKey: SECRET_VALUE }, 422],
    ])('refuses a connection holding %s, and names no value', async (_name, secret, status) => {
      const answer = await resolveInjectedCredential(deps({ connectors: [paired('basic')], open: stored(secret as Record<string, string>) }).d, caller(), ref());
      expect(answer).toMatchObject({ ok: false, status });
      expect(JSON.stringify(answer)).not.toMatch(new RegExp(`${SECRET_VALUE}|fice`));
    });
  });

  it('answers a secret that goes in a JSON body as it was typed, edge spaces included, with the member it goes in', async () => {
    const scheme = { as: 'json', member: ['password'], encodings: ['plain', 'base64'] };
    const declared = verticalConnectorDeclaration.parse({ ...declaration, fields: [{ key: 'apiKey', label: 'Password', secret: true, sentTo: { hosts: ['*.box.example'] }, injectAs: scheme }] });
    const open = { id: CONNECTION, tenantId: TENANT, vertical: SLUG, provider: PROVIDER, secret: { apiKey: ` ${SECRET_VALUE} ` }, expiresAt: null } as OpenConnection;
    expect(await resolveInjectedCredential(deps({ connectors: [declared], open }).d, caller(), ref())).toEqual({ ok: true, value: ` ${SECRET_VALUE} `, binding: { hosts: ['*.box.example'] }, scheme });
  });

  // #2614 (RFC §4): a call from an outside connector's release, for the one connection the control plane named.
  describe('for a call from an outside connector release', () => {
    const OUTSIDE = 'acme';
    const DIGEST = 'd'.repeat(64);
    const manifest = {
      provider: OUTSIDE,
      packageName: '@acme/connector',
      packageVersion: '1.0.0',
      protocolMajor: 1,
      entry: 'worker.js',
      roles: ['probe'],
      grants: [],
      outbound: ['api.acme.example'],
      credentialFields: [
        { name: 'apiKey', sentTo: ['api.acme.example'], injectAs: BEARER },
        { name: 'plainKey', sentTo: ['api.acme.example'] },
      ],
    } as never;
    const outsideCaller = (over: Record<string, unknown> = {}) => ({
      outsideConnector: { provider: OUTSIDE, digest: DIGEST },
      vertical: SLUG,
      tenantId: TENANT,
      connectionId: CONNECTION,
      ...over,
    });
    function outsideDeps(world: { releaseDigest?: string | null; admission?: () => Promise<unknown>; outside?: false } = {}) {
      const opened: unknown[][] = [];
      const d: CredentialResolverDeps = {
        reads: {} as VerticalConnectorReads,
        open: async (...args) => {
          opened.push(args);
          return { id: CONNECTION, tenantId: TENANT, vertical: SLUG, provider: OUTSIDE, secret: { apiKey: SECRET_VALUE, plainKey: 'x' }, expiresAt: null } as OpenConnection;
        },
        connection: async (tenantId, vertical, provider, id) =>
          tenantId === TENANT && vertical === SLUG && provider === OUTSIDE && id === CONNECTION
            ? { ...CONNECTION_ROW, releaseDigest: 'releaseDigest' in world ? world.releaseDigest : DIGEST }
            : undefined,
        ...(world.outside === false ? {} : { outsideRelease: async () => ((await world.admission?.()) ?? manifest) as never }),
        now: () => NOW,
      };
      return { d, opened };
    }
    const outsideRef = (over: Record<string, string> = {}) => ({ provider: OUTSIDE, field: 'apiKey', ...over });

    it('answers the value with the hosts and the scheme the approved manifest declares', async () => {
      const { d, opened } = outsideDeps();
      expect(await resolveInjectedCredential(d, outsideCaller(), outsideRef())).toEqual({ ok: true, value: SECRET_VALUE, binding: { hosts: ['api.acme.example'] }, scheme: BEARER });
      expect(opened).toEqual([[TENANT, SLUG, OUTSIDE, 'acct-1', undefined]]);
    });

    it.each([
      ['another provider', outsideCaller(), outsideRef({ provider: 'other' }), {}, 403],
      ['another connection', outsideCaller({ connectionId: '01JZ00000000000000000000C8' }), outsideRef(), {}, 403],
      ['a connection moved to another release', outsideCaller(), outsideRef(), { releaseDigest: 'e'.repeat(64) }, 409],
      ['a connection that selects no release', outsideCaller(), outsideRef(), { releaseDigest: null }, 409],
      ['a field the manifest does not declare', outsideCaller(), outsideRef({ field: 'otherKey' }), {}, 404],
      ['a field declared with no injectAs', outsideCaller(), outsideRef({ field: 'plainKey' }), {}, 409],
      ['a control plane that runs no outside connector', outsideCaller(), outsideRef(), { outside: false as const }, 503],
    ] as const)('refuses %s and opens nothing', async (_name, c, r, world, status) => {
      const { d, opened } = outsideDeps(world);
      const answer = await resolveInjectedCredential(d, c, r);
      expect(answer).toMatchObject({ ok: false, status });
      expect(opened).toEqual([]);
    });

    it('refuses as the admission does, and rethrows a read that failed', async () => {
      const { SubstratError } = await import('@substrat-run/contracts');
      const revoked = outsideDeps({ admission: async () => { throw new SubstratError('forbidden', 'no live approval names it'); } });
      expect(await resolveInjectedCredential(revoked.d, outsideCaller(), outsideRef())).toMatchObject({ ok: false, status: 403 });
      expect(revoked.opened).toEqual([]);
      const broken = outsideDeps({ admission: async () => { throw new Error('the bucket did not answer'); } });
      await expect(resolveInjectedCredential(broken.d, outsideCaller(), outsideRef())).rejects.toThrow('the bucket did not answer');
    });
  });

  // #4806: an OAuth connector's access token is renewed by the platform before it is injected.
  describe('for a connector the platform connects by OAuth', () => {
    const oauthDeclaration = verticalConnectorDeclaration.parse({
      ...declaration,
      fields: [{ key: 'apiKey', label: 'Access token', secret: true, sentTo: { hosts: ['api.box.example'] }, injectAs: { as: 'bearer' } }],
      credential: 'injected',
      oauth: { authorizeUrl: 'https://box.example/authorize', tokenUrl: 'https://box.example/token', scopes: [], accessField: 'apiKey' },
    });
    const due = { apiKey: 'old-token', _oauth_refresh: 'rt', _oauth_access_expires_at: '2026-12-07T11:59:30.000Z' };
    const opened = (secret: Record<string, string>) => ({ id: CONNECTION, tenantId: TENANT, vertical: SLUG, provider: PROVIDER, secret, expiresAt: null }) as never;

    it('renews a due access token and injects the renewed one', async () => {
      const { d } = deps({ connectors: [oauthDeclaration], open: opened(due) });
      const asked: unknown[] = [];
      d.refresh = async (input) => {
        asked.push({ connectionId: input.connectionId, provider: input.provider, accessField: input.oauth.accessField });
        return { ok: true, secret: { apiKey: 'new-token', _oauth_refresh: 'rt2', _oauth_access_expires_at: '2026-12-07T20:00:00.000Z' } };
      };
      expect(await resolveInjectedCredential(d, caller(), ref())).toEqual({ ok: true, value: 'new-token', binding: { hosts: ['api.box.example'] }, scheme: BEARER });
      expect(asked).toEqual([{ connectionId: CONNECTION, provider: PROVIDER, accessField: 'apiKey' }]);
    });

    it('never injects a due token: with no renewal, or a lapsed grant, it is refused', async () => {
      const without = deps({ connectors: [oauthDeclaration], open: opened(due) });
      expect(await resolveInjectedCredential(without.d, caller(), ref())).toMatchObject({ ok: false, status: 409 });
      const lapsed = deps({ connectors: [oauthDeclaration], open: opened(due) });
      lapsed.d.refresh = async () => ({ ok: false, status: 409, reason: 'the grant at the provider has lapsed; connect it again' });
      const answer = await resolveInjectedCredential(lapsed.d, caller(), ref());
      expect(answer).toEqual({ ok: false, status: 409, reason: 'the grant at the provider has lapsed; connect it again' });
      expect(JSON.stringify(answer)).not.toContain('old-token');
      // A renewal whose token is already due on a fresh clock is not injected either.
      const short = deps({ connectors: [oauthDeclaration], open: opened(due) });
      short.d.refresh = async () => ({ ok: true, secret: { apiKey: 'short-token', _oauth_refresh: 'rt2', _oauth_access_expires_at: '2026-12-07T12:00:30.000Z' } });
      const shortAnswer = await resolveInjectedCredential(short.d, caller(), ref());
      expect(shortAnswer).toMatchObject({ ok: false, status: 503 });
      expect(JSON.stringify(shortAnswer)).not.toContain('short-token');
    });
  });
});
