// node --test: the remote cache's HTTP surface against an in-memory bucket.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from './worker.mjs';

function bucket() {
  const objects = new Map();
  const meta = (key) => {
    const o = objects.get(key);
    return o && { size: o.bytes.byteLength, customMetadata: o.customMetadata };
  };
  return {
    objects,
    async head(key) { return meta(key) ?? null; },
    async get(key) {
      const o = objects.get(key);
      return o ? { ...meta(key), body: new Blob([o.bytes]).stream() } : null;
    },
    async put(key, body, { customMetadata } = {}) {
      objects.set(key, { bytes: new Uint8Array(await new Response(body).arrayBuffer()), customMetadata });
    },
  };
}

const env = () => ({ CACHE: bucket(), TURBO_WRITE_TOKEN: 'w-token', TURBO_READ_TOKEN: 'r-token' });
const call = (e, method, path, { token, body, headers } = {}) =>
  handle(new Request(`https://cache.test${path}`, {
    method,
    body,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
  }), e);

test('the write token stores an artifact with its tag, and the read token gets both back', async () => {
  const e = env();
  const put = await call(e, 'PUT', '/v8/artifacts/abc123?slug=substrat', {
    token: 'w-token', body: 'artifact-bytes', headers: { 'x-artifact-tag': 'sig', 'x-artifact-duration': '420' },
  });
  assert.equal(put.status, 202);
  assert.deepEqual([...e.CACHE.objects.keys()], ['substrat/abc123']);

  const got = await call(e, 'GET', '/v8/artifacts/abc123?slug=substrat', { token: 'r-token' });
  assert.equal(got.status, 200);
  assert.equal(await got.text(), 'artifact-bytes');
  assert.equal(got.headers.get('x-artifact-tag'), 'sig');
  assert.equal(got.headers.get('x-artifact-duration'), '420');

  const head = await call(e, 'HEAD', '/v8/artifacts/abc123?slug=substrat', { token: 'r-token' });
  assert.equal(head.status, 200);
  const query = await call(e, 'POST', '/v8/artifacts?slug=substrat', {
    token: 'r-token', body: JSON.stringify({ hashes: ['abc123', 'nothere'] }),
  });
  assert.deepEqual(await query.json(), { abc123: { size: 14, taskDurationMs: 420, tag: 'sig' }, nothere: null });
});

test('the read token cannot write, and nothing is stored', async () => {
  const e = env();
  const res = await call(e, 'PUT', '/v8/artifacts/abc123?slug=substrat', { token: 'r-token', body: 'x' });
  assert.equal(res.status, 403);
  assert.equal(e.CACHE.objects.size, 0);
});

test('no token, an unknown one, or one when the worker has none configured is refused', async () => {
  const e = env();
  for (const token of [undefined, 'w-tokenX', 'w-toke']) {
    assert.equal((await call(e, 'GET', '/v8/artifacts/status', { token })).status, 401);
  }
  const bare = { CACHE: bucket() };
  assert.equal((await call(bare, 'GET', '/v8/artifacts/status', { token: '' })).status, 401);
  assert.equal((await call(bare, 'GET', '/v8/artifacts/status', { token: 'undefined' })).status, 401);
});

test('teams are separate key spaces, and a team is required', async () => {
  const e = env();
  await call(e, 'PUT', '/v8/artifacts/abc?slug=a', { token: 'w-token', body: 'x' });
  assert.equal((await call(e, 'GET', '/v8/artifacts/abc?slug=b', { token: 'r-token' })).status, 404);
  assert.equal((await call(e, 'GET', '/v8/artifacts/abc?teamId=a', { token: 'r-token' })).status, 200);
  assert.equal((await call(e, 'GET', '/v8/artifacts/abc', { token: 'r-token' })).status, 400);
  assert.equal((await call(e, 'GET', '/v8/artifacts/abc?slug=../x', { token: 'r-token' })).status, 400);
});

test('a hash that is not alphanumeric names no artifact', async () => {
  const e = env();
  const res = await call(e, 'PUT', '/v8/artifacts/..%2Fother?slug=a', { token: 'w-token', body: 'x' });
  assert.equal(res.status, 404);
  assert.equal(e.CACHE.objects.size, 0);
});

test('status and events answer for either token', async () => {
  const e = env();
  const status = await call(e, 'GET', '/v8/artifacts/status', { token: 'r-token' });
  assert.deepEqual(await status.json(), { status: 'enabled' });
  assert.equal((await call(e, 'POST', '/v8/artifacts/events', { token: 'r-token', body: '[]' })).status, 200);
});
