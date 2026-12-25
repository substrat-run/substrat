/**
 * #4315 (docs/rfc/source-item-presign.md §17, proposal step 1): the platform's SigV4 signer, held to
 * AWS's published vectors.
 *
 * Source of the generic vectors: AWS's SigV4 test suite as AWS publishes it with its C signer,
 * https://github.com/awslabs/aws-c-auth/tree/main/tests/aws-signing-test-suite/v4 — for each case its
 * `context.json`, `request.txt`, `header-canonical-request.txt`, `header-string-to-sign.txt`,
 * `header-signature.txt`, `query-canonical-request.txt`, `query-string-to-sign.txt` and
 * `query-signature.txt`, copied verbatim below. Every case shares the context: access key
 * `AKIDEXAMPLE`, secret `wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY` (a `+` and a `/` in it), region
 * `us-east-1`, service `service`, 2015-08-30T12:36:00Z, a presigned life of 3600 seconds.
 *
 * Source of the S3 vectors: the examples in Amazon S3's API reference, "Signature Calculations for the
 * Authorization Header" (sig-v4-header-based-auth.html, GET Object with a range) and "Authenticating
 * Requests: Using Query Parameters" (sigv4-query-string-auth.html, the presigned GET of test.txt).
 */
import { describe, expect, it } from 'vitest';
import {
  SIGV4_EMPTY_PAYLOAD,
  SIGV4_UNSIGNED_PAYLOAD,
  judgeSourceUploadLink,
  presignSigV4,
  sigV4WirePath,
  signSigV4Headers,
  type SigV4Request,
} from '../src/index.js';

const NOW = Date.UTC(2015, 7, 30, 12, 36, 0);
const SUITE = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' };
const HOST = 'example.amazonaws.com';
const SCOPE = '20150830/us-east-1/service/aws4_request';
const AUTH_QUERY = 'X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIDEXAMPLE%2F20150830%2Fus-east-1%2Fservice%2Faws4_request&X-Amz-Date=20150830T123600Z&X-Amz-Expires=3600';
const TOKEN = '6e86291e8372ff2a2260956d9b8aae1d763fbf315fa00fa31553b73ebf194267';

interface Vector {
  name: string;
  method: string;
  path: string;
  query?: [string, string][];
  headers?: Record<string, string>;
  token?: string;
  body?: string;
  header: { canonical: string; sts: string; signature: string };
  query_: { canonical: string; sts: string; signature: string };
}

const BODY_HASH = '9095672bbd1f56dfc5b65f3e153adc8731a4a654192329106275f4c7b24d0b6e';

