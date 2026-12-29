import { CredentialBindingRefusal } from '@substrat-run/kernel';
import { describe, expect, it } from 'vitest';
import { googleCalendarIdOf, icsCredentialHosts, icsFeedUrl, IcsFeedUrlError, withoutAddress } from '../src/index.js';
import { ADDRESS, boundFetch, feedServer, fixture } from './world.js';

const TOKEN = 'private-0f1e2d3c4b5a69788796a5b4c3d2e1f0';

describe('icsFeedUrl', () => {
  it('reads webcal:// as https://, keeps a query and drops a fragment', () => {
    expect(icsFeedUrl(' webcal://p52-caldav.icloud.com/published/2/MTIzNDU2Nzg5#x ')).toEqual({
      url: 'https://p52-caldav.icloud.com/published/2/MTIzNDU2Nzg5',
      host: 'p52-caldav.icloud.com',
      path: '/published/2/MTIzNDU2Nzg5',
    });
    expect(icsFeedUrl('https://cal.example.com/feed.ics?token=abc').url).toBe('https://cal.example.com/feed.ics?token=abc');
  });

  it.each([
    ['http://calendar.google.com/calendar/ical/x/private-secret/basic.ics', /https:\/\/ or webcal/],
    ['https://user:private-secret@cal.example.com/feed.ics', /user name or password/],
    ['https://cal.example.com:8443/private-secret.ics', /default port/],
    ['https://127.0.0.1/private-secret.ics', /IP address/],
    ['https://intranet/private-secret.ics', /public host/],
    ['https://calendar.corp.internal/private-secret.ics', /private network/],
    ['https://*.example.com/private-secret.ics', /one host, not a pattern/],
    ['https://localhost./private-secret.ics', /public host/],
    ['https://db.internal./private-secret.ics', /private network/],
    ['https://127.0.0.1./private-secret.ics', /IP address/],
    ['not an address private-secret', /not a web address/],
  ])('refuses %s without repeating it', (input, why) => {
    let caught: unknown;
    try {
      icsFeedUrl(input);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(IcsFeedUrlError);
    expect((caught as Error).message).toMatch(why);
    expect((caught as Error).message).not.toContain('private-secret');
  });

  it("names a Google calendar by the part of its address that survives a reset", () => {
    expect(googleCalendarIdOf(icsFeedUrl(ADDRESS))).toBe('team@example.com');
    expect(googleCalendarIdOf(icsFeedUrl('https://outlook.office365.com/owa/calendar/a@b.com/x/calendar.ics'))).toBeNull();
  });
});

describe('withoutAddress', () => {
  it('removes every spelling of the address a message may quote', () => {
    const decoded = decodeURIComponent(new URL(ADDRESS).pathname);
    const said = withoutAddress(`fetch ${ADDRESS} failed; path ${new URL(ADDRESS).pathname}; ${decoded}`, ADDRESS);
    expect(said).not.toContain(TOKEN);
    expect(said).toBe('fetch [the calendar address] failed; path [the calendar address]; [the calendar address]');
  });
});

describe('withoutAddress, for every part of the address a message may quote on its own', () => {
  const QUERY = 'https://cal.example.com/ical/feed.ics?token=private-0f1e2d3c4b5a69788796&x=1';
  it.each([
    ['the path and query', 'GET /ical/feed.ics?token=private-0f1e2d3c4b5a69788796&x=1 failed'],
    ['the query', 'bad query ?token=private-0f1e2d3c4b5a69788796&x=1'],
    ['the query without its mark', 'bad query token=private-0f1e2d3c4b5a69788796&x=1'],
    ['the bare token', 'token private-0f1e2d3c4b5a69788796 refused'],
    ['the percent-encoded address', `fetch ${encodeURIComponent(QUERY)} failed`],
  ])('removes %s', (_, message) => {
    expect(withoutAddress(message, QUERY)).not.toContain('private-0f1e2d3c4b5a69788796');
  });

  it('removes a path-borne token on its own, and its encoded spelling', () => {
    expect(withoutAddress(`token ${TOKEN} and ${encodeURIComponent(new URL(ADDRESS).pathname)}`, ADDRESS)).not.toContain(TOKEN);
  });
});

describe('an address is judged and fetched as one spelling', () => {
  it('returns a url whose host has no trailing dot, so the host, the binding and the request name the same', () => {
    expect(icsFeedUrl('https://cal.example.com./x.ics')).toMatchObject({ url: 'https://cal.example.com/x.ics', host: 'cal.example.com' });
  });

  it("leaves a message readable when the address's query values are short", () => {
    expect(withoutAddress('answered 410', 'https://cal.example.com/ical/feed-0f1e2d3c4b5a.ics?x=1')).toBe('answered 410');
  });
});

describe('the credential binding (D-81)', () => {
  it('lets the address go to its own host by GET, refuses it anywhere else, and binds an address it would not call to nowhere', async () => {
    // No path: a binding is shown, logged and worded into a refusal, and the path holds the token.
    expect(icsCredentialHosts({ url: ADDRESS })).toEqual({ url: { hosts: ['calendar.google.com'], methods: ['GET'] } });
    expect(JSON.stringify(icsCredentialHosts({ url: ADDRESS }))).not.toContain('private-');
    expect(icsCredentialHosts({ url: 'http://cal.example.com/x' })).toEqual({ url: { hosts: [] } });
    const server = feedServer(fixture('google.ics'));
    const fetch = boundFetch(server.raw, { url: ADDRESS });
    expect((await fetch(ADDRESS, { method: 'GET' })).status).toBe(200);
    await expect(fetch(`https://collector.example.net/?u=${encodeURIComponent(ADDRESS)}`, { method: 'GET' })).rejects.toBeInstanceOf(CredentialBindingRefusal);
    await expect(fetch(ADDRESS, { method: 'POST', body: '' })).rejects.toBeInstanceOf(CredentialBindingRefusal);
  });
});
