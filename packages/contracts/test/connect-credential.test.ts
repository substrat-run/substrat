import { describe, expect, it } from 'vitest';
import { connectCredentialRequest, connectCredentialUrl } from '../src/connect-intent.js';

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
