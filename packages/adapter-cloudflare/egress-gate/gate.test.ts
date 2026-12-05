/**
 * The egress gate's entry (#3476, broker RFC §8.1) in local workerd: a facet with no env whose only
 * network is the gate, the caller in the gate's props as its loader set them (`fixture/worker.ts`).
 *
 * What it holds: a declared host and a version with no declaration are handed on unchanged, a
 * credential reference unresolved; an undeclared host, a platform-denied one, and a gate reached with
 * no caller are refused with a problem document, with nothing sent and the body unread; and every log
 * line carries the verdict, the caller, the host and the method, and nothing else.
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
});
