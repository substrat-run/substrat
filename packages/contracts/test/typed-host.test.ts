import { describe, expect, it } from 'vitest';
import { typedAddressHost, typedHostRefusal } from '../src/index.js';

/** The rule for a host a connection's customer typed in (#4846), as the save and the exit both hold it. */
const OWN = ['substrat.run', 'substrat.net'];
const refusal = (url: string, domains: readonly string[] = OWN) => typedHostRefusal(new URL(url), domains);

describe('typedHostRefusal', () => {
  it('admits a public host by name over https on 443, the port written out or not', () => {
    expect(refusal('https://storage.example.com/bucket/key?list-type=2')).toBeNull();
    expect(refusal('https://storage.example.com:443/')).toBeNull();
  });

  it.each([
    ['http', 'http://storage.example.com/', /over https only, not http$/],
    ['another port', 'https://storage.example.com:9000/', /port 443 only, not 9000$/],
    ['an IPv4 address', 'https://203.0.113.7/', /'203\.0\.113\.7' is an IP address/],
    ['an IPv4 address spelled as one number', 'https://2130706433/', /'127\.0\.0\.1' is an IP address/],
    ['an IPv6 address', 'https://[::1]/', /'\[::1\]' is an IP address/],
    ['an app of the platform', 'https://crm-acme.global.substrat.run/', /the platform's own$/],
    ["the platform's other domain", 'https://console.substrat.net/', /the platform's own$/],
    ['a private name', 'https://minio.internal/', /a private name/],
    ['a metadata service', 'https://metadata/', /a metadata service/],
    ['a single label', 'https://storage/', /not a public host name$/],
    ['a trailing dot, which is another spelling of a host', 'https://storage.example.com./', /not a public host name$/],
  ])('refuses %s', (_, url, message) => {
    expect(refusal(url)).toMatch(message);
  });

  it("refuses every host where the platform's own domains are not named", () => {
    expect(refusal('https://storage.example.com/', [])).toMatch(/does not name the platform's own domains/);
  });
});

describe('typedAddressHost', () => {
  it('answers the host of an address, whatever its path, its case or a port written out', () => {
    expect(typedAddressHost('https://Storage.Example.com:443/bucket', OWN)).toEqual({ host: 'storage.example.com' });
  });

  it.each([
    ['what is no address', 'storage.example.com', /write it in full/],
    ['what the host rule refuses', 'https://console.substrat.net/', /the platform's own$/],
    ['a user name', 'https://me@storage.example.com/', /user name or a password/],
    ['a password', 'https://:hunter2@storage.example.com/', /user name or a password/],
    ['a query', 'https://storage.example.com/?sig=hunter2', /'\?' or a '#'/],
    ['a fragment', 'https://storage.example.com/#hunter2', /'\?' or a '#'/],
  ])('refuses %s, repeating nothing but the host', (_, address, message) => {
    const refused = typedAddressHost(address, OWN);
    expect(refused).toEqual({ refused: expect.stringMatching(message) });
    expect(JSON.stringify(refused)).not.toContain('hunter2');
  });
});
