/**
 * What the region's app egress can reach, judged by the runtime (#4648): private, loopback, link-local and
 * metadata addresses, IPv6 and mapped forms among them, are refused when the connection is made, and a
 * redirect's next hop is a new connection judged the same way. Nothing here resolves a name of ours.
 * A name that changes its answer is not tested: it rests on workerd's schema, which filters the addresses
 * a lookup returns. See vitest.egress-network.config.ts.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

const refused = (net: Fetcher, url: string, redirect: RequestRedirect = 'manual') =>
  // A short limit: a rule that was widened leaves a private address to hang, which must fail an assert, not wait for the test's timeout.
  net.fetch(url, { redirect, signal: AbortSignal.timeout(3000) }).then(
    (r) => `answered ${r.status}`,
    (e: unknown) => String(e),
  );

describe('the app egress network service (allow public only)', () => {
  it.each([
    'http://127.0.0.1/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:7f00:1]/',
    'http://localhost/',
    'http://10.0.0.1/',
    'http://192.168.1.1/',
    'http://172.16.0.1/',
    'http://100.64.0.1/',
    // The far ends of every private range: the provider's account-wide utility address of a server falls in one of them.
    'http://10.255.255.254/',
    'http://172.31.255.254/',
    'http://192.168.255.254/',
    'http://100.127.255.254/',
    'http://169.254.169.254/',
    'http://[::ffff:169.254.169.254]/',
    'http://[::ffff:10.0.0.1]/',
    'http://[fe80::1]/',
    'http://[fd00:ec2::254]/',
    'http://2130706433/',
    'http://0x7f.1/',
    // IPv4 carried through a translator, and the benchmark range: denied beside `public`, which admits them
    'http://[64:ff9b::a00:1]/',
    'http://[64:ff9b:1::1]/',
    'http://[2002:a00:1::]/',
    'http://[2002:7f00:1::]/',
    'http://[::a00:1]/',
    'http://[::127.0.0.1]/',
    'http://[2001::1]/',
    'http://198.18.0.1/',
    'http://[::ffff:0:a00:1]/',
    'http://[::ffff:0:7f00:1]/',
  ])('refuses %s at connect', async (url) => {
    expect(await refused(env.NET_PUBLIC, url)).toMatch(/not allowed/);
  });

  it('the cases above are refused by the rule, not by nothing listening: with loopback allowed, the same server answers', async () => {
    expect(await refused(env.NET_LOOPBACK, `http://127.0.0.1:${env.LOOPBACK_PORT}/`)).toBe('answered 200');
    expect(await refused(env.NET_PUBLIC, `http://127.0.0.1:${env.LOOPBACK_PORT}/`)).toMatch(/not allowed/);
  });

  it.each(['http://169.254.169.254/', 'http://[::1]:1/', 'http://[::ffff:10.0.0.1]/'])(
    'a redirect to %s is refused at its second hop',
    async (next) => {
      const first = `http://127.0.0.1:${env.LOOPBACK_PORT}/r/${encodeURIComponent(next)}`;
      expect(await refused(env.NET_LOOPBACK, first, 'manual')).toBe('answered 302');
      expect(await refused(env.NET_LOOPBACK, first, 'follow')).toMatch(/not allowed/);
    },
  );
});

describe('the real RegionEgress entrypoint over that network service', () => {
  it('a declared, allowed host that names the machine itself still gets no connection', async () => {
    const response = await env.EGRESS.fetch('https://localhost/');
    expect(response.status).toBe(502);
    await response.text();
  });

  it('an undeclared host is refused by the policy before any connection', async () => {
    const response = await env.EGRESS.fetch('https://models.example.com/');
    expect(response.status).toBe(403);
    await response.text();
  });
});

describe('a wrong binding cannot open the egress', () => {
  it('a network that allows public and denies nothing else is closed by the probe', async () => {
    const response = await env.EGRESS_BARE.fetch('https://localhost/');
    expect(response.status).toBe(503);
    await response.text();
  });

  it('a service that allows private ranges by CIDR (not "private") is refused by the probe of every range', async () => {
    const response = await env.EGRESS_CIDR.fetch('https://localhost/');
    expect(response.status).toBe(503);
    await response.text();
  });

  it("the cluster's other node counts as public unless the network denies it: open is refused, denied is served", async () => {
    const open = await env.EGRESS_CLUSTER_OPEN.fetch('https://localhost/');
    expect(open.status).toBe(503);
    await open.text();
    const denied = await env.EGRESS_CLUSTER_DENIED.fetch('https://localhost/');
    expect(denied.status).toBe(502); // past the probe; the named host itself is the machine and gets no connection
    await denied.text();
  });

  it('an egress over a network service that allows loopback stays closed, and answers 503 without the app call', async () => {
    const response = await env.EGRESS_OPEN.fetch('https://localhost/');
    expect(response.status).toBe(503);
    await response.text();
  });
});

describe('what `trustBrowserCas` trusts (the setting the generator writes for https)', () => {
  const secure = (net: Fetcher, port: number, host = '127.0.0.1') =>
    net.fetch(`https://${host}:${port}/`, { redirect: 'manual', signal: AbortSignal.timeout(5000) }).then(
      async (r) => `answered ${r.status} ${await r.text()}`,
      (e: unknown) => String(e),
    );

  it('refuses a self-signed certificate: the browsers\' authorities and no more', async () => {
    const answer = await secure(env.NET_TLS_BROWSER_CAS, env.TLS_GOOD_PORT);
    // The address was allowed: it is the certificate that is refused. The words differ with how the runner's openssl made the certificate
    // (an unknown issuer, or a certificate that is a CA used as a server's), so the test holds the refusal at the handshake and no more.
    expect(answer).toMatch(/TLS handshake failed.*(not trusted|invalid peer certificate)/);
  });

  it('refuses a certificate for another name even when it is trusted, and serves one for this name when trusted: the refusal is the name', async () => {
    expect(await secure(env.NET_TLS_TRUSTS_GOOD, env.TLS_GOOD_PORT)).toBe('answered 200 secure hello');
    const wrong = await secure(env.NET_TLS_TRUSTS_WRONG, env.TLS_WRONG_PORT);
    expect(wrong).toMatch(/TLS handshake failed.*not valid for name/);
  });
});
