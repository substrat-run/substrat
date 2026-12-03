// The CF_API_TOKEN permission probes `scripts/secrets.mjs status` runs (#3814): a token without
// Account → Containers → Edit is reported before a tenant's push meets it as a bare 403.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probeTokenPermissions } from '../scripts/secrets.mjs';

const answering = (status) => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init });
    return new Response('{"success":false,"errors":[{"code":10000,"message":"Authentication error"}]}', { status });
  };
  return { calls, fetchFn };
};

test('a 403 from the Containers API names the permission the token lacks', async () => {
  const { calls, fetchFn } = answering(403);
  const [r] = await probeTokenPermissions({ token: 'tok', accountId: 'acct', fetchFn });
  assert.equal(r.ok, false);
  assert.equal(r.message, 'CF_API_TOKEN lacks Account → Containers → Edit (needed by D-85 container passes) (403)');
  // One read-only call, carrying the token, listing at most one application.
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.cloudflare.com/client/v4/accounts/acct/containers/applications?per_page=1');
  assert.equal(calls[0].init.method, undefined);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer tok');
});

test('a token the API answers passes; another status is reported as itself, not as a permission', async () => {
  assert.deepEqual(await probeTokenPermissions({ token: 't', accountId: 'a', fetchFn: answering(200).fetchFn }), [{ what: 'Containers', ok: true }]);
  const [r] = await probeTokenPermissions({ token: 't', accountId: 'a', fetchFn: answering(500).fetchFn });
  assert.deepEqual(r, { what: 'Containers', ok: false, message: 'Containers: the probe answered 500' });
});
