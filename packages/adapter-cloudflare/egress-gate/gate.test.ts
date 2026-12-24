/**
 * The egress gate's entry (#3476, broker RFC §8.1) in local workerd: a facet with no env whose only
 * network is the gate, the caller in the gate's props as its loader set them (`fixture/worker.ts`).
 *
 * What it holds: a declared host and a version with no declaration are handed on unchanged, a
 * credential reference unresolved; an undeclared host, a platform-denied one, an address literal, and
 * a gate reached with no caller are refused with a problem document, with nothing sent and the body
 * unread; and every log line carries the verdict, the caller, the host and the method, and nothing
 * else. The packaged gate is fed the platform's deny list from its env (§8 row 39), and refuses
 * everything when its env names no platform domain.
 */
import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { CREDENTIAL_REF_HEADER } from '@substrat-run/contracts';

interface Run {
  facet: { status: number; type: string | null; body: string };
  forwarded: { method: string; url: string; credentialRef: string | null; body: string }[];
  lines: Record<string, unknown>[];
  bodyUsed: boolean[];
}

const caller = { tenant: 't1', app: 'acme', version: 'v1' };
const REF = 'acme-crm.token';
const run = async (hosts: string[] | null | 'none', call: { url: string; method: string; body?: string }): Promise<Run> => {
  const props = hosts === 'none' ? null : { ...caller, hosts };
  const res = await SELF.fetch('https://fixture.internal/run', {
    method: 'POST',
    body: JSON.stringify({ props, call: { ...call, headers: { [CREDENTIAL_REF_HEADER]: REF } } }),
  });
  return (await res.json()) as Run;
};
const LINE_KEYS = ['app', 'host', 'method', 'substrat', 'tenant', 'verdict', 'version'];
const line = (verdict: string, host: string, method: string) => ({ substrat: 'egress-gate', verdict, ...caller, host, method });

