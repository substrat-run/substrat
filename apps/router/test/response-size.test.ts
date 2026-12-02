import { describe, expect, it } from 'vitest';
import { RESPONSE_SIZE } from '@substrat-run/contracts';
import { responseSizeOf } from '../src/response-size.js';

const GET = { method: 'GET' };
const known = (bytes: number) => ({ code: RESPONSE_SIZE.known, bytes });
const unknown = { code: RESPONSE_SIZE.unknown };
const body = (n: number) => new Uint8Array(n);

describe('responseSizeOf (#3709)', () => {
  it.each([
    ['a Content-Length', GET, () => new Response(body(1234), { headers: { 'content-length': '1234' } }), known(1234)],
    ['a body with no Content-Length', GET, () => new Response('streamed'), unknown],
    ['a Content-Length that is not a length', GET, () => new Response(body(3), { headers: { 'content-length': '3, 3' } }), unknown],
    [
      "a 206's Content-Range span, over its Content-Length",
      GET,
      () => new Response(body(100), { status: 206, headers: { 'content-range': 'bytes 100-199/5000', 'content-length': '999' } }),
      known(100),
    ],
    ['a 206 whose complete length is unknown', GET, () => new Response(body(10), { status: 206, headers: { 'content-range': 'bytes 0-9/*' } }), known(10)],
    ['a 206 with a malformed Content-Range', GET, () => new Response(body(10), { status: 206, headers: { 'content-range': 'bytes 9-0/10', 'content-length': '10' } }), unknown],
    [
      'a multipart 206, which carries no Content-Range of its own',
      GET,
      () => new Response(body(300), { status: 206, headers: { 'content-type': 'multipart/byteranges; boundary=x', 'content-length': '300' } }),
      known(300),
    ],
    ['a HEAD, whose Content-Length names a body it does not send', { method: 'HEAD' }, () => new Response(null, { headers: { 'content-length': '5000' } }), known(0)],
    ['a 204', GET, () => new Response(null, { status: 204 }), known(0)],
    ['a 304', GET, () => new Response(null, { status: 304, headers: { 'content-length': '5000' } }), known(0)],
    ['a null body', GET, () => new Response(null, { status: 200 }), known(0)],
    // A 101 cannot be constructed outside workerd; the router sees one when a WebSocket upgrades.
    ['an upgrade, whose bytes go over the socket', GET, () => ({ status: 101, headers: new Headers(), body: null }) as unknown as Response, unknown],
    ['a dispatch that threw, with no response', GET, () => null, unknown],
  ])('%s', (_, request, response, expected) => {
    expect(responseSizeOf(request, response())).toEqual(expected);
  });
});
