import { describe, expect, it } from 'vitest';
import { PLATFORM_EGRESS_DENY, platformEgressDeny } from '../src/egress-deny.js';
import { judgeEgress } from '../src/egress-gate.js';
import { publicReadRefusal } from '../src/public-read.js';

/**
 * The platform's deny list (#3476), judged the way the gate judges it: first, before what an app
 * declares, so neither a declaration nor a version that predates one reaches a host on it.
 */
describe('platformEgressDeny', () => {
  const deny = platformEgressDeny(['  Substrat.Example. ', '', '.Other.Example', '*.third.example']);
  const verdict = (hostname: string, appHosts: string[] | null) => judgeEgress({ hostname, method: 'GET' }, { platformDeny: deny, appHosts }).verdict;

  it.each([
    'localhost',
    'printer.local',
    'metadata.google.internal',
    'nas.home.arpa',
    'metadata',
    '169.254.169.254',
    '[fd00:ec2::254]',
    'substrat.example',
    'app.substrat.example',
    'other.example',
    'a.third.example',
    'Metadata.Google.Internal.',
  ])('refuses %s, whether or not the app declares it', (host) => {
    expect(verdict(host, null)).toBe('platform-denied');
    expect(verdict(host, [host.toLowerCase().replace(/\.$/, '')])).toBe('platform-denied');
  });

  it.each(['api.example.com', 'substrat.example.com', 'notsubstrat.example', 'internal.example.com'])('leaves %s to the rules after it', (host) => {
    expect(verdict(host, null)).toBe('unenforced');
    expect(verdict(host, [host])).toBe('allowed');
  });

  it('refuses every private name a public read refuses (D-86), and reads a domain written with a leading dot or wildcard as the domain', () => {
    for (const host of ['localhost', 'a.localhost', 'a.local', 'a.internal', 'a.intranet', 'a.home.arpa', 'a.lan', 'a.corp', 'a.private']) {
      expect(publicReadRefusal({ method: 'GET', url: `https://${host}/`, hasBody: false }, [])).not.toBeNull();
      expect(verdict(host, null)).toBe('platform-denied');
    }
    expect(deny).toEqual([
      ...PLATFORM_EGRESS_DENY,
      ...['substrat.example', 'other.example', 'third.example'].flatMap((d) => [d, `*.${d}`]),
    ]);
  });

  it('denies a domain configured in Unicode in the punycode form a URL gives the gate', () => {
    const idn = platformEgressDeny(['Exämple.Test.', 'bad domain']);
    expect(idn).toEqual([...PLATFORM_EGRESS_DENY, 'xn--exmple-cua.test', '*.xn--exmple-cua.test']);
    const host = new URL('https://app.exämple.test/').hostname;
    expect(judgeEgress({ hostname: host, method: 'GET' }, { platformDeny: idn, appHosts: null }).verdict).toBe('platform-denied');
  });
});