const VECTORS: Vector[] = [
  {
    name: 'get-vanilla',
    method: 'GET',
    path: '/',
    header: {
      canonical: `GET\n/\n\nhost:${HOST}\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\n${SIGV4_EMPTY_PAYLOAD}`,
      sts: `AWS4-HMAC-SHA256\n20150830T123600Z\n${SCOPE}\nbb579772317eb040ac9ed261061d46c1f17a8133879d6129b6e1c25292927e63`,
      signature: '5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31',
    },
    query_: {
      canonical: `GET\n/\n${AUTH_QUERY}&X-Amz-SignedHeaders=host\nhost:${HOST}\n\nhost\n${SIGV4_EMPTY_PAYLOAD}`,
      sts: `AWS4-HMAC-SHA256\n20150830T123600Z\n${SCOPE}\nbb7705b4aa3cb8e8f5e1e0b3d4c0b64030797a313c8ceee43e33117cc43eadc5`,
      signature: 'e93c787ed7f371d5c6b165c1b38ede9550f4dce4144713e844b25b7192d3865d',
    },
  },
  {
    // A space in the path, not normalised: S3's case, a key is the literal key.
    name: 'get-space-unnormalized',
    method: 'GET',
    path: '/example space/',
    header: {
      canonical: `GET\n/example%20space/\n\nhost:${HOST}\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\n${SIGV4_EMPTY_PAYLOAD}`,
      sts: `AWS4-HMAC-SHA256\n20150830T123600Z\n${SCOPE}\n63ee75631ed7234ae61b5f736dfc7754cdccfedbff4b5128a915706ee9390d86`,
      signature: '652487583200325589f1fba4c7e578f72c47cb61beeca81406b39ddec1366741',
    },
    query_: {
      canonical: `GET\n/example%20space/\n${AUTH_QUERY}&X-Amz-SignedHeaders=host\nhost:${HOST}\n\nhost\n${SIGV4_EMPTY_PAYLOAD}`,
      sts: `AWS4-HMAC-SHA256\n20150830T123600Z\n${SCOPE}\ncc3dd817bd405e51225826ec4934a96d065d6af5b6b0163c7a5abbd26a84519e`,
      signature: '7a1f416954786484c9824d93c1f26ef64acb9b1b6c9154d08c9f07d0e394abf6',
    },
  },
  {
    name: 'get-utf8',
    method: 'GET',
    path: '/\u1234',
    header: {
      canonical: `GET\n/%E1%88%B4\n\nhost:${HOST}\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\n${SIGV4_EMPTY_PAYLOAD}`,
      sts: `AWS4-HMAC-SHA256\n20150830T123600Z\n${SCOPE}\n2a0a97d02205e45ce2e994789806b19270cfbbb0921b278ccf58f5249ac42102`,
      signature: '8318018e0b0f223aa2bbf98705b62bb787dc9c0e678f255a891fd03141be5d85',
    },
    query_: {
      canonical: `GET\n/%E1%88%B4\n${AUTH_QUERY}&X-Amz-SignedHeaders=host\nhost:${HOST}\n\nhost\n${SIGV4_EMPTY_PAYLOAD}`,
      sts: `AWS4-HMAC-SHA256\n20150830T123600Z\n${SCOPE}\nd8f78e05d0d9bb1c16ae1e60ed405de76cfb8fdcd3e414ffe65fad563b996d66`,
      signature: '10eae3f14a260bd3911cc6d008d3c576d143b05b62f09782a7a4b37f52178e44',
    },
  },
  {
    name: 'get-unreserved',
    method: 'GET',
    path: '/-._~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
    header: {
      canonical: `GET\n/-._~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz\n\nhost:${HOST}\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\n${SIGV4_EMPTY_PAYLOAD}`,
      sts: `AWS4-HMAC-SHA256\n20150830T123600Z\n${SCOPE}\n6a968768eefaa713e2a6b16b589a8ea192661f098f37349f4e2c0082757446f9`,
      signature: '07ef7494c76fa4850883e2b006601f940f8a34d404d0cfa977f52a65bbf5f24f',
    },
    query_: {
      canonical: `GET\n/-._~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz\n${AUTH_QUERY}&X-Amz-SignedHeaders=host\nhost:${HOST}\n\nhost\n${SIGV4_EMPTY_PAYLOAD}`,
      sts: `AWS4-HMAC-SHA256\n20150830T123600Z\n${SCOPE}\n3134f2fbc6ef58f34b74b01643a159bfccbc121ea4288a4b75e65bc805d08219`,
      signature: '95968482db1b9e0fadef6efc1bd24689f77c77d9ef56919c96a28cc92e0d6005',
    },
  },
  {
    name: 'get-vanilla-with-session-token',
    method: 'GET',
    path: '/',
    token: TOKEN,
    header: {
      canonical: `GET\n/\n\nhost:${HOST}\nx-amz-date:20150830T123600Z\nx-amz-security-token:${TOKEN}\n\nhost;x-amz-date;x-amz-security-token\n${SIGV4_EMPTY_PAYLOAD}`,
      sts: `AWS4-HMAC-SHA256\n20150830T123600Z\n${SCOPE}\n067b36aa60031588cea4a4cde1f21215227a047690c72247f1d70b32fbbfad2b`,
      signature: '07ec1639c89043aa0e3e2de82b96708f198cceab042d4a97044c66dd9f74e7f8',
    },
    query_: {
      canonical: `GET\n/\n${AUTH_QUERY}&X-Amz-Security-Token=${TOKEN}&X-Amz-SignedHeaders=host\nhost:${HOST}\n\nhost\n${SIGV4_EMPTY_PAYLOAD}`,
      sts: `AWS4-HMAC-SHA256\n20150830T123600Z\n${SCOPE}\ncb30434103085aa9e73780fc60dc9a9df818fd2a7b1de12a9f6f4d791f898761`,
      signature: '7ff2b50b376cb4d151970630573d6291dc128cc5c2a12ffb237f73cc53f67b6c',
    },
  },
  {
    name: 'get-vanilla-query-order-encoded',
    method: 'GET',
    path: '/',
    query: [
      ['Param-3', 'Value3'],
      ['Param', 'Value2'],
      ['\u1234', 'Value1'],
    ],
    header: {
      canonical: `GET\n/\n%E1%88%B4=Value1&Param=Value2&Param-3=Value3\nhost:${HOST}\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\n${SIGV4_EMPTY_PAYLOAD}`,
      sts: `AWS4-HMAC-SHA256\n20150830T123600Z\n${SCOPE}\n868294f5c38bd141c4972a373a76654f1418a8e4fc18b2e7903ae45e8ae0ec71`,
      signature: '371d3713e185cc334048618a97f809c9ffe339c62934c032af5a0e595648fcac',
    },
    query_: {
      canonical: `GET\n/\n%E1%88%B4=Value1&Param=Value2&Param-3=Value3&${AUTH_QUERY}&X-Amz-SignedHeaders=host\nhost:${HOST}\n\nhost\n${SIGV4_EMPTY_PAYLOAD}`,
      sts: `AWS4-HMAC-SHA256\n20150830T123600Z\n${SCOPE}\n9808d6cdc8245c74e705c68350fc6a62b91778cdd613890e5d177998c02c6f53`,
      signature: 'c5f1848ceec943ac2ca68ee720460c23aaae30a2300586597ada94c4a65e4787',
    },
  },
  {
    name: 'post-vanilla',
    method: 'POST',
    path: '/',
    header: {
      canonical: `POST\n/\n\nhost:${HOST}\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\n${SIGV4_EMPTY_PAYLOAD}`,
      sts: `AWS4-HMAC-SHA256\n20150830T123600Z\n${SCOPE}\n553f88c9e4d10fc9e109e2aeb65f030801b70c2f6468faca261d401ae622fc87`,
      signature: '5da7c1a2acd57cee7505fc6676e4e544621c30862966e37dddb68e92efbe5d6b',
    },
    query_: {
      canonical: `POST\n/\n${AUTH_QUERY}&X-Amz-SignedHeaders=host\nhost:${HOST}\n\nhost\n${SIGV4_EMPTY_PAYLOAD}`,
      sts: `AWS4-HMAC-SHA256\n20150830T123600Z\n${SCOPE}\nd27fc6fe1afc1d88b248c5ae9194ec0943a693dd6d81d8d815c88a369eb0471e`,
      signature: '2ce6e6d2e0cf2f9d1b55fafec88cd20574c31dc2e7631979f71ba2310083e95b',
    },
  },
  {
    // `sign_body: true`: the body's hash is signed, and in the headers rides as x-amz-content-sha256.
    name: 'post-x-www-form-urlencoded',
    method: 'POST',
    path: '/',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': '13' },
    body: 'Param1=value1',
    header: {
      canonical: `POST\n/\n\ncontent-length:13\ncontent-type:application/x-www-form-urlencoded\nhost:${HOST}\nx-amz-content-sha256:${BODY_HASH}\nx-amz-date:20150830T123600Z\n\ncontent-length;content-type;host;x-amz-content-sha256;x-amz-date\n${BODY_HASH}`,
      sts: `AWS4-HMAC-SHA256\n20150830T123600Z\n${SCOPE}\nb1edd1d03544c25390e32085d55b57acc9a3961bb59415ff86c45c3d89d16cfb`,
      signature: 'd3875051da38690788ef43de4db0d8f280229d82040bfac253562e56c3f20e0b',
    },
    query_: {
      canonical: `POST\n/\n${AUTH_QUERY}&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost\ncontent-length:13\ncontent-type:application/x-www-form-urlencoded\nhost:${HOST}\n\ncontent-length;content-type;host\n${BODY_HASH}`,
      sts: `AWS4-HMAC-SHA256\n20150830T123600Z\n${SCOPE}\nee5059a7c437165a28d0e775e6498be428761255d657d8c04cb1baa41de6514c`,
      signature: '89a40deed0f26f9461242825a082d2222717248abc7ab41f552ad84a94ad46e9',
    },
  },
  {
    name: 'get-header-value-trim',
    method: 'GET',
    path: '/',
    headers: { 'My-Header1': ' value1', 'My-Header2': ' "a   b   c"' },
    header: {
      canonical: `GET\n/\n\nhost:${HOST}\nmy-header1:value1\nmy-header2:"a b c"\nx-amz-date:20150830T123600Z\n\nhost;my-header1;my-header2;x-amz-date\n${SIGV4_EMPTY_PAYLOAD}`,
      sts: `AWS4-HMAC-SHA256\n20150830T123600Z\n${SCOPE}\na726db9b0df21c14f559d0a978e563112acb1b9e05476f0a6a1c7d68f28605c7`,
      signature: 'acc3ed3afb60bb290fc8d2dd0098b9911fcaa05412b367055dee359757a9c736',
    },
    query_: {
      canonical: `GET\n/\n${AUTH_QUERY}&X-Amz-SignedHeaders=host%3Bmy-header1%3Bmy-header2\nhost:${HOST}\nmy-header1:value1\nmy-header2:"a b c"\n\nhost;my-header1;my-header2\n${SIGV4_EMPTY_PAYLOAD}`,
      sts: `AWS4-HMAC-SHA256\n20150830T123600Z\n${SCOPE}\n84c9e353b6161b689210977f93b93e6a7182f9ecb2ceae8af8c3d86b080a88ae`,
      signature: 'e7bb0fd515e125e1aec2ecc4c0c17484fb06f6846b927c35e46005dd3df3acd4',
    },
  },
];

