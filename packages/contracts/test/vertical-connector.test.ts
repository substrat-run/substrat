/**
 * Vertical-defined connectors (docs/architecture/vertical-connectors.md): the declaration a push
 * carries, the call into a vertical's worker, and the push-boundary grant check.
 */
import { describe, expect, it } from 'vitest';
import { connectorNote, diffRegistries, hasRegistryChange, registryDirection, substratError, unitemisedRegistryChanges, type RegistryLike } from '../src/index.js';
import {
  CONNECTOR_CALL_STATE_MAX_BYTES,
  CONNECTOR_CALL_STATE_MAX_KEYS,
  CONNECTOR_CALL_MAX_LANDINGS,
  CONNECTOR_CONNECTION_SWEEP_MAX_LANDS,
  connectionProvider,
  connectorConnectionSweepResult,
  connectorCallRequest,
  connectorCallFailureOf,
  connectorCallResponse,
  connectorCallTarget,
  connectorCallState,
  connectorPrepareCall,
  connectorPrepareResult,
  connectorScriptCallBody,
  connectorScriptCallRequest,
  connectorScriptDescription,
  isConnectionLevelConnectorRole,
  connectorSendResult,
  connectorScriptCallTarget,
  connectorScriptName,
  connectorsOfManifestJson,
  callConnectionFor,
  credentialForCode,
  credentialsTheAppSees,
  connectorCallConnection,
  credentialBindingAdmits,
  injectionSchemeOf,
  pushedConnectorProblems,
  pushedPermissionRegistry,
  typedHostFieldOf,
  verticalConnectorDeclaration,
  verticalConnectorDeclarations,
  verticalConnectorStateKey,
  type PermissionKey,
} from '../src/index.js';

const DECL = {
  provider: 'acme.docbox',
  label: 'docbox',
  description: 'A document box.',
  fields: [
    { key: 'user', label: 'User', secret: false },
    { key: 'password', label: 'Password', secret: true },
  ],
  grants: ['documents:land'],
  events: ['documents.files-requested'],
  sweeps: true,
  binds: false,
  dispatches: true,
};

const TENANT = '01HZZZZZZZZZZZZZZZZZZZZZZA';
const SCOPE = '01HZZZZZZZZZZZZZZZZZZZZZZB';
const CONNECTION = {
  id: '01HZZZZZZZZZZZZZZZZZZZZZZC',
  tenantId: TENANT,
  vertical: 'acme-crm',
  provider: 'acme.docbox',
  externalAccountRef: null,
  expiresAt: null,
  secret: { user: 'u', password: 'p' },
};

