/**
 * #4806: an app-defined connector's webhook, as its declaration states it and as the platform's call
 * into the app carries a verified delivery.
 */
import { describe, expect, it } from 'vitest';
import {
  CONNECTOR_WEBHOOK_MAX_BODY_BYTES,
  connectorCallRequest,
  connectorWebhookDelivery,
  credentialForCode,
  credentialsTheAppSees,
  isConnectionLevelConnectorRole,
  verticalConnectorDeclaration,
} from '../src/index.js';

const DECL = {
  provider: 'acme.hub',
  label: 'Hub',
  description: 'A code host.',
  fields: [
    { key: 'token', label: 'Token', secret: true, sentTo: { hosts: ['api.hub.example'] } },
    { key: 'signingSecret', label: 'Webhook secret', secret: true, sentTo: { hosts: [] } },
  ],
  grants: [],
  events: [],
  sweeps: true,
  binds: false,
  dispatches: false,
  webhook: { scheme: 'github', secretField: 'signingSecret' },
};

const issues = (d: unknown) => {
  const r = verticalConnectorDeclaration.safeParse(d);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe('a webhook declaration (#4806)', () => {
  it('admits a scheme whose secret is a secret field sent nowhere', () => {
    expect(issues(DECL)).toEqual([]);
  });

  it.each([
    ['names no declared field', { secretField: 'nope' }, undefined, /names no field/],
    ['names a field that is not secret', undefined, { secret: false, sentTo: undefined }, /must be secret/],
    ['names a field that may be sent somewhere', undefined, { sentTo: { hosts: ['api.hub.example'] } }, /sent nowhere/],
    ['names an optional field', undefined, { optional: true }, /cannot be optional/],
    ['names an injected field', undefined, { sentTo: { hosts: ['api.hub.example'] }, injectAs: { as: 'bearer' } }, /sent nowhere|injected/],
  ])('refuses a webhook whose secret %s', (_what, webhook, field, message) => {
    const fields = field ? [DECL.fields[0], { ...DECL.fields[1], ...field }] : DECL.fields;
    const d = { ...DECL, fields, webhook: { ...DECL.webhook, ...webhook } };
    expect(issues(d).join(' | ')).toMatch(message);
  });

  it('refuses a scheme the platform does not verify', () => {
    expect(issues({ ...DECL, webhook: { scheme: 'md5', secretField: 'signingSecret' } })).not.toEqual([]);
  });

  it("lets a connector whose code holds no credential keep the webhook secret un-injected, since the platform alone reads it", () => {
    const fields = [{ ...DECL.fields[0], injectAs: { as: 'bearer' } }, DECL.fields[1]];
    expect(issues({ ...DECL, fields, credential: 'injected' })).toEqual([]);
  });

  it('withholds the webhook secret from the code and from what the app is said to see', () => {
    const decl = verticalConnectorDeclaration.parse(DECL);
    expect(credentialForCode(decl, { token: 't', signingSecret: 's', stray: 'x' })).toEqual({ token: 't' });
    expect(credentialsTheAppSees(decl).map((f) => f.key)).toEqual(['token']);
  });
});

describe('the webhook call (#4806)', () => {
  const BINDING = {
    scopeId: '01HZZZZZZZZZZZZZZZZZZZZZZB',
    operation: 'hub/land-event',
    permission: 'hub:land',
    options: {},
    declared: {},
    boundAt: '2026-12-24T10:00:00.000Z',
  };
  const CALL = {
    role: 'webhook',
    provider: 'acme.hub',
    connection: {
      id: '01HZZZZZZZZZZZZZZZZZZZZZZC',
      tenantId: '01HZZZZZZZZZZZZZZZZZZZZZZA',
      vertical: 'acme-crm',
      provider: 'acme.hub',
      externalAccountRef: null,
      expiresAt: null,
      secret: { token: 't' },
    },
    bindings: [BINDING],
    state: [],
    delivery: { id: 'd-1', scheme: 'github', receivedAt: '2026-12-24T10:00:00.000Z', headers: { 'x-github-event': 'push' }, body: '{}' },
  };

  it('is a connection-level role, parsed with its verified delivery', () => {
    expect(isConnectionLevelConnectorRole('webhook')).toBe(true);
    expect(connectorCallRequest.safeParse(CALL).success).toBe(true);
  });

  it('carries no body over the size the platform admits', () => {
    const body = 'x'.repeat(CONNECTOR_WEBHOOK_MAX_BODY_BYTES + 1);
    expect(connectorWebhookDelivery.safeParse({ ...CALL.delivery, body }).success).toBe(false);
  });
});
