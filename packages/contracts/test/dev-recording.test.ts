import { describe, expect, it } from 'vitest';
import { REDACTED, REDACTED_EMAIL, scrubRecording, type ConnectorRecording } from '../src/index.js';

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
    const body = form({ client_id: 'app-1', client_secret: 'never named', code: `c-${secret}`, login: 'ada@example.com', scope: 'a b' });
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
    expect(request.body!.data).toBe(`client_id=app-1&client_secret=${REDACTED}&code=${encodeURIComponent(`c-${REDACTED}`)}&login=${encodeURIComponent(REDACTED_EMAIL)}&scope=a+b`);
    expect(response.body!.data).toBe(`access_token=${REDACTED}&scope=a+b`);
    expect(scrubRecording(once)).toEqual(once);
  });
});
