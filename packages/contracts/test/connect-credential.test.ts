import { describe, expect, it } from 'vitest';
import { connectCredentialRequest, connectCredentialUrl } from '../src/connect-intent.js';
import { SOURCE_BIND_OPTIONS_ENTRIES_MAX, SOURCE_BIND_OPTIONS_VALUE_MAX, bindOptionsEqual, bindOptionsLines } from '../src/source-bind-options.js';

const field = { key: 'apiKey', label: 'API key', secret: true };

describe('connect-credential request (#3374 (b), #3476)', () => {
  it.each([
    ['a platform provider naming its fields', { provider: 'acme-files', fields: [field] }, true],
    ['a platform provider naming none', { provider: 'acme-files' }, false],
    ['a namespaced provider, its fields left to its declaration', { provider: 'crm.acme' }, true],
    ['a namespaced provider naming fields', { provider: 'crm.acme', fields: [field] }, false],
    ['a namespaced provider naming grants', { provider: 'crm.acme', grants: ['crm:read'] }, false],
    ['a field key twice', { provider: 'acme-files', fields: [field, { ...field, label: 'Again' }] }, false],
    ['a value carried in the request', { provider: 'acme-files', fields: [field], secret: { apiKey: 'x' } }, false],
    ['a request outliving 30 minutes', { provider: 'acme-files', fields: [field], ttlSeconds: 1801 }, false],
  ])('%s', (_what, request, ok) => {
    expect(connectCredentialRequest.safeParse(request).success).toBe(ok);
  });

  it('builds the form URL from path segments', () => {
    expect(connectCredentialUrl('https://cp.example/', { tenantId: 't', scopeId: 's/x', requestId: 'r' })).toBe(
      'https://cp.example/connect-credential/t/s%2Fx/r',
    );
  });
});

describe('bind options on a credential request (#4315 A2)', () => {
  const ask = (bindOptions: unknown) => connectCredentialRequest.safeParse({ provider: 'acme.files', bindOptions });

  it('takes plain values a page can show whole, and shows each one quoted or bare as it is', () => {
    expect(ask({ bucket: 'box', where: { prefix: 'in', depth: 2, open: true } }).success).toBe(true);
    expect(bindOptionsLines({ where: { prefix: 'in', depth: 2 }, bucket: 'say "hi" \\ there', n: 1, s: '1' })).toEqual([
      'bucket: "say \\"hi\\" \\\\ there"',
      'n: 1',
      's: "1"',
      'where.depth: 2',
      'where.prefix: "in"',
    ]);
  });

  it.each([
    ['an array', { roots: ['a', 'b'] }],
    ['null', { bucket: null }],
    ['a number that is not finite', { n: Number.POSITIVE_INFINITY }],
    ['a text too long to show whole', { bucket: 'x'.repeat(SOURCE_BIND_OPTIONS_VALUE_MAX + 1) }],
    ['more values than fit', Object.fromEntries(Array.from({ length: SOURCE_BIND_OPTIONS_ENTRIES_MAX + 1 }, (_, i) => [`k${i}`, i]))],
    ['nesting deeper than shown', { a: { b: { c: { d: 1 } } } }],
    ['a key with a dot, which would read as nesting', { 'a.b': 1 }],
    ['an invisible character, which would have to be marked', { bucket: 'box\u202e' }],
    ['nothing at all', {}],
    ['a key an object assignment would take as its prototype', JSON.parse('{"__proto__": "box"}')],
  ])('refuses %s when the app writes the request, never shows it cut off', (_what, options) => {
    expect(ask(options).success).toBe(false);
    expect(bindOptionsLines(options)).toBeNull();
  });

  it('compares canonically: key order is ignored, keys and types are not', () => {
    expect(bindOptionsEqual({ a: 1, b: { c: 'x' } }, { b: { c: 'x' }, a: 1 })).toBe(true);
    expect(bindOptionsEqual({ a: 1 }, { a: '1' })).toBe(false);
    expect(bindOptionsEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(bindOptionsEqual({ a: 'e\u0301' }, { a: '\u00e9' })).toBe(false);
    expect(bindOptionsEqual({ a: true }, { a: 'true' })).toBe(false);
  });
});