describe('vertical-defined connectors', () => {
  it.each([
    ['scrive', true],
    ['acme.docbox', true],
    ['acme.docbox.v2', false],
    ['.docbox', false],
    ['acme.', false],
    ['Acme.docbox', false],
  ])('provider %s parses: %s', (provider, ok) => {
    expect(connectionProvider.safeParse(provider).success).toBe(ok);
  });

  it('refuses a first-party slug as a declared provider', () => {
    expect(verticalConnectorDeclaration.safeParse({ ...DECL, provider: 'scrive' }).success).toBe(false);
  });

  it.each([
    ['a field key twice', { fields: [DECL.fields[0], DECL.fields[0]] }, /field keys must be unique/],
    ['events with no dispatch', { dispatches: false }, /events are routed but dispatches is false/],
    ['dispatch with no events', { events: [] }, /no event is routed/],
  ])('refuses a declaration with %s', (_, patch, message) => {
    expect(() => verticalConnectorDeclaration.parse({ ...DECL, ...patch })).toThrow(message);
  });

  it('refuses one provider declared twice in the list', () => {
    expect(verticalConnectorDeclarations.parse([DECL])).toHaveLength(1);
    expect(() => verticalConnectorDeclarations.parse([DECL, DECL])).toThrow(/declared more than once/);
  });

  it('parses each role, and refuses a connection for another provider', () => {
    const binding = { scopeId: SCOPE, operation: 'docs/land', permission: 'documents:land', options: {}, declared: {}, boundAt: '2026-10-01T00:00:00.000Z' };
    const requests = [
      { role: 'probe-candidate', provider: 'acme.docbox', secret: { user: 'u' } },
      { role: 'probe', provider: 'acme.docbox', connection: CONNECTION, state: [] },
      { role: 'bind', provider: 'acme.docbox', connection: CONNECTION, scopeId: SCOPE, options: { folder: '/in' } },
      { role: 'sweep', provider: 'acme.docbox', connection: CONNECTION, binding, state: [{ key: 'cursor', value: 3 }] },
    ];
    for (const r of requests) expect(connectorCallRequest.parse(r).role).toBe(r.role);
    expect(() =>
      connectorCallRequest.parse({ role: 'probe', provider: 'acme.other', connection: CONNECTION, state: [] }),
    ).toThrow(/the connection is for acme.docbox, not acme.other/);
  });

  it('takes a whole connection in one sweep (#3376): its bindings once each, an answer per scope, and the flag only with sweeps', () => {
    const binding = (scopeId: string) => ({ scopeId, operation: 'docs/land', permission: 'documents:land', options: {}, declared: {}, boundAt: '2026-10-01T00:00:00.000Z' });
    const OTHER = '01HZZZZZZZZZZZZZZZZZZZZZZD';
    const call = { role: 'sweep-connection', provider: 'acme.docbox', connection: CONNECTION, bindings: [binding(SCOPE), binding(OTHER)], state: [] };
    expect(connectorCallRequest.parse(call).role).toBe('sweep-connection');
    expect(() => connectorCallRequest.parse({ ...call, bindings: [binding(SCOPE), binding(SCOPE)] })).toThrow(/names a scope once/);
    expect(connectorCallRequest.safeParse({ ...call, bindings: [] }).success).toBe(false);

    expect(connectorConnectionSweepResult.parse({ scopes: [{ scopeId: SCOPE, land: [{ n: 1 }] }], more: false }).scopes[0]!.state).toEqual([]);
    expect(() => connectorConnectionSweepResult.parse({ scopes: [{ scopeId: SCOPE, land: [] }, { scopeId: SCOPE, land: [] }], more: false })).toThrow(/names a scope once/);
    const lands = Array.from({ length: CONNECTOR_CONNECTION_SWEEP_MAX_LANDS + 1 }, (_, n) => ({ n }));
    expect(() => connectorConnectionSweepResult.parse({ scopes: [{ scopeId: SCOPE, land: lands }], more: true })).toThrow(/at most 500 inputs/);

    // Absent unless true, so a manifest without it is the one it was; and never without `sweeps`.
    expect(verticalConnectorDeclaration.parse({ ...DECL, sweepsConnection: true }).sweepsConnection).toBe(true);
    expect(verticalConnectorDeclaration.safeParse({ ...DECL, sweepsConnection: false }).success).toBe(false);
    expect(() => verticalConnectorDeclaration.parse({ ...DECL, sweeps: false, sweepsConnection: true })).toThrow(/also sweeps one binding/);
  });

  it('parses a call target with or without a scope, and refuses a host outside the outbound grammar', () => {
    const target = { deploymentRef: 'acme-crm--v3', slug: 'acme-crm', tenantId: TENANT, scopeId: SCOPE, hosts: ['api.docbox.example'] };
    expect(connectorCallTarget.parse(target).scopeId).toBe(SCOPE);
    expect(connectorCallTarget.parse({ ...target, scopeId: null }).scopeId).toBeNull();
    expect(connectorCallTarget.safeParse({ ...target, hosts: ['*'] }).success).toBe(false);
    expect(connectorCallTarget.safeParse({ ...target, extra: 1 }).success).toBe(false);
  });

  it('caps state by key count, repeats and serialised size', () => {
    const many = Array.from({ length: CONNECTOR_CALL_STATE_MAX_KEYS + 1 }, (_, i) => ({ key: `k${i}`, value: null }));
    expect(() => connectorCallState.parse(many)).toThrow(/at most 2000 keys/);
    expect(() => connectorCallState.parse([{ key: 'a', value: 1 }, { key: 'a', value: 2 }])).toThrow(/names a key twice/);
    expect(() => connectorCallState.parse([{ key: 'big', value: 'x'.repeat(CONNECTOR_CALL_STATE_MAX_BYTES) }])).toThrow(/bytes serialised/);
  });

  it('keys connection-level and scoped state apart', () => {
    expect(verticalConnectorStateKey(null, 'cursor')).toBe('vc:state:-:cursor');
    expect(verticalConnectorStateKey(SCOPE, 'cursor')).toBe(`vc:state:${SCOPE}:cursor`);
  });

  it('reads a stored manifest in three answers', () => {
    expect(connectorsOfManifestJson(null)).toEqual({ kind: 'none' });
    expect(connectorsOfManifestJson(JSON.stringify({ version: '1' }))).toEqual({ kind: 'none' });
    expect(connectorsOfManifestJson(JSON.stringify({ connectors: [DECL] }))).toMatchObject({ kind: 'connectors', rows: [{ provider: 'acme.docbox' }] });
    expect(connectorsOfManifestJson('{')).toMatchObject({ kind: 'unreadable' });
    expect(connectorsOfManifestJson(JSON.stringify({ connectors: [{ provider: 'scrive' }] }))).toMatchObject({ kind: 'unreadable' });
  });

  it('refuses a standing grant the registry does not declare or reserves to a system principal', () => {
    const key = (k: string) => k as PermissionKey;
    const registry = {
      permissions: [
        { key: key('documents:land'), description: 'land', declaredBy: [] },
        { key: key('assistant:run'), description: 'run', declaredBy: [], holder: 'system' as const },
      ],
    };
    const connectors = [{ provider: 'acme.docbox', grants: [key('documents:land'), key('assistant:run'), key('ghost:key')] }];
    const problems = pushedConnectorProblems({ connectors, registry: { ...registry, connectors } });
    expect(problems).toHaveLength(2);
    expect(problems).toEqual([
      expect.stringMatching(/acme\.docbox → ghost:key: a standing grant the registry does not declare/),
      expect.stringMatching(/acme\.docbox → assistant:run: reserved to a system principal/),
    ]);
    const fine = [{ provider: 'acme.docbox', grants: [key('documents:land')] }];
    expect(pushedConnectorProblems({ connectors: fine, registry: { ...registry, connectors: fine } })).toEqual([]);
  });

  describe('D-81: a secret field names the hosts it may be sent to', () => {
    const user = { key: 'user', label: 'User', secret: false };
    const password = (sentTo?: object) => ({ key: 'password', label: 'Password', secret: true, ...(sentTo ? { sentTo } : {}) });
    const judge = (fields: object[], outbound: string[]) =>
      pushedConnectorProblems({ connectors: [{ provider: 'acme.docbox', grants: [], fields: fields as never }], registry: { permissions: [], connectors: [{ provider: 'acme.docbox', grants: [] }] }, outbound });

    it.each([
      ['no host', [user, password()], ['api.docbox.example'], /field password: a secret field names no host it may be sent to/],
      ['a host outbound does not declare', [user, password({ hosts: ['evil.example'] })], ['api.docbox.example'], /field password → evil\.example: a credential host this version's outbound does not declare/],
      ['a wildcard only exact hosts cover', [password({ hosts: ['*.docbox.example'] })], ['api.docbox.example'], /→ \*\.docbox\.example: a credential host/],
      ['sentTo on a field that is not secret', [{ ...user, sentTo: { hosts: ['api.docbox.example'] } }, password({ hosts: ['api.docbox.example'] })], ['api.docbox.example'], /field user: sentTo is for a secret field/],
      ['injectAs on a field that is not secret', [{ ...user, injectAs: { as: 'bearer' } }, password({ hosts: ['api.docbox.example'] })], ['api.docbox.example'], /field user: injectAs is for a secret field/],
      ['injectAs on a secret field sent nowhere', [{ ...password({ hosts: [] }), injectAs: { as: 'bearer' } }], [], /field password: injectAs on a field sent nowhere/],
    ])('refuses %s', (_, fields, outbound, message) => {
      expect(judge(fields, outbound)).toEqual([expect.stringMatching(message)]);
    });

    it('admits a declared host, a wildcard under a wider one, and a field sent nowhere; parses it on the manifest', () => {
      expect(judge([user, password({ hosts: ['api.docbox.example'], methods: ['POST'], paths: ['/oauth/token'] })], ['*.docbox.example'])).toEqual([]);
      expect(judge([password({ hosts: ['*.eu.docbox.example'] })], ['*.docbox.example'])).toEqual([]);
      expect(judge([password({ hosts: [] })], [])).toEqual([]);
      const decl = verticalConnectorDeclaration.parse({ ...DECL, fields: [user, password({ hosts: ['api.docbox.example'] })] });
      expect(decl.fields[1]!.sentTo).toEqual({ hosts: ['api.docbox.example'] });
      expect(verticalConnectorDeclaration.safeParse({ ...DECL, fields: [password({ hosts: ['API.example'] })] }).success).toBe(false);
      expect(verticalConnectorDeclaration.safeParse({ ...DECL, fields: [password({ hosts: ['a.example'], paths: ['/x?y'] })] }).success).toBe(false);
    });

    it('injects only a secret field that names its hosts and declares how (injectAs), never into a framing header', () => {
      const bearer = { as: 'bearer' as const };
      const decl = verticalConnectorDeclaration.parse({ ...DECL, fields: [user, { ...password({ hosts: ['api.docbox.example'] }), injectAs: { as: 'header', name: 'x-api-key' } }] });
      expect(injectionSchemeOf(decl.fields[1]!)).toEqual({ as: 'header', name: 'x-api-key' });
      expect(injectionSchemeOf({ secret: true, sentTo: { hosts: ['api.docbox.example'] } })).toBeNull();
      // A version stored before the push check: no host, or not secret, is never injected.
      expect(injectionSchemeOf({ secret: true, injectAs: bearer })).toBeNull();
      expect(injectionSchemeOf({ secret: true, sentTo: { hosts: [] }, injectAs: bearer })).toBeNull();
      expect(injectionSchemeOf({ secret: false, sentTo: { hosts: ['api.docbox.example'] }, injectAs: bearer })).toBeNull();
      expect(verticalConnectorDeclaration.safeParse({ ...DECL, fields: [{ ...password({ hosts: ['a.example'] }), injectAs: { as: 'header', name: 'cookie' } }] }).success).toBe(false);
    });

    it('sends a secret behind a login only when the login is a field of its own that is not secret and is always there', () => {
      const pair = (login: string) => ({ ...password({ hosts: ['api.docbox.example'] }), injectAs: { as: 'pair', name: 'authorization', login, encoding: 'plain' } });
      const messages = (fields: object[]) => verticalConnectorDeclaration.safeParse({ ...DECL, fields }).error?.issues.map((i) => i.message) ?? [];
      const decl = verticalConnectorDeclaration.parse({ ...DECL, fields: [user, pair('user')] });
      // The login stays the code's to read; the secret does not.
      expect(credentialForCode(decl, { user: 'u', password: 'p' })).toEqual({ user: 'u' });
      expect(messages([user, pair('login')])).toEqual([expect.stringMatching(/'login', which is no field/)]);
      expect(messages([{ ...user, secret: true, sentTo: { hosts: ['api.docbox.example'] } }, pair('user')])).toEqual([expect.stringMatching(/'user' holds the login .* not secret/)]);
      expect(messages([pair('password')])).toEqual([expect.stringMatching(/'password' holds the login .* not secret/)]);
      expect(messages([{ ...user, optional: true }, pair('user')])).toEqual([expect.stringMatching(/cannot be optional/)]);
      expect(messages([{ ...user, optional: true }, { ...pair('user'), optional: true }])).toEqual([]);
    });

    it('never hands code a field that declares injectAs, hands it every other, and names those it sees (D-91)', () => {
      const injected = { ...password({ hosts: ['api.docbox.example'] }), injectAs: { as: 'bearer' } };
      const seen = { key: 'signingKey', label: 'Signing key', secret: true, sentTo: { hosts: [] } };
      const values = { user: 'u', password: 'hunter2', signingKey: 'k', undeclared: 'x' };
      const mixed = verticalConnectorDeclaration.parse({ ...DECL, fields: [user, injected, seen] });
      expect(credentialForCode(mixed, values)).toEqual({ user: 'u', signingKey: 'k' });
      expect(credentialsTheAppSees(mixed).map((f) => f.key)).toEqual(['signingKey']);
      const opened = connectorCallConnection.parse({ id: '01JZ00000000000000000000C7', tenantId: '01JZ00000000000000000000T1', vertical: 'acme', provider: 'acme.docbox', externalAccountRef: null, expiresAt: null, secret: values });
      expect(callConnectionFor(mixed, opened)).toEqual({ ...opened, secret: { user: 'u', signingKey: 'k' } });
      // A version that injects nothing is handed what it always was, a key it no longer declares included.
      expect(credentialForCode({ fields: [password({ hosts: ['api.docbox.example'] })] }, values)).toEqual(values);
    });

    it("refuses a connector that says it holds no credential (credential: 'injected') and declares a field it would hold", () => {
      const injected = { ...password({ hosts: ['api.docbox.example'] }), injectAs: { as: 'bearer' } };
      expect(verticalConnectorDeclaration.parse({ ...DECL, credential: 'injected', fields: [user, injected] }).credential).toBe('injected');
      const refused = verticalConnectorDeclaration.safeParse({ ...DECL, credential: 'injected', fields: [user, password({ hosts: ['api.docbox.example'] })] });
      expect(refused.error?.issues[0]?.message).toMatch(/'password' declares no injectAs/);
      // Accepted and without effect since the rule is per field, for a version that declared it.
      expect(verticalConnectorDeclaration.safeParse({ ...DECL, credential: 'injected', injectsConnectionCalls: true, fields: [user, injected] }).success).toBe(true);
    });

    it('refuses presign where the code holds no secret to sign with, and process where nothing is bound (#4315)', () => {
      const presign = { scheme: 's3-sigv4', urlStyle: 'path' };
      const held = password({ hosts: ['api.docbox.example'] });
      const injected = { ...held, injectAs: { as: 'bearer' } };
      expect(verticalConnectorDeclaration.safeParse({ ...DECL, presign, fields: [user, held] }).success).toBe(true);
      for (const extra of [{ credential: 'injected', fields: [user, injected] }, { fields: [user, injected] }, { fields: [user] }]) {
        const refused = verticalConnectorDeclaration.safeParse({ ...DECL, presign, ...extra });
        expect(refused.error?.issues.map((i) => i.path.join('.'))).toEqual(['presign']);
      }
      const process = { tasks: ['extract-text'] };
      expect(verticalConnectorDeclaration.safeParse({ ...DECL, binds: true, process }).success).toBe(true);
      expect(verticalConnectorDeclaration.safeParse({ ...DECL, binds: false, process }).error?.issues[0]?.path).toEqual(['process']);
    });

    it.each([
      ['the host', { hostname: 'api.docbox.example', method: 'post', pathname: '/oauth/token' }, true],
      ['a path under the prefix', { hostname: 'api.docbox.example', method: 'POST', pathname: '/oauth/token/x' }, true],
      ['another host', { hostname: 'docbox.example', method: 'POST', pathname: '/oauth/token' }, false],
      ['another method', { hostname: 'api.docbox.example', method: 'GET', pathname: '/oauth/token' }, false],
      ['a path sharing only the prefix text', { hostname: 'api.docbox.example', method: 'POST', pathname: '/oauth/tokenx' }, false],
    ])('a binding judges %s', (_, target, admitted) => {
      expect(credentialBindingAdmits({ hosts: ['api.docbox.example'], methods: ['POST'], paths: ['/oauth/token'] }, target)).toBe(admitted);
    });
  });

  it.each([
    ['a connector the registry leaves out', [{ provider: 'acme.docbox', grants: [] }], undefined, /acme\.docbox: absent from registry\.connectors/],
    ['a registry row no connector declares', undefined, [{ provider: 'acme.docbox', grants: [] }], /registry\.connectors acme\.docbox: no connector declares it/],
    ['grants that differ', [{ provider: 'acme.docbox', grants: [] }], [{ provider: 'acme.docbox', grants: ['documents:land'] }], /acme\.docbox: its grants disagree/],
  ])('refuses connectors and registry.connectors that disagree: %s', (_, connectors, registered, message) => {
    const registry = { permissions: [{ key: 'documents:land' as PermissionKey, description: 'land', declaredBy: [] }], connectors: registered as never };
    expect(pushedConnectorProblems({ connectors: connectors as never, registry })).toEqual([expect.stringMatching(message)]);
  });

  it('holds registry.connectors to declared, unreserved keys, one row per provider', () => {
    const base = {
      permissions: [
        { key: 'documents:land', description: 'land', declaredBy: ['@acme/a'] },
        { key: 'assistant:run', description: 'run', declaredBy: ['@acme/a'], holder: 'system' },
      ],
      roles: [],
    };
    const row = { provider: 'acme.docbox', grants: ['documents:land'] };
    expect(pushedPermissionRegistry.safeParse({ ...base, connectors: [row] }).success).toBe(true);
    expect(pushedPermissionRegistry.safeParse({ ...base, connectors: [{ ...row, grants: ['ghost:key'] }] }).success).toBe(false);
    expect(pushedPermissionRegistry.safeParse({ ...base, connectors: [{ ...row, grants: ['assistant:run'] }] }).success).toBe(false);
    expect(pushedPermissionRegistry.safeParse({ ...base, connectors: [row, row] }).success).toBe(false);
    expect(pushedPermissionRegistry.safeParse({ ...base, connectors: [{ ...row, provider: 'scrive' }] }).success).toBe(false);
  });
});

describe('a connector that reaches the address its customer types in (D-98, #4846)', () => {
  const url = { key: 'endpoint', label: 'Server address', secret: false, reaches: true };
  const key = { key: 'accessKey', label: 'Access key', secret: true, sentTo: { hosts: [] } };
  const decl = (...fields: unknown[]) => verticalConnectorDeclaration.safeParse({ ...DECL, fields: [...fields, key] });

  it('is declared by one required field that is not secret', () => {
    expect(decl(url).success).toBe(true);
    expect(typedHostFieldOf(decl(url).data!)?.key).toBe('endpoint');
    expect(typedHostFieldOf(decl({ ...url, reaches: undefined }).data!)).toBeUndefined();
  });

  it.each([
    ['a secret field', [{ ...url, secret: true, sentTo: { hosts: [] } }], /'endpoint' .* cannot be secret/],
    ['an optional field', [{ ...url, optional: true }], /'endpoint' .* cannot be optional/],
    ['two fields', [url, { ...url, key: 'mirror' }], /one typed address, and 'endpoint' and 'mirror' both declare it/],
    ['anything but true', [{ ...url, reaches: false }], /expected true/],
  ])('refuses %s', (_, fields, message) => {
    expect(decl(...fields).error?.issues.map((i) => i.message)).toEqual([expect.stringMatching(message)]);
  });

  it('is refused at push unless the registry the digest covers says it too, either way round', () => {
    const push = (field: object, row: object) =>
      pushedConnectorProblems({
        connectors: [{ provider: 'acme.docbox' as never, grants: [], fields: [field, key] as never }],
        registry: { permissions: [], connectors: [{ provider: 'acme.docbox', grants: [], ...row }] as never },
      });
    const plain = { key: 'endpoint', label: 'Server address', secret: false };
    expect(push(url, { reachesTypedHost: true })).toEqual([]);
    expect(push(plain, {})).toEqual([]);
    for (const problems of [push(url, {}), push(plain, { reachesTypedHost: true })]) {
      expect(problems).toEqual([expect.stringMatching(/acme\.docbox: whether it reaches a typed address .* disagrees/)]);
    }
  });

  it('is itemised in the permission diff, as are the grants beside it', () => {
    const reg = (...connectors: NonNullable<RegistryLike['connectors']>[number][]): RegistryLike & Record<string, unknown> => ({ permissions: [], roles: [], entityGrants: [], connectors });
    const row = { provider: 'acme.docbox', grants: ['documents:land'] };
    const said = (from: RegistryLike & Record<string, unknown>, to: RegistryLike & Record<string, unknown>) => {
      const diff = diffRegistries(from, to);
      expect(unitemisedRegistryChanges(from, to, diff)).toEqual([]);
      return [hasRegistryChange(diff), registryDirection(diff), ...diff.connectorChanges.map(connectorNote)];
    };
    const typed = { ...row, reachesTypedHost: true as const };
    expect(said(reg(row), reg(row))).toEqual([false, 'none']);
    expect(said(reg(row), reg(typed))).toEqual([true, 'adds', 'acme.docbox: may call the server whose address the person connecting types in']);
    expect(said(reg(typed), reg(row))).toEqual([true, 'removes', 'acme.docbox: may no longer call an address typed in by the person connecting']);
    expect(said(reg(), reg(typed))).toEqual([true, 'adds', 'acme.docbox: new, its connections hold documents:land; may call the server whose address the person connecting types in']);
    expect(said(reg(typed), reg())).toEqual([true, 'removes', 'acme.docbox is no longer a connector of this app']);
    expect(said(reg(row), reg({ ...row, grants: ['documents:read'] }))).toEqual([true, 'mixed', 'acme.docbox: its connections now also hold documents:read; its connections no longer hold documents:land']);
  });
});

describe('first-party connector scripts (docs/rfc/connector-scripts.md)', () => {
  it('takes the same roles for a plain slug only, and a per-call config only there', () => {
    const candidate = { role: 'probe-candidate', provider: 'bolagsverket', secret: { clientId: 'c' }, config: { environment: 'test' } };
    expect(connectorScriptCallRequest.safeParse(candidate).success).toBe(true);
    expect(connectorScriptCallRequest.safeParse({ ...candidate, provider: 'acme.docbox' }).success).toBe(false);
    // The vertical call is unchanged: a dotted provider, and nothing beside the credential.
    expect(connectorCallRequest.safeParse({ ...candidate, provider: 'acme.docbox' }).success).toBe(false);
    expect(connectorCallRequest.safeParse({ role: 'probe-candidate', provider: 'bolagsverket', secret: {} }).success).toBe(false);
    const tooMany = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, 'v']));
    expect(connectorScriptCallRequest.safeParse({ ...candidate, config: tooMany }).success).toBe(false);
  });

  it('takes a console activity read (#3377): connection-level, its switches required, a config only on a first-party call', () => {
    const connection = { id: '01HZ0000000000000000000009', tenantId: '01HZ0000000000000000000000', vertical: 'todo', provider: 'scrive', externalAccountRef: null, expiresAt: null, secret: {} };
    const activity = { role: 'activity', provider: 'scrive', connection, state: [], source: 'provider', live: false, config: { baseUrl: 'https://scrive.example' } };
    expect(connectorScriptCallRequest.parse(activity)).toMatchObject({ role: 'activity', source: 'provider', live: false });
    expect(isConnectionLevelConnectorRole('activity')).toBe(true);
    const { source: _source, ...unsaid } = activity;
    expect(connectorScriptCallRequest.safeParse(unsaid).success).toBe(false);
    const { config: _config, ...bare } = activity;
    const vertical = { ...bare, provider: 'acme.docbox', connection: { ...connection, provider: 'acme.docbox' } };
    expect(connectorCallRequest.safeParse(vertical).success).toBe(true);
    expect(connectorCallRequest.safeParse({ ...vertical, config: {} }).success).toBe(false);
  });

  it('takes a send of one message (#3377): connection-level, attachments named not carried, a config only on a first-party call', () => {
    const connection = { id: '01HZ0000000000000000000009', tenantId: '01HZ0000000000000000000000', vertical: 'todo', provider: 'microsoft365', externalAccountRef: null, expiresAt: null, secret: {} };
    const message = {
      from: { email: 'billing@acme.example', name: 'Acme' },
      to: [{ email: 'customer@example.com' }],
      subject: 'Invoice',
      html: '<p>Attached.</p>',
      text: 'Attached.',
      attachments: [{ filename: 'invoice.pdf', contentType: 'application/pdf', size: 1024 }],
    };
    const send = { role: 'send', provider: 'microsoft365', connection, message, state: [], config: { graphBase: 'https://graph.example' } };
    expect(connectorScriptCallRequest.parse(send)).toMatchObject({ role: 'send', message: { subject: 'Invoice' } });
    expect(isConnectionLevelConnectorRole('send')).toBe(true);
    // Bytes never ride in the call, and a message with no recipient or a scope named is not a send.
    const carried = { ...message, attachments: [{ ...message.attachments[0], content: 'JVBERi0=' }] };
    expect(connectorScriptCallRequest.safeParse({ ...send, message: carried }).success).toBe(false);
    expect(connectorScriptCallRequest.safeParse({ ...send, message: { ...message, to: [] } }).success).toBe(false);
    expect(connectorScriptCallRequest.safeParse({ ...send, scopeId: '01HZ0000000000000000000001' }).success).toBe(false);
    const { config: _config, ...bare } = send;
    const vertical = { ...bare, provider: 'acme.mailer', connection: { ...connection, provider: 'acme.mailer' } };
    expect(connectorCallRequest.safeParse(vertical).success).toBe(true);
    expect(connectorCallRequest.safeParse({ ...vertical, config: {} }).success).toBe(false);
    expect(connectorSendResult.safeParse({ delivered: [], queued: ['customer@example.com'], bounced: [] }).success).toBe(true);
    expect(connectorSendResult.safeParse({ delivered: [], queued: [], bounced: [], extra: 1 }).success).toBe(false);
  });

  it('takes a reconcile of one record (#3377): scoped, naming its scope and record, a config only on a first-party call', () => {
    const connection = { id: '01HZ0000000000000000000009', tenantId: '01HZ0000000000000000000000', vertical: 'todo', provider: 'scrive', externalAccountRef: null, expiresAt: null, secret: {} };
    const reconcile = { role: 'reconcile', provider: 'scrive', connection, scopeId: '01HZ0000000000000000000001', record: 'instance-1', state: [], config: { baseUrl: 'https://scrive.example' } };
    expect(connectorScriptCallRequest.parse(reconcile)).toMatchObject({ role: 'reconcile', record: 'instance-1' });
    expect(isConnectionLevelConnectorRole('reconcile')).toBe(false);
    const { scopeId: _scope, ...unscoped } = reconcile;
    expect(connectorScriptCallRequest.safeParse(unscoped).success).toBe(false);
    expect(connectorScriptCallRequest.safeParse({ ...reconcile, record: '' }).success).toBe(false);
    const { config: _config, ...bare } = reconcile;
    const vertical = { ...bare, provider: 'acme.docbox', connection: { ...connection, provider: 'acme.docbox' } };
    expect(connectorCallRequest.safeParse(vertical).success).toBe(true);
    expect(connectorCallRequest.safeParse({ ...vertical, config: {} }).success).toBe(false);
  });

  it('takes a checkout (#3377) for a connection of the provider it names, as every other role', () => {
    const connection = { id: '01HZ0000000000000000000009', tenantId: '01HZ0000000000000000000000', vertical: 'shop', provider: 'stripe', externalAccountRef: null, expiresAt: null, secret: {} };
    const ask = { reference: 'order-1', currency: 'SEK', lines: [{ name: 'Mug', quantity: 1, unitAmount: '10' }], successUrl: 'https://shop.example.com/paid', cancelUrl: 'https://shop.example.com/cart' };
    const checkout = { role: 'checkout', provider: 'stripe', connection, scopeId: '01HZ0000000000000000000001', checkout: ask, state: [] };
    expect(connectorScriptCallRequest.parse(checkout)).toMatchObject({ role: 'checkout', checkout: { reference: 'order-1' } });
    const scrive = { ...connection, provider: 'scrive' };
    for (const call of [checkout, { role: 'probe', provider: 'stripe', connection, state: [] }]) {
      const parsed = connectorScriptCallRequest.safeParse({ ...call, connection: scrive });
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues[0]).toMatchObject({ path: ['connection', 'provider'], message: 'the connection is for scrive, not stripe' });
    }
  });

  it("keeps a prepare (#3377) out of what the router sends a script, since its answer carries a credential", () => {
    const prepare = { role: 'prepare', provider: 'woocommerce', candidate: { consumerSecret: 'made-up-secret' }, previous: { consumerSecret: 'made-up-held' } };
    expect(connectorPrepareCall.parse(prepare)).toEqual(prepare);
    expect(connectorPrepareCall.safeParse({ ...prepare, connection: {} }).success).toBe(false);
    expect(connectorScriptCallRequest.safeParse(prepare).success).toBe(false);
    const refused = (() => { try { return connectorScriptCallBody(prepare); } catch (e) { return e as Error; } })();
    expect(refused).toBeInstanceOf(Error);
    expect(String(refused)).not.toContain('made-up');
  });

  it("reads a prepare's answer as a credential to store or a refusal, never both", () => {
    const secret = { consumerSecret: 'made-up-secret' };
    const refusal = { status: 422, error: 'the store refused the key' };
    for (const answer of [{ secret }, { secret, expiresAt: null }, { refusal }]) expect(connectorPrepareResult.parse(answer)).toEqual(answer);
    for (const answer of [{ secret, refusal }, { refusal: { ...refusal, status: 500 } }, null]) expect(connectorPrepareResult.safeParse(answer).success).toBe(false);
  });

  it('carries a per-call config on a whole-connection sweep (#3377), only on a first-party call', () => {
    const connection = { id: '01HZ0000000000000000000009', tenantId: '01HZ0000000000000000000000', vertical: 'todo', provider: 'planima', externalAccountRef: null, expiresAt: null, secret: {} };
    const binding = { scopeId: '01HZ0000000000000000000001', operation: 'maintenance/record-plan', permission: 'plan:record', options: {}, declared: {}, boundAt: '2026-06-01T00:00:00.000Z' };
    const sweep = { role: 'sweep-connection', provider: 'planima', connection, bindings: [binding], state: [], config: { apiBase: 'https://planima.example' } };
    expect(connectorScriptCallRequest.parse(sweep)).toMatchObject({ role: 'sweep-connection', config: { apiBase: 'https://planima.example' } });
    const { config: _config, ...bare } = sweep;
    expect(connectorScriptCallRequest.safeParse(bare).success).toBe(true);
    const vertical = { ...bare, provider: 'acme.docbox', connection: { ...connection, provider: 'acme.docbox' } };
    expect(connectorCallRequest.safeParse(vertical).success).toBe(true);
    expect(connectorCallRequest.safeParse({ ...vertical, config: {} }).success).toBe(false);
  });

  it('carries a per-call config on a dispatch and a bind too (#3377), never on a vertical’s', () => {
    const connection = { id: '01HZ0000000000000000000009', tenantId: '01HZ0000000000000000000000', vertical: 'todo', provider: 'bolagsverket', externalAccountRef: null, expiresAt: null, secret: {} };
    const event = {
      id: '01HZ000000000000000000000E',
      type: 'bolagsverket.organisation-lookup-requested',
      schemaVersion: 1,
      tenantId: connection.tenantId,
      scopeId: '01HZ0000000000000000000001',
      entity: { entityType: 'customer', entityId: 'c-1' },
      piiClass: 'none',
      actor: '01HZ000000000000000000000A',
      occurredAt: '2026-12-01T09:00:00.000Z',
      payload: {},
    };
    const dispatch = { role: 'dispatch', provider: 'bolagsverket', connection, scopeId: event.scopeId, binding: null, event, state: [], config: { environment: 'test' } };
    expect(connectorScriptCallRequest.parse(dispatch)).toMatchObject({ role: 'dispatch', config: { environment: 'test' } });
    const { config: _, ...bare } = dispatch;
    expect(connectorScriptCallRequest.safeParse(bare).success).toBe(true);
    // Held to the same bound as a probe's.
    const tooMany = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, 'v']));
    expect(connectorScriptCallRequest.safeParse({ ...dispatch, config: tooMany }).success).toBe(false);
    // A first-party bind carries the deployment's configuration beside its options (which hosts they
    // resolve against); a vertical's bind and dispatch carry none at all.
    const bind = { role: 'bind', provider: 'bolagsverket', connection, scopeId: event.scopeId, options: {}, config: { environment: 'test' } };
    expect(connectorScriptCallRequest.parse(bind)).toMatchObject({ role: 'bind', config: { environment: 'test' } });
    const verticalConnection = { ...connection, provider: 'acme.docbox' };
    expect(connectorCallRequest.safeParse({ ...bind, provider: 'acme.docbox', connection: verticalConnection }).success).toBe(false);
    const { config: _bindConfig, ...bareBind } = bind;
    expect(connectorCallRequest.safeParse({ ...bareBind, provider: 'acme.docbox', connection: verticalConnection }).success).toBe(true);
    const vertical = { ...bare, provider: 'acme.docbox', connection: { ...connection, provider: 'acme.docbox' } };
    expect(connectorCallRequest.safeParse(vertical).success).toBe(true);
    expect(connectorCallRequest.safeParse({ ...vertical, config: { environment: 'test' } }).success).toBe(false);
  });

  it('carries a per-call config on a first-party sweep (#3377), bounded as a dispatch is, and never on a vertical’s', () => {
    const connection = { id: '01HZ0000000000000000000009', tenantId: '01HZ0000000000000000000000', vertical: 'books', provider: 'fortnox', externalAccountRef: '123456', expiresAt: null, secret: {} };
    const binding = { scopeId: '01HZ0000000000000000000001', operation: 'ledger/record-period', permission: 'ledger:record', options: {}, declared: {}, boundAt: '2026-12-01T09:00:00.000Z' };
    const sweep = { role: 'sweep', provider: 'fortnox', connection, binding, state: [], config: { apiBase: 'https://api.stub.example' } };
    expect(connectorScriptCallRequest.parse(sweep)).toMatchObject({ role: 'sweep', config: { apiBase: 'https://api.stub.example' } });
    const { config: _, ...bare } = sweep;
    expect(connectorScriptCallRequest.safeParse(bare).success).toBe(true);
    const tooMany = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, 'v']));
    expect(connectorScriptCallRequest.safeParse({ ...sweep, config: tooMany }).success).toBe(false);
    const vertical = { ...bare, provider: 'acme.docbox', connection: { ...connection, provider: 'acme.docbox' } };
    expect(connectorCallRequest.safeParse(vertical).success).toBe(true);
    expect(connectorCallRequest.safeParse({ ...vertical, config: {} }).success).toBe(false);
  });

  it('targets only a reserved script name, with at least one egress host', () => {
    const target = { script: connectorScriptName('bolagsverket'), tenantId: '01HZ0000000000000000000000', hosts: ['gw.api.bolagsverket.se'] };
    expect(connectorScriptCallTarget.safeParse(target).success).toBe(true);
    expect(connectorScriptCallTarget.safeParse({ ...target, script: 'meridian-01hz' }).success).toBe(false);
    expect(connectorScriptCallTarget.safeParse({ ...target, hosts: [] }).success).toBe(false);
  });
});

