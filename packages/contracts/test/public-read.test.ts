import { describe, expect, it } from 'vitest';
import { containerPlacementOf, PUBLIC_READ_MAX_BYTES_DEFAULT, publicReadOfJson, publicReadRefusal } from '../src/index.js';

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
});
