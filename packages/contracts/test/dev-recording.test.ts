import { describe, expect, it } from 'vitest';
import { REDACTED, REDACTED_EMAIL, replayRecording, scrubRecording, type ConnectorRecording } from '../src/index.js';

/** How the marker stands in a body that is markup, so it still parses. */
const MARKUP = '&lt;redacted&gt;';
/** A credential no shape gives away. */
const OPAQUE = 'zq81'.repeat(5);

describe('scrubRecording (#3379)', () => {
  it('removes credentials, named secrets, e-mail addresses and files, and keeps the rest', () => {
    const raw: ConnectorRecording = {
      version: 1,
      scrubbed: false,
      calls: [
        {
          request: {
            method: 'POST',
            url: 'https://user:pw@box.example/login?api_key=k1&page=2',
            headers: { authorization: 'Bearer t0k', 'content-type': 'application/json', 'x-tenant': 'acct-t0k' },
            body: { encoding: 'utf8', data: JSON.stringify({ user: 'ada@example.com', password: 'pw', note: 'id t0k' }) },
          },
          response: {
            status: 200,
            headers: { 'set-cookie': 'sid=abc', 'content-type': 'application/json' },
            body: { encoding: 'utf8', data: JSON.stringify({ session: 'abc', items: [{ id: 7, by: 'Ada <ada@example.com>' }] }) },
          },
        },
        {
          request: { method: 'GET', url: 'https://box.example/file', headers: {}, body: null },
          response: { status: 200, headers: { 'content-type': 'application/pdf' }, body: { encoding: 'base64', data: 'JVBERi0=' } },
        },
      ],
    };

    const [login, file] = scrubRecording(raw, { secrets: ['t0k'] }).calls;

    expect(login).toEqual({
      request: {
        method: 'POST',
        url: `https://box.example/login?api_key=${encodeURIComponent(REDACTED)}&page=2`,
        headers: { authorization: REDACTED, 'content-type': 'application/json', 'x-tenant': `acct-${REDACTED}` },
        body: { encoding: 'utf8', data: JSON.stringify({ user: REDACTED_EMAIL, password: REDACTED, note: `id ${REDACTED}` }) },
      },
      response: {
        status: 200,
        headers: { 'set-cookie': REDACTED, 'content-type': 'application/json' },
        body: { encoding: 'utf8', data: JSON.stringify({ session: REDACTED, items: [{ id: 7, by: `Ada <${REDACTED_EMAIL}>` }] }) },
      },
    });
    expect(file!.response.body).toEqual({ encoding: 'base64', data: '' });
    expect(scrubRecording(raw).scrubbed).toBe(true);
  });

  it('removes a credential a form or a URL carries, by field name and in its percent-encoded spelling', () => {
    const secret = 'p~+/= x';
    const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();
    const body = form({ client_id: 'app-1', client_secret: 'never named', ref: `c-${secret}`, login: 'ada@example.com', scope: 'a b' });
    const raw: ConnectorRecording = {
      version: 1,
      scrubbed: false,
      calls: [{
        request: { method: 'POST', url: `https://box.example/oauth?${form({ state: secret })}&also=${encodeURIComponent(secret)}`, headers: {}, body: { encoding: 'utf8', data: body } },
        response: { status: 200, headers: {}, body: { encoding: 'utf8', data: 'access_token=t1&scope=a+b' } },
      }],
    };

    const once = scrubRecording(raw, { secrets: [secret] });
    const { request, response } = once.calls[0]!;

    expect(request.url).toBe(`https://box.example/oauth?state=${encodeURIComponent(REDACTED)}&also=${encodeURIComponent(REDACTED)}`);
    expect(request.body!.data).toBe(`client_id=app-1&client_secret=${REDACTED}&ref=${encodeURIComponent(`c-${REDACTED}`)}&login=${encodeURIComponent(REDACTED_EMAIL)}&scope=a+b`);
    expect(response.body!.data).toBe(`access_token=${REDACTED}&scope=a+b`);
    expect(scrubRecording(once)).toEqual(once);
  });

  const call = (url: string, headers: Record<string, string>, data: string): ConnectorRecording['calls'][number] => ({
    request: { method: 'GET', url, headers: {}, body: null },
    response: { status: 200, headers, body: { encoding: 'utf8', data } },
  });
  const scrubbedCall = (url: string, headers: Record<string, string>, data: string) => {
    const once = scrubRecording({ version: 1, scrubbed: false, calls: [call(url, headers, data)] });
    expect(scrubRecording(once)).toEqual(once);
    return once.calls[0]!;
  };

  it('removes a credential from a URL, a header and every kind of answer, whatever names it', () => {
    const encoded = encodeURIComponent(REDACTED);
    for (const [url, clean] of [
      ['https://box.example/o?consumer_key=k1&consumer_secret=s1&page=2', `https://box.example/o?consumer_key=${encoded}&consumer_secret=${encoded}&page=2`],
      ['https://box.example/f?sig=a1&hmac=b1', `https://box.example/f?sig=${encoded}&hmac=${encoded}`],
      ['https://box.example/token/abc/revoke#access_token=x', `https://box.example/token/${encoded}/revoke`],
      [`https://calendar.example/ical/team/private-${'0a1b'.repeat(8)}/basic.ics`, `https://calendar.example/ical/team/private-${encoded}/basic.ics`],
    ] as const) expect(scrubbedCall(url, {}, '').request.url).toBe(clean);

    expect(scrubbedCall('https://box.example/', { location: 'https://u:p1@box.example/cb?access_token=t1&page_token=2', 'set-cookie': 'sid=a1', 'x-functions-key': 'k1' }, '').response.headers)
      .toEqual({ location: `https://box.example/cb?access_token=${REDACTED}&page_token=2`, 'set-cookie': REDACTED, 'x-functions-key': REDACTED });

    const jwt = ['ey', 'JhbGciOi', '.', 'eyJzdWIiOi', '.', 'c2ln'].join('').replace('JhbGciOi', 'JhbGciOiJI');
    for (const [data, clean] of [
      // A link the connector follows keeps its place in the list and loses its credential.
      [{ next: 'https://box.example/o?sig=a1&page_token=2' }, { next: `https://box.example/o?sig=${REDACTED}&page_token=2` }],
      [{ settings: [{ name: 'api_key', value: 'k1' }, { name: 'limit', value: '5' }, { name: 'Session one', value: 3 }] }, { settings: [{ name: 'api_key', value: REDACTED }, { name: 'limit', value: '5' }, { name: 'Session one', value: 3 }] }],
      [{ note: `use ${jwt} or ${'gh' + 'p_' + 'a1'.repeat(20)}` }, { note: `use ${REDACTED} or ${REDACTED}` }],
      [{ mail: 'https://box.example?to=ada@example.com' }, { mail: `https://box.example?to=${REDACTED_EMAIL}` }],
    ] as const) expect(JSON.parse(scrubbedCall('https://box.example/', {}, JSON.stringify(data)).response.body!.data)).toEqual(clean);
    expect(scrubbedCall('https://box.example/', {}, '<r password="p1"><AccessToken type="a">t1</AccessToken><Key>a.pdf</Key></r>').response.body!.data)
      .toBe(`<r password="${MARKUP}"><AccessToken type="a">${MARKUP}</AccessToken><Key>a.pdf</Key></r>`);
    const legacy = ['-----BEGIN RSA PRIVATE', ' KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0A1B\n\nq7w8e9\n-----END RSA PRIVATE', ' KEY-----'].join('');
    expect(scrubbedCall('https://box.example/', {}, `a ${legacy} b`).response.body!.data).toBe(`a ${REDACTED} b`);
  });

  it.each([
    // [where the credential is named, what that leaves, what it is when nothing names it]
    ['a CDATA section', `<r><access_token><![CDATA[${OPAQUE}]]></access_token><note><![CDATA[a & b]]></note></r>`, `<r><access_token>${MARKUP}</access_token><note><![CDATA[a & b]]></note></r>`, OPAQUE],
    ['an attribute with a plus sign', `<r password="${OPAQUE}+x/y"/>`, `<r password="${MARKUP}"/>`, `${OPAQUE}+x/y`],
    ['an element with an entity', `<r><secret>${OPAQUE}&amp;x</secret></r>`, `<r><secret>${MARKUP}</secret></r>`, `${OPAQUE}&x`],
    ['the path of a link', JSON.stringify({ next: `https://files.example/token/${OPAQUE}/files?page=2`, rel: `/secret/${OPAQUE}` }), JSON.stringify({ next: `https://files.example/token/${REDACTED}/files?page=2`, rel: `/secret/${REDACTED}` }), OPAQUE],
    ['a session field', JSON.stringify({ session: OPAQUE }), JSON.stringify({ session: REDACTED }), OPAQUE],
    ['a signature field', JSON.stringify({ sig: OPAQUE }), JSON.stringify({ sig: REDACTED }), OPAQUE],
    ['a token of letters alone', JSON.stringify({ access_token: 'QrstUvwxYzabCdefGhij' }), JSON.stringify({ access_token: REDACTED }), 'QrstUvwxYzabCdefGhij'],
  ])('removes a credential named in %s, there and where another answer repeats it', (_where, body, clean, credential) => {
    const once = scrubRecording({ version: 1, scrubbed: false, calls: [call('https://box.example/a', {}, body), call('https://box.example/b', {}, `echo ${credential}`)] });
    expect(once.calls.map((c) => c.response.body!.data)).toEqual([clean, `echo ${REDACTED}`]);
    expect(scrubRecording(once)).toEqual(once);
  });

  it('removes a credential a called path names where the answer repeats it, and leaves who wrote a record alone', () => {
    const body = JSON.stringify({ author: 'internationalization', by: 'internationalization', via: OPAQUE });
    const { request, response } = scrubbedCall(`https://box.example/token/${OPAQUE}/files`, {}, body);
    expect(request.url).toBe(`https://box.example/token/${encodeURIComponent(REDACTED)}/files`);
    expect(JSON.parse(response.body!.data)).toEqual({ author: REDACTED, by: 'internationalization', via: REDACTED });
  });

  it('removes a token one answer hands out from every later call, and leaves an id or a date alone', () => {
    const token = 'zq81'.repeat(5);
    const calls = [
      call('https://box.example/login', {}, JSON.stringify({ access_token: token, token_id: 'user-000000000042', token_at: '2026-12-11T08:00:00.000Z' })),
      call(`https://box.example/s/${token}/files?since=2026-12-11T08:00:00.000Z`, {}, `user-000000000042 via ${token}`),
    ];
    const [, later] = scrubRecording({ version: 1, scrubbed: false, calls }).calls;
    expect(later!.request.url).toBe(`https://box.example/s/${encodeURIComponent(REDACTED)}/files?since=2026-12-11T08:00:00.000Z`);
    expect(later!.response.body!.data).toBe(`user-000000000042 via ${REDACTED}`);
  });

  it("takes no part of a called address for a credential, so the recording still answers: a cookie's domain and path, a record's key", () => {
    const url = 'https://www.store24example.se/shops/acme-store-0042/items';
    const cookie = 'q7w8'.repeat(6);
    const recording = scrubRecording({
      version: 1,
      scrubbed: false,
      calls: [
        call(url, { 'set-cookie': `sid=${cookie}; Path=/shops/acme-store-0042; Domain=.store24example.se; Expires=Wed, 21 Oct 2026 07:28:00 GMT; HttpOnly` },
          JSON.stringify({ key: 'acme-store-0042', shop_key: 'www.store24example.se', echoed: cookie })),
      ],
    });
    expect(recording.calls[0]!.request.url).toBe(url);
    expect(JSON.parse(recording.calls[0]!.response.body!.data)).toMatchObject({ echoed: REDACTED });
    expect(replayRecording(recording, 'r', '')('GET', url).status).toBe(200);
  });

  it('answers a live request whose credential the recording lost, and one an earlier scrub had kept', () => {
    const url = 'https://box.example/o?consumer_key=k1&page=2';
    const raw: ConnectorRecording = { version: 1, scrubbed: false, calls: [call(url, {}, 'yes')] };
    for (const recording of [scrubRecording(raw), { ...raw, scrubbed: true }]) {
      expect(replayRecording(recording, 'r', '')('GET', url.replace('k1', 'k2')).status).toBe(200);
    }
  });

  it('reads the largest body in linear time, whatever it repeats', () => {
    const size = 128 * 1024;
    const started = performance.now();
    for (const unit of ['a', 'eyJ', 'eyJa.', '?token=', '<token>', '<token', 'a="', '-----BEGIN PRIVATE KEY-----', 'https://', 'Bearer ', 'a@', 'sk-', '&a', 'key=', '<token><![CDATA[', '<a><![CDATA[', '/token/', 'https://a/token/b/', '-----BEGIN PRIVATE KEY-----\\n-a']) {
      scrubbedCall('https://box.example/', {}, unit.repeat(Math.ceil(size / unit.length)));
    }
    // Quadratic work on one of these takes many seconds.
    expect(performance.now() - started).toBeLessThan(4_000);
  });

  it("leaves a next page in a Link header one a replay can follow", async () => {
    const page = (n: number) => `https://shop.example/orders?consumer_key=ck_1&consumer_secret=cs_1&page=${n}`;
    const call = (n: number, link?: string) => ({
      request: { method: 'GET', url: page(n), headers: {}, body: null },
      response: { status: 200, headers: link ? { Link: link } : ({} as Record<string, string>), body: { encoding: 'utf8' as const, data: `[${n}]` } },
    });
    const clean = scrubRecording({ version: 1, scrubbed: false, calls: [call(1, `<${page(2)}>; rel="next"`), call(2)] });
    expect(JSON.stringify(clean)).not.toMatch(/ck_1|cs_1/);
    expect(scrubRecording(clean)).toEqual(clean);
    const answer = replayRecording(clean, 'the recording', '');
    const next = /<([^>]+)>; rel="next"/.exec(answer('GET', page(1)).headers.get('link')!)![1]!;
    expect(await answer('GET', next).text()).toBe('[2]');
  });
});