describe('a failed call answer (#3377)', () => {
  const failed = { ok: false, refused: false, error: 'Bolagsverket organisation lookup failed: 403', uses: [] };

  it('carries the status, origin and code the drain reads off a throw, all optional', () => {
    expect(connectorCallResponse.safeParse(failed).success).toBe(true);
    expect(connectorCallResponse.safeParse({ ...failed, status: 403, origin: 'provider' }).success).toBe(true);
    expect(connectorCallResponse.safeParse({ ...failed, status: 403, origin: 'platform', code: 'permission_denied' }).success).toBe(true);
    // A code says the platform refused, so beside any other origin it is a contradiction.
    expect(connectorCallResponse.safeParse({ ...failed, origin: 'provider', code: 'permission_denied' }).success).toBe(false);
    expect(connectorCallResponse.safeParse({ ...failed, code: 'permission_denied' }).success).toBe(false);
    // Only an HTTP status, and only an origin and code the platform's own vocabularies name.
    expect(connectorCallResponse.safeParse({ ...failed, status: 0 }).success).toBe(false);
    expect(connectorCallResponse.safeParse({ ...failed, origin: 'tenant' }).success).toBe(false);
    expect(connectorCallResponse.safeParse({ ...failed, origin: 'platform', code: 'refused' }).success).toBe(false);
  });

  it('carries the permission key of a platform refusal, and of nothing else', () => {
    expect(connectorCallResponse.safeParse({ ...failed, status: 403, origin: 'platform', code: 'permission_denied', permission: 'protocol:read' }).success).toBe(true);
    expect(connectorCallResponse.safeParse({ ...failed, origin: 'provider', permission: 'protocol:read' }).success).toBe(false);
    expect(connectorCallResponse.safeParse({ ...failed, origin: 'platform', permission: 'not a key' }).success).toBe(false);
  });
});

