import { describe, expect, it } from 'vitest';
import { containerPlacementOf, PUBLIC_READ_MAX_BYTES_DEFAULT, publicReadOfJson, publicReadRedirect, publicReadRefusal } from '../src/index.js';

const read = (url: string, method = 'GET', hasBody = false) => publicReadRefusal({ method, url, hasBody }, ['substrat.run']);

describe('a public read (D-86)', () => {
  it('admits a GET or HEAD with no body to a public host by name', () => {
    expect(read('https://feeds.example.com/show.rss')).toBeNull();
    expect(read('http://cdn.example.org/ep/1.mp3', 'HEAD')).toBeNull();
  });

  it('refuses whatever could act as the tenant or reach a private or platform host', () => {
    for (const [url, method, hasBody, why] of [
      ['https://api.example.com/x', 'POST', false, /GET or a HEAD/],
      ['https://api.example.com/x', 'GET', true, /no body/],
      ['https://user:pw@example.com/', 'GET', false, /no credentials/],
      ['ftp://example.com/x', 'GET', false, /http or https/],
      ['http://10.0.0.1/', 'GET', false, /is an address/],
      ['http://[::1]/', 'GET', false, /is an address/],
      ['http://localhost:8080/', 'GET', false, /not a public host/],
      ['http://intranet/', 'GET', false, /not a public host/],
      ['http://db.internal/', 'GET', false, /private name/],
      ['https://acme.substrat.run/api', 'GET', false, /platform's own/],
    ] as const) {
      expect(read(url, method, hasBody)).toMatch(why);
    }
  });

  it('is declared per job, with a default and a ceiling on its bytes', () => {
    const base = { placement: 'container', runtime: 'node24' };
    expect(containerPlacementOf('j', base).publicRead).toBeUndefined();
    expect(containerPlacementOf('j', { ...base, publicRead: true }).publicRead).toEqual({ maxBytes: PUBLIC_READ_MAX_BYTES_DEFAULT });
    expect(containerPlacementOf('j', { ...base, publicRead: { maxBytes: 1024 } }).publicRead).toEqual({ maxBytes: 1024 });
    expect(() => containerPlacementOf('j', { ...base, publicRead: { maxBytes: 3 * 1024 ** 3 } })).toThrow(/at most/);
  });

  it("reads a stored manifest's public read, and anything malformed as none", () => {
    expect(publicReadOfJson('{"maxBytes":4096}')).toEqual({ maxBytes: 4096 });
    for (const text of [null, '', 'not json', 'true', '{}', '{"maxBytes":0}', '{"maxBytes":"1"}', `{"maxBytes":${3 * 1024 ** 3}}`]) {
      expect(publicReadOfJson(text), String(text)).toBeNull();
    }
  });

  it("names a redirect's next hop against the hop it came from, and leaves any other answer the read's own", () => {
    const from = 'https://feeds.example.com/a/show.rss';
    expect(publicReadRedirect({ status: 302, location: '../moved.rss' }, from)).toEqual({ url: 'https://feeds.example.com/moved.rss' });
    expect(publicReadRedirect({ status: 308, location: 'http://127.0.0.1/' }, from)).toEqual({ url: 'http://127.0.0.1/' });
    for (const [status, location] of [[200, '/x'], [304, '/x'], [300, '/x'], [302, null]] as const) {
      expect(publicReadRedirect({ status, location }, from), `${status} ${location}`).toBeNull();
    }
    expect(publicReadRedirect({ status: 301, location: 'http://[bad' }, from)).toEqual({ refusal: 'a public read follows a redirect to an address, and its Location is not one' });
  });
});