const requestOf = (v: Vector): SigV4Request => ({
  method: v.method,
  host: HOST,
  path: v.path,
  ...(v.query ? { query: v.query } : {}),
  ...(v.headers ? { headers: v.headers } : {}),
  credentials: { ...SUITE, ...(v.token ? { sessionToken: v.token } : {}) },
  region: 'us-east-1',
  service: 'service',
  now: NOW,
});

describe("AWS's SigV4 suite (aws-c-auth tests/aws-signing-test-suite/v4)", () => {
  it.each(VECTORS)('$name: header signing, every stage', async (v) => {
    const payloadHash = v.body === undefined ? SIGV4_EMPTY_PAYLOAD : BODY_HASH;
    const signed = await signSigV4Headers(requestOf(v), { payloadHash, contentSha256: v.body !== undefined });
    expect(signed.canonicalRequest).toBe(v.header.canonical);
    expect(signed.stringToSign).toBe(v.header.sts);
    expect(signed.signature).toBe(v.header.signature);
    expect(signed.headers.authorization).toBe(
      `AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/${SCOPE}, SignedHeaders=${v.header.canonical.split('\n').at(-2)}, Signature=${v.header.signature}`,
    );
  });

  it.each(VECTORS)('$name: presigned query, every stage', async (v) => {
    const payloadHash = v.body === undefined ? SIGV4_EMPTY_PAYLOAD : BODY_HASH;
    const signed = await presignSigV4(requestOf(v), { expiresInSeconds: 3600, payloadHash });
    expect(signed.canonicalRequest).toBe(v.query_.canonical);
    expect(signed.stringToSign).toBe(v.query_.sts);
    expect(signed.signature).toBe(v.query_.signature);
    expect(signed.url).toBe(`https://${HOST}${v.query_.canonical.split('\n')[1]}?${v.query_.canonical.split('\n')[2]}&X-Amz-Signature=${v.query_.signature}`);
  });
});