describe('an answer that lands (#3377)', () => {
  const ok = { ok: true, result: null, state: [], uses: [] };
  const landing = { operation: 'shop/record-payment', input: { status: 'paid' } };

  it('carries landings and the rows they hold, bounded in count, size and repeats', () => {
    expect(connectorCallResponse.safeParse({ ...ok, land: [landing], holds: [{ key: 'stripe:binding:s1', expected: null }] }).success).toBe(true);
    expect(connectorCallResponse.safeParse({ ...ok, land: Array.from({ length: CONNECTOR_CALL_MAX_LANDINGS + 1 }, () => landing) }).success).toBe(false);
    expect(connectorCallResponse.safeParse({ ...ok, land: [{ ...landing, input: 'x'.repeat(CONNECTOR_CALL_STATE_MAX_BYTES) }] }).success).toBe(false);
    expect(connectorCallResponse.safeParse({ ...ok, land: [{ operation: '', input: null }] }).success).toBe(false);
    // Named as a binding names it: any `module/operation` a binding admits, however long.
    expect(connectorCallResponse.safeParse({ ...ok, land: [{ operation: `shop/${'a'.repeat(300)}`, input: null }] }).success).toBe(true);
    expect(connectorCallResponse.safeParse({ ...ok, land: [{ operation: 'no-slash', input: null }] }).success).toBe(false);
    expect(connectorCallResponse.safeParse({ ...ok, holds: [{ key: 'k', expected: 1 }, { key: 'k', expected: 2 }] }).success).toBe(false);
  });

  // D-73's Bolagsverket pilot: a lookup on its script lands a refused credential's outcome, then fails, as it does in process.
  it('carries what a failed dispatch landed before it failed, bounded as an answer\'s landings are', () => {
    const failed = { ok: false, refused: true, error: 'token mint failed', uses: [], status: 401, origin: 'provider' };
    expect(connectorCallResponse.safeParse({ ...failed, land: [landing] }).success).toBe(true);
    expect(connectorCallResponse.safeParse({ ...failed, land: Array.from({ length: CONNECTOR_CALL_MAX_LANDINGS + 1 }, () => landing) }).success).toBe(false);
    expect(connectorCallResponse.safeParse({ ...failed, land: [{ operation: 'no-slash', input: null }] }).success).toBe(false);
  });
});

