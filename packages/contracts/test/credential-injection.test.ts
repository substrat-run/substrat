import { describe, expect, it } from 'vitest';
import {
  credentialBodyMarker,
  credentialInjectionScheme,
  credentialRefHeader,
  credentialResolution,
  connectorFieldInjection,
  injectedHeader,
  pairedCredential,
  parseCredentialRef,
} from '../src/credential-injection.js';

/**
 * The injection contract (#3476): what app code may name, and what a resolver may answer. The
 * refusals are the point — a reference that names a tenant, a scheme that writes `Host` or a
 * platform header, a value that would end a header line.
 */
describe('credential references', () => {
  it('round-trips a reference through its header', () => {
    const ref = { provider: 'acme.crm', field: 'apiKey', account: 'company-1' };
    expect(parseCredentialRef(credentialRefHeader(ref))).toEqual(ref);
  });

  it.each([
    ['not JSON', 'acme.crm/apiKey'],
    ['a tenant in the reference', JSON.stringify({ provider: 'acme.crm', field: 'apiKey', tenantId: 't2' })],
    ['a field that is not an identifier', JSON.stringify({ provider: 'acme.crm', field: 'api key' })],
    ['an uppercase provider', JSON.stringify({ provider: 'Acme.crm', field: 'apiKey' })],
    ['an empty header', ''],
    ['an oversized header', JSON.stringify({ provider: 'acme.crm', field: 'apiKey', account: 'a'.repeat(600) })],
  ])('refuses %s', (_name, value) => {
    expect(parseCredentialRef(value)).toBeNull();
  });
});

describe('injection schemes', () => {
  it('writes a bearer token into authorization, and a named header verbatim', () => {
    expect(injectedHeader({ as: 'bearer' }, 'tok')).toEqual({ name: 'authorization', value: 'Bearer tok' });
    expect(injectedHeader({ as: 'header', name: 'x-api-key' }, 'tok')).toEqual({ name: 'x-api-key', value: 'tok' });
  });

  it.each(['host', 'cookie', 'content-length', 'x-substrat-credential', 'x-substrat-egress', 'cf-connecting-ip', 'X-Api-Key'])(
    'never injects into %s',
    (name) => {
      expect(credentialInjectionScheme.safeParse({ as: 'header', name }).success).toBe(false);
    },
  );
});

describe('a secret behind its login', () => {
  it('joins the two as they are, or as HTTP Basic over their UTF-8 bytes', () => {
    expect(pairedCredential('plain', 'office', 's:3 cret')).toEqual({ ok: true, value: 'office:s:3 cret' });
    // RFC 7617's own two examples: §2, and §2.1 with a character outside ASCII.
    expect(pairedCredential('basic', 'Aladdin', 'open sesame')).toEqual({ ok: true, value: 'Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ==' });
    expect(pairedCredential('basic', 'test', '123\u00a3')).toEqual({ ok: true, value: 'Basic dGVzdDoxMjPCow==' });
  });

  it.each([
    ['a login with a colon', 'of:fice', 'hunter2', /holds a colon/],
    ['a login with a line break', 'office\n', 'hunter2', /control character/],
    ['a secret with a line break', 'office', 'hunter2\r\nx: 1', /control character/],
  ])('refuses %s in both encodings, naming neither value', (_name, login, secret, why) => {
    for (const encoding of ['plain', 'basic'] as const) {
      const refused = pairedCredential(encoding, login, secret);
      expect(refused).toEqual({ ok: false, problem: expect.stringMatching(why) });
      expect(JSON.stringify(refused)).not.toMatch(/fice|hunter2/);
    }
  });

  it('is a declaration, never a scheme the fence is answered', () => {
    const pair = { as: 'pair', name: 'authorization', login: 'user', encoding: 'plain' };
    expect(connectorFieldInjection.parse(pair)).toEqual(pair);
    expect(connectorFieldInjection.safeParse({ ...pair, name: 'cookie' }).success).toBe(false);
    expect(credentialInjectionScheme.safeParse(pair).success).toBe(false);
  });
});

describe('a secret in a JSON body', () => {
  const json = { as: 'json', member: ['login', 'password'], encodings: ['plain', 'base64'] };

  it('is declared by its member and encodings, and its marker is a name, never a value', () => {
    expect(connectorFieldInjection.parse(json)).toEqual(json);
    expect(credentialBodyMarker('base64')).toBe('substrat-credential:base64');
    for (const wrong of [{ member: [] }, { encodings: [] }, { encodings: ['plain', 'plain'] }, { encodings: ['hex'] }]) {
      expect(connectorFieldInjection.safeParse({ ...json, ...wrong }).success).toBe(false);
    }
    // An outside connector's manifest declares a header scheme alone.
    expect(credentialInjectionScheme.safeParse(json).success).toBe(false);
  });

  it('may begin or end with a space, which a body keeps and a header drops', () => {
    const answer = (scheme: object) => credentialResolution.safeParse({ ok: true, value: ' pass ', binding: { hosts: ['api.example.com'] }, scheme }).success;
    expect([answer(json), answer({ as: 'bearer' })]).toEqual([true, false]);
  });
});

describe('resolutions', () => {
  const ok = { ok: true, value: 'secret-value', binding: { hosts: ['api.example.com'] }, scheme: { as: 'bearer' } };

  it('admits a value, its binding and its scheme', () => {
    expect(credentialResolution.parse(ok)).toEqual(ok);
  });

  it.each([
    ['a value that ends a header line', { ...ok, value: 'tok\r\nx-evil: 1' }],
    ['an empty value', { ...ok, value: '' }],
    ['a binding with an unknown member', { ...ok, binding: { hosts: ['api.example.com'], anywhere: true } }],
    ['a refusal at a non-error status', { ok: false, status: 200, reason: 'no' }],
  ])('refuses %s', (_name, value) => {
    expect(credentialResolution.safeParse(value).success).toBe(false);
  });
});