describe("Amazon S3's documented examples", () => {
  const S3 = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' };
  const at = Date.UTC(2013, 4, 24);
  const base = { host: 'examplebucket.s3.amazonaws.com', credentials: S3, region: 'us-east-1', service: 's3', now: at } as const;

  it('GET Object with a range, signed in the headers', async () => {
    const signed = await signSigV4Headers({ ...base, method: 'GET', path: '/test.txt', headers: { range: 'bytes=0-9' } }, { payloadHash: SIGV4_EMPTY_PAYLOAD, contentSha256: true });
    expect(signed.signature).toBe('f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
  });

  it('the presigned GET of test.txt for a day, its payload unsigned', async () => {
    const signed = await presignSigV4({ ...base, method: 'GET', path: '/test.txt' }, { expiresInSeconds: 86_400 });
    expect(signed.canonicalRequest.endsWith(`\nhost\n${SIGV4_UNSIGNED_PAYLOAD}`)).toBe(true);
    expect(signed.signature).toBe('aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404');
  });
});

describe('S3 keys outside the plain set, and the link check that judges them', () => {
  const now = Date.UTC(2026, 11, 25, 12);
  const key = 'in box/Ärger + 100%.pdf';
  const credentials = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'odd/+secret' };

  it('encodes each segment once, keeping /: a space, unicode, + and % become their bytes', () => {
    expect(sigV4WirePath(`/${key}`)).toBe('/in%20box/%C3%84rger%20%2B%20100%25.pdf');
  });

  it.each(['path', 'virtual-hosted'] as const)('a %s-style part link is admitted by judgeSourceUploadLink, for PUT and with its signed length', async (urlStyle) => {
    const host = urlStyle === 'path' ? 's3.example.net' : 'bucket.s3.example.net';
    const path = urlStyle === 'path' ? `/bucket/${key}` : `/${key}`;
    const signed = await presignSigV4(
      { method: 'PUT', host, path, query: [['partNumber', '3'], ['uploadId', 'u/1+=']], headers: { 'content-length': '16777216' }, credentials, region: 'us-east-1', service: 's3', now },
      { expiresInSeconds: 300 },
    );
    expect(signed.canonicalRequest.startsWith('PUT\n')).toBe(true);
    const judged = judgeSourceUploadLink(signed.url, { kind: 'part', partNumber: 3, uploadId: 'u/1+=', typedHost: 's3.example.net', urlStyle, bucket: 'bucket', key, now, expiresInSeconds: 300 });
    expect(judged).toEqual({ ok: true, expiresAt: new Date(now + 300_000).toISOString() });
  });

  it('carries a session token in the query, inside the signature, and the secret nowhere', async () => {
    const signed = await presignSigV4(
      { method: 'PUT', host: 's3.example.net', path: '/bucket/a', headers: { 'content-length': '1' }, credentials: { ...credentials, sessionToken: 'tok+/=' }, region: 'eu-1', service: 's3', now },
      { expiresInSeconds: 60 },
    );
    expect(signed.url).toContain('X-Amz-Security-Token=tok%2B%2F%3D');
    expect(signed.canonicalRequest).toContain('X-Amz-Security-Token=tok%2B%2F%3D');
    for (const text of [signed.url, signed.canonicalRequest, signed.stringToSign]) expect(text).not.toContain('secret');
  });

  it('binds the method: the same link signed for GET is another signature', async () => {
    const req = { host: 's3.example.net', path: '/bucket/a', credentials, region: 'us-east-1', service: 's3', now } as const;
    const put = await presignSigV4({ ...req, method: 'PUT' }, { expiresInSeconds: 60 });
    const get = await presignSigV4({ ...req, method: 'GET' }, { expiresInSeconds: 60 });
    expect(put.signature).not.toBe(get.signature);
  });

  it('refuses a header it cannot sign, and a life past seven days', async () => {
    const req = { method: 'PUT', host: 'h', path: '/b/a', credentials, region: 'r', service: 's3', now } as const;
    await expect(signSigV4Headers({ ...req, headers: { 'x-a': 'one\r\ntwo' } }, { payloadHash: SIGV4_EMPTY_PAYLOAD })).rejects.toThrow(/cannot be signed/);
    await expect(signSigV4Headers({ ...req, headers: { Host: 'other' } }, { payloadHash: SIGV4_EMPTY_PAYLOAD })).rejects.toThrow(/named twice/);
    await expect(presignSigV4(req, { expiresInSeconds: 604_801 })).rejects.toThrow(/7 days/);
  });
});
