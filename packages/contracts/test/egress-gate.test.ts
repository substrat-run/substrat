import { describe, expect, it } from 'vitest';
import { judgeEgress, type EgressGateRules, type EgressRateKey } from '../src/egress-gate.js';

/**
 * The gate's decision (#3476): three levels of rule, first refusal wins, then a rate limit. A wrong
 * order is quiet — a tenant's allow list that widened an app's surface, or a platform deny list a
 * pre-#303 version slipped past — so each layer is pinned against the one before it.
 */
const rules = (over: Partial<EgressGateRules> = {}): EgressGateRules => ({
  platformDeny: ['metadata.internal', '*.blocked.example'],
  appHosts: ['api.example.com', '*.crm.example'],
  ...over,
});
const get = (hostname: string) => ({ hostname, method: 'GET' });

describe('judgeEgress', () => {
  it.each([
    ['a declared host', get('api.example.com'), rules(), 'allowed'],
    ['a declared wildcard, any case', get('EU.crm.example'), rules(), 'allowed'],
    ['an undeclared host', get('evil.example.net'), rules(), 'undeclared'],
    ['a platform-denied host the app declares', get('a.blocked.example'), rules({ appHosts: ['*.blocked.example'] }), 'platform-denied'],
    ['a platform-denied host from a version with no declaration', get('metadata.internal'), rules({ appHosts: null }), 'platform-denied'],
    ['any other host from a version with no declaration', get('anything.example'), rules({ appHosts: null }), 'unenforced'],
    ['a declared host the tenant denies', get('api.example.com'), rules({ tenant: { deny: ['api.example.com'] } }), 'tenant-denied'],
    ['a declared host outside the tenant allow list', get('eu.crm.example'), rules({ tenant: { allow: ['api.example.com'] } }), 'tenant-denied'],
    ['a tenant allow list never widens the app surface', get('evil.example.net'), rules({ tenant: { allow: ['evil.example.net'] } }), 'undeclared'],
    ['a tenant allow list narrows an undeclared version too', get('x.example'), rules({ appHosts: null, tenant: { allow: ['api.example.com'] } }), 'tenant-denied'],
    // A trailing dot names the same host (#3956): judged as its canonical name by every rule.
    ['a platform-denied host with a trailing dot, from a version with no declaration', get('metadata.internal.'), rules({ appHosts: null }), 'platform-denied'],
    ['a platform-denied wildcard host with a trailing dot', get('A.blocked.example.'), rules({ appHosts: null }), 'platform-denied'],
    ['a declared host with a trailing dot', get('api.example.com.'), rules(), 'allowed'],
    ['a declared apex is not its wildcard, trailing dot or not', get('crm.example.'), rules(), 'undeclared'],
    ['a tenant-denied host with a trailing dot', get('api.example.com.'), rules({ tenant: { deny: ['api.example.com'] } }), 'tenant-denied'],
    // An address literal is refused as a public read refuses one (D-86), whatever a version or a tenant says.
    ...[
      '10.0.0.1', '127.1', '2130706433', '0x7f.1', '0177.0.0.1', '8.8.8.8.', '[::1]', '[fd00:ec2::254]', 'fe80::1',
    ].map((host): [string, ReturnType<typeof get>, EgressGateRules, string] => [
      `the address ${host}`, get(host), rules({ appHosts: null, tenant: { allow: [host] } }), 'platform-denied',
    ]),
    // A name with a number inside it, or a hex-looking label that is not its last, is a name.
    ['a name that only contains numbers', get('1.2.3.example'), rules({ appHosts: null }), 'unenforced'],
    ['a name whose last label starts with a digit', get('api.0abc'), rules({ appHosts: null }), 'unenforced'],
  ])('%s', (_name, target, r, verdict) => {
    expect(judgeEgress(target, r).verdict).toBe(verdict);
  });

  it('asks the rate limit only for a call every rule admitted, counted per (tenant, app, host)', () => {
    const taken: EgressRateKey[] = [];
    let left = 1;
    const limiter = { take: (key: EgressRateKey) => (taken.push(key), left-- > 0) };
    const key = { tenant: 't1', app: 'acme' };

    expect(judgeEgress(get('evil.example.net'), rules(), { limiter, key }).verdict).toBe('undeclared');
    expect(taken).toEqual([]);
    expect(judgeEgress(get('API.example.com'), rules(), { limiter, key }).verdict).toBe('allowed');
    // The trailing-dot spelling counts against the same key, so it cannot reset the limit.
    expect(judgeEgress(get('api.example.com.'), rules(), { limiter, key })).toMatchObject({ allowed: false, verdict: 'rate-limited' });
    expect(taken).toEqual([
      { tenant: 't1', app: 'acme', host: 'api.example.com' },
      { tenant: 't1', app: 'acme', host: 'api.example.com' },
    ]);
  });
});
