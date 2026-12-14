// Operator-only setup for a fresh test installation. Never print tokens,
// client credentials, or error bodies from either service.
import { readFileSync, writeFileSync } from 'node:fs';
import { SHARED_ISSUER_CONFIG_KEY } from '@substrat-run/contracts';
import { registerOidcClient } from '../../../packages/oidc-rp/dist/register.js';

const [, , action, origin, file] = process.argv;
function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function run() {
  check(['stage', 'apply'].includes(action) && file && new URL(origin).origin === origin && origin.startsWith('https://'),
    'Expected stage|apply, trusted HTTPS control-plane origin and setup JSON');
  const { regionId, tenantId, baseDomain, issuerScope, appScope, ownerEmail } = JSON.parse(readFileSync(file, 'utf8'));
  check([tenantId, issuerScope, appScope].every(id => typeof id === 'string' && /^[0-9A-Z]{26}$/.test(id)) &&
    issuerScope !== appScope && /^[a-z0-9.-]+$/.test(baseDomain) && typeof ownerEmail === 'string' && ownerEmail.includes('@'),
    'Check tenant, scopes, base domain and owner email');
  const token = readFileSync(0, 'utf8').trim();
  check(token && !/\s/.test(token), 'Expected a staff bearer on stdin');
  async function api(path, entries) {
    const response = await fetch(origin + '/api/' + path, {
      method: entries ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: entries ? JSON.stringify({ entries }) : undefined,
    });
    check(response.ok, 'Control-plane request failed (' + response.status + ')');
    return response.json();
  }
  const { regions, placements } = await api('regions');
  check(regions.some(r => r.id === regionId && r.baseDomain === baseDomain), 'Check registered region');
  const tenant = 'tenants/' + tenantId;
  const scope = id => tenant + '/scopes/' + id;
  for (const [vertical, id] of [['auth-server', issuerScope], ['meridian', appScope]]) {
    const current = await api(scope(id));
    check(placements.some(p => p.tenantId === tenantId && p.regionId === regionId && p.vertical === vertical) &&
      current.id === id && current.tenantId === tenantId && current.vertical === vertical &&
      current.status === 'active' && current.jurisdiction === 'global' && !current.forkedFrom && current.kind !== 'preview',
    'Check active primary placement for ' + vertical);
  }
  const issuer = 'https://issuer.' + baseDomain;
  const app = 'https://meridian.' + baseDomain;
  const seat = await api(scope(appScope) + '/owner-seat');
  check(seat.owner && !seat.peopleFrom, 'Check original owner seat');
  const entitlements = await api(tenant + '/entitlements');
  const seed = { tenantId, scopeId: appScope, issuer, owner: seat.owner, ownerEmail, entitlements };
  const path = file + '.seat';
  if (action === 'stage') {
    writeFileSync(path, JSON.stringify(seed), { flag: 'wx', mode: 0o600 });
    console.log('Stage the .seat file under adopt/' + tenantId + '/' + appScope);
    return;
  }
  check(readFileSync(path, 'utf8') === JSON.stringify(seed), 'Seat changed since staging');
  const client = await registerOidcClient(issuer, { appName: 'Meridian', redirectUri: app + '/api/auth/callback' },
    (url, init) => {
      check(new URL(url).origin === issuer, 'Unexpected issuer endpoint');
      return fetch(url, { ...init, redirect: 'error' });
    });
  const resources = await api(scope(issuerScope) + '/configure', [
    { key: 'substrat:resources:' + appScope, value: JSON.stringify([app + '/api/mcp']) },
  ]);
  check(resources.applied === 1, 'Resource delivery failed');
  const auth = await api(scope(appScope) + '/configure', [
    { key: 'substrat:auth', value: JSON.stringify({ mode: 'oidc', issuer, ...client }) },
    { key: SHARED_ISSUER_CONFIG_KEY, value: 'true' },
  ]);
  check(auth.applied === 2, 'Sign-in delivery failed');
  console.log('Configuration delivered. Verify the reservation and browser sign-in before removing the staged record.');
}

run().catch(() => {
  console.error('Adoption failed. Check setup inputs, staff access, placements, staged seat and issuer readiness.');
  process.exitCode = 1;
});