describe('connectorCallFailureOf: a throw read as the drain reads it (#3377)', () => {
  const providerError = Object.assign(new Error('Scrive answered 409'), { name: 'ScriveApiError', status: 409, code: 'invalid_invitation_delivery_info' });
  const verticalRefusal = Object.assign(new Error('permission denied: protocol:read'), { name: 'ControlPlaneError', status: 403 });
  const coded = Object.assign(new Error('permission denied: organisation:record'), { name: 'PermissionDenied', status: 403, permission: 'organisation:record' });

  it.each([
    ["a provider's status, its own code no taxonomy code", providerError, { status: 409, origin: 'provider' }],
    ["the vertical's refusal of a platform call, its key left in the message", verticalRefusal, { status: 403, origin: 'platform' }],
    ["a coded refusal, with the permission key it holds", coded, { status: 403, origin: 'platform', code: 'permission_denied', permission: 'organisation:record' }],
    // The drain reads any numeric status as the provider's; 0 is no HTTP status, so none is carried.
    ['a transport failure carrying status 0, as the drain reads it', Object.assign(new Error('socket hang up'), { status: 0 }), { origin: 'provider' }],
    ['a thrown string', 'no', { origin: 'unknown' }],
    // #2102: a throttle's wait rides with its status, and one past a day is clamped to the day.
    ["a provider's throttle, with the wait it asked for", Object.assign(new Error('throttled'), { status: 429, retryAfter: 30 }), { status: 429, origin: 'provider', retryAfterSeconds: 30 }],
    ['a wait of two days', Object.assign(new Error('throttled'), { status: 503, retryAfter: 172_800 }), { status: 503, origin: 'provider', retryAfterSeconds: 86_400 }],
  ])('reads %s', (_, thrown, facts) => {
    expect(connectorCallFailureOf(thrown)).toEqual(facts);
    // Spread into a failed answer, it is one the contract admits.
    expect(connectorCallResponse.safeParse({ ok: false, refused: false, error: 'failed', uses: [], ...connectorCallFailureOf(thrown) }).success).toBe(true);
  });

  it("reads a typed refusal's code, and the permission key its problem extensions name", () => {
    expect(connectorCallFailureOf(substratError('permission_denied', 'permission denied: protocol:read', { permission: 'protocol:read' }))).toEqual({
      status: 403,
      origin: 'platform',
      code: 'permission_denied',
      permission: 'protocol:read',
    });
  });
});