describe('the egress gate entry (#3476)', () => {
  it('hands a declared host on unchanged, its credential reference unresolved, and the facet gets the answer', async () => {
    const r = await run(['api.example.com'], { url: 'https://API.example.com/v1/items?x=1', method: 'POST', body: '{"a":1}' });
    expect(r.facet).toMatchObject({ status: 200, body: 'from upstream' });
    expect(r.forwarded).toEqual([{ method: 'POST', url: 'https://api.example.com/v1/items?x=1', credentialRef: REF, body: '{"a":1}' }]);
    expect(r.lines).toEqual([line('allowed', 'api.example.com', 'POST')]);
  });

  it('hands on a call from a version with no declared hosts, as unenforced', async () => {
    const r = await run(null, { url: 'https://anything.example/', method: 'GET' });
    expect(r.forwarded).toHaveLength(1);
    expect(r.lines).toEqual([line('unenforced', 'anything.example', 'GET')]);
  });

  it('refuses an undeclared host, a platform-denied one and a gate with no caller: 403, nothing sent, the body unread', async () => {
    const cases = [
      { hosts: ['api.example.com'], url: 'https://evil.example.net/steal', code: 'undeclared' },
      // The fixture's own deny list; it holds even for a version with no declared hosts.
      { hosts: null, url: 'http://metadata.internal/latest', code: 'platform-denied' },
      // The same host, fully qualified: a trailing dot does not get it past the deny list (#3956).
      { hosts: null, url: 'http://metadata.internal./latest', code: 'platform-denied' },
      // An address on no list: the gate refuses every address literal, as a public read does (D-86).
      { hosts: null, url: 'http://10.0.0.1/latest', code: 'platform-denied' },
      { hosts: 'none' as const, url: 'https://api.example.com/', code: 'no-caller' },
    ];
    for (const c of cases) {
      const r = await run(c.hosts, { url: c.url, method: 'POST', body: 'secret-body' });
      expect(r.facet.status).toBe(403);
      expect(r.facet.type).toBe('application/problem+json');
      expect(JSON.parse(r.facet.body)).toMatchObject({ status: 403, code: c.code });
      expect(r.forwarded).toEqual([]);
      expect(r.bodyUsed).toEqual([false]);
      expect(r.lines.map((l) => l.verdict)).toEqual([c.code]);
      for (const l of r.lines) expect(Object.keys(l).sort()).toEqual(LINE_KEYS);
      expect(JSON.stringify(r.lines)).not.toMatch(/secret-body|acme-crm\.token|steal|latest/);
    }
  });

  // §8, the gate's row: a gate given a tenant policy port. It is asked for the tenant the loader's props name,
  // only once the platform's rules and the declared hosts admit the call, and it narrows and never
  // widens. Every way the policy cannot be known refuses, with nothing sent and the body unread.
  describe('with a tenant policy port', () => {
    interface PolicyRun extends Run {
      asked: unknown[];
    }
    const runPolicy = async (
      policy: unknown,
      url: string,
      props: Record<string, unknown> | null = { ...caller, hosts: ['api.example.com', 'files.example.com'] },
      headers: Record<string, string> = {},
    ): Promise<PolicyRun> => {
      const res = await SELF.fetch('https://fixture.internal/run', {
        method: 'POST',
        body: JSON.stringify({ props, policy, call: { url, method: 'POST', body: 'secret-body', headers: { [CREDENTIAL_REF_HEADER]: REF, ...headers } } }),
      });
      return (await res.json()) as PolicyRun;
    };
    // `bodyUnmoved: false` for a call carrying a claim: removing it moves the body to a copy of the
    // request, unread, so `bodyUsed` is true there whatever the gate decides; nothing sent still holds.
    const refused = (r: PolicyRun, code: string, bodyUnmoved = true) => {
      expect(r.facet.status).toBe(403);
      expect(r.facet.type).toBe('application/problem+json');
      expect(JSON.parse(r.facet.body)).toMatchObject({ status: 403, code });
      expect(r.forwarded).toEqual([]);
      if (bodyUnmoved) expect(r.bodyUsed).toEqual([false]);
      expect(r.lines.map((l) => l.verdict)).toEqual([code]);
      expect(JSON.stringify(r.lines)).not.toMatch(/secret-body|acme-crm\.token|directory unreachable/);
      expect(r.facet.body).not.toMatch(/directory unreachable/);
    };

    it('asks for the props’ tenant and app, and admits what the policy lets through, its reference unresolved', async () => {
      for (const policy of [undefined, null, {}, { allow: ['api.example.com'] }, { deny: ['files.example.com'] }]) {
        const r = await runPolicy(policy === undefined ? '__unset__' : policy, 'https://api.example.com/v1');
        expect(r.forwarded).toEqual([{ method: 'POST', url: 'https://api.example.com/v1', credentialRef: REF, body: 'secret-body' }]);
        expect(r.lines).toEqual([line('allowed', 'api.example.com', 'POST')]);
        expect(r.asked).toEqual([{ tenant: 't1', app: 'acme' }]);
      }
    });

    it('refuses a host the tenant denies, or one outside its allow list', async () => {
      for (const policy of [{ deny: ['api.example.com'] }, { deny: ['*.example.com'] }, { allow: ['files.example.com'] }, { allow: [] }]) {
        refused(await runPolicy(policy, 'https://API.example.com./v1'), 'tenant-denied');
      }
    });

    it('never widens: a tenant allowing an undeclared or platform-denied host is refused, and not asked', async () => {
      const cases = [
        { url: 'https://evil.example.net/', code: 'undeclared' },
        { url: 'http://metadata.internal/', code: 'platform-denied' },
        { url: 'http://10.0.0.1/', code: 'platform-denied' },
      ];
      for (const c of cases) {
        const r = await runPolicy({ allow: ['evil.example.net', 'metadata.internal', '10.0.0.1'] }, c.url);
        refused(r, c.code);
        expect(r.asked).toEqual([]);
      }
    });

    it('refuses when the policy cannot be known: the port throws, or answers a shape it does not hold to', async () => {
      const malformed = ['throws', 'api.example.com', [], { deny: 'api.example.com' }, { allow: [1] }, { allowed: ['files.example.com'] }, { allow: null }];
      for (const policy of malformed) refused(await runPolicy(policy, 'https://api.example.com/v1'), 'tenant-policy-unavailable');
    });

    // An entry the gate would compare as written, and so match nothing: as a deny it would fail open.
    // Refused whatever it says, never normalised: the gate judges only a policy in the form it reads.
    it('refuses a policy holding an entry that is not a canonical host pattern', async () => {
      const entries = ['API.example.com', 'api.example.com.', ' api.example.com', '*', '*.Example.com', 'https://api.example.com'];
      for (const entry of entries) {
        refused(await runPolicy({ deny: [entry] }, 'https://api.example.com/v1'), 'tenant-policy-unavailable');
        refused(await runPolicy({ allow: ['api.example.com', entry] }, 'https://api.example.com/v1'), 'tenant-policy-unavailable');
      }
    });

    it('refuses a call whose tenant the props do not name, a claimed one included, without asking', async () => {
      const { tenant: _, ...staticProps } = { ...caller, hosts: ['api.example.com'] };
      for (const headers of [{}, { 'x-substrat-egress-tenant': 't1' }] as Record<string, string>[]) {
        const r = await runPolicy({}, 'https://api.example.com/v1', staticProps, headers);
        refused(r, 'tenant-unproven', Object.keys(headers).length === 0);
        expect(r.asked).toEqual([]);
      }
    });
  });

  // #3476 M3: the module the platform packages (control-plane-api's PLATFORM_EGRESS_GATE_SOURCE), not
  // the source: the bytes a later upload would carry admit and refuse as the source does. Defined with
  // no deny list, they are fed the platform's from the domains the gate's env names (§8 row 39).
  const runPackaged = async (hosts: string[] | null | 'none', url: string, domains: string | null = ' Substrat.Example ,') => {
    const props = hosts === 'none' ? null : { ...caller, hosts };
    const res = await SELF.fetch('https://fixture.internal/run', {
      method: 'POST',
      body: JSON.stringify({ packaged: true, domains, props, call: { url, method: 'POST', body: 'secret-body', headers: { [CREDENTIAL_REF_HEADER]: REF } } }),
    });
    return (await res.json()) as { facet: Run['facet']; lines: Record<string, unknown>[] };
  };

  it('the packaged gate admits a declared host unchanged and refuses the rest, the platform deny list fed in', async () => {
    const admitted = await runPackaged(['api.example.com'], 'https://api.example.com/v1/items');
    expect(admitted.facet.status).toBe(200);
    expect(JSON.parse(admitted.facet.body)).toEqual({
      forwarded: { method: 'POST', url: 'https://api.example.com/v1/items', credentialRef: REF, body: 'secret-body' },
    });
    expect(admitted.lines).toEqual([line('allowed', 'api.example.com', 'POST')]);
    for (const [hosts, url, code, domains] of [
      [['api.example.com'], 'https://evil.example.net/steal', 'undeclared'],
      [null, 'http://metadata.internal./latest', 'platform-denied'],
      // Fed from the env: the platform's own domain and its names, and a metadata address.
      [null, 'https://app.substrat.example/', 'platform-denied'],
      [['*.substrat.example'], 'https://api.substrat.example/', 'platform-denied'],
      [null, 'http://169.254.169.254/latest', 'platform-denied'],
      // On no list: an address literal, in a spelling a URL parser reads as one.
      [null, 'http://0x7f.1/', 'platform-denied'],
      [null, 'http://[::1]/', 'platform-denied'],
      ['none', 'https://api.example.com/', 'no-caller'],
      // A platform domain configured in Unicode is denied in the punycode form the facet's URL carries.
      [null, 'https://app.exämple.test/', 'platform-denied', 'Substrat.Example, Exämple.Test'],
    ] as const) {
      const r = await runPackaged(hosts as string[] | null | 'none', url, domains);
      expect(r.facet.status).toBe(403);
      expect(JSON.parse(r.facet.body)).toMatchObject({ status: 403, code });
      expect(r.facet.body).not.toContain('forwarded');
      expect(r.lines.map((l) => l.verdict)).toEqual([code]);
    }
  });

  it('refuses every call, sending nothing, when its env names none of the platform’s domains', async () => {
    for (const domains of [null, ' , ']) {
      const r = await runPackaged(['api.example.com'], 'https://api.example.com/v1/items', domains);
      expect(r.facet.status).toBe(403);
      expect(JSON.parse(r.facet.body)).toMatchObject({ status: 403, code: 'no-deny-list' });
      expect(r.facet.body).not.toContain('forwarded');
      expect(r.lines).toEqual([line('no-deny-list', 'api.example.com', 'POST')]);
    }
  });
});