describe("a first-party scope's sweep, placed on a script (§5.1)", () => {
  const sweep = {
    role: 'sweep',
    provider: 'ics',
    connection: { id: '01JDV6QZ1H9F8X3K2M4N5P6R7S', tenantId: '01JDV6QZ1H9F8X3K2M4N5P6R70', vertical: 'todo', provider: 'ics', externalAccountRef: null, expiresAt: null, secret: { url: 'https://example.test/feed.ics' } },
    binding: { scopeId: '01JDV6QZ1H9F8X3K2M4N5P6R71', operation: 'calendar/land', permission: 'calendar:land', options: {}, declared: {}, boundAt: '2026-12-01T00:00:00.000Z' },
    state: [],
  };
  const door = { id: 'AAAAAAAAAAAAAAAAAAAAAA', envelope: 'e', signature: 's' };

  it('takes a door and a credential binding as optional additions: a sweep that carries neither parses as it always did', () => {
    expect(connectorScriptCallRequest.safeParse(sweep).success).toBe(true);
    expect(connectorScriptCallRequest.safeParse({ ...sweep, door, credentialBinding: { url: { hosts: ['example.test'], methods: ['GET'] } } }).success).toBe(true);
    // Strict still: a field it does not name is refused, as a script built before these fields refuses a sweep that carries them.
    expect(connectorScriptCallRequest.safeParse({ ...sweep, door, extra: 1 }).success).toBe(false);
  });

  it("declares a script's sweep door as an optional word, absent meaning no", () => {
    expect(connectorScriptDescription.parse({ provider: 'ics', credentialBinding: true })).toEqual({ provider: 'ics', credentialBinding: true });
    expect(connectorScriptDescription.parse({ provider: 'ics', credentialBinding: true, sweepDoor: true })).toMatchObject({ sweepDoor: true });
  });

  it("lets a failed call name the host a request was sent on to, and nothing but a host", () => {
    const failed = { ok: false, refused: false, error: 'moved', uses: [], status: 403 };
    expect(connectorCallResponse.safeParse(failed).success).toBe(true);
    expect(connectorCallResponse.safeParse({ ...failed, hop: { host: 'cal.moved.example' } }).success).toBe(true);
    for (const host of ['https://cal.moved.example', 'cal.moved.example/x', 'cal.moved.example:8443', 'Cal.Moved.Example', '']) {
      expect(connectorCallResponse.safeParse({ ...failed, hop: { host } }).success, host).toBe(false);
    }
    expect(connectorCallResponse.safeParse({ ...failed, hop: { host: 'cal.moved.example', path: '/x' } }).success).toBe(false);
  });
});
