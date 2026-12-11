/**
 * The Python store entry (#2290), run as uploaded under `pywrangler dev`. Run it with tsx, from
 * the repo root: `pnpm exec tsx packages/store-entry-python/probe.mjs`.
 *
 * The script is what the upload builds (`withPythonStoreEntry`, #2210), not this package's
 * source: the Python entry with its two placeholders replaced by the counter driver, the verifier
 * module beside it, the driver's package, and the upload's bindings and flags. A probe-only main module wraps the default entrypoint so a valid
 * envelope can be delivered to an object of another name; the shipped entry has no such switch.
 *
 * Every call in the corpus below is judged twice: here, by the verifier module the script
 * ships, and by the Python entry. They must answer the same, refusal for refusal. The corpus is
 * signed with the shared vector's key, malformed envelopes included, so each case reaches the
 * check it is about.
 *
 * The release's vendored `python_modules/` (#2390) are the upload's own files, by the names and
 * bytes `withPythonStoreEntry` gives them, written in after `pywrangler sync` has finished and
 * before `pywrangler dev` starts, and a check proves no sync replaced them. Wrangler attaches
 * every `python_modules/` file as a Data module, the type the upload sends. What this cannot
 * show is printed as NOTE lines: it runs local workerd, not the deployed runtime, and dev's
 * `python_modules/` also holds the workers runtime SDK pywrangler installs, which the upload
 * leaves out.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID, webcrypto } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  generateScopeStoreKeyPair,
  issueScopeStoreEnvelope,
  scopeStoreBodyDigest,
  scopeStoreKeyId,
  STORE_CALL_MAX_BYTES,
} from '../contracts/dist/scope-store-envelope.js';
import * as entry from '../control-plane-api/src/store-entry.generated.ts';
import { withPythonStoreEntry } from '../control-plane-api/src/store-entry.ts';
import { classifyPythonStoreModule } from '../contracts/src/deploy.ts';

const here = dirname(fileURLToPath(import.meta.url));
const vector = JSON.parse(readFileSync(join(here, '../contracts/test/vectors/scope-store-envelope.json'), 'utf8'));
const out = join(here, '.uploaded');
const DRIVER_PACKAGE = 'driver_counter';
const DRIVER_CLASS = 'CounterStore';

let failed = 0;
function check(condition, message, extra) {
  if (condition) {
    console.log(`PASS  ${message}`);
    return;
  }
  failed++;
  console.error(`FAIL  ${message}`);
  if (extra !== undefined) console.error(`      ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`);
}

// ---- the script, as the upload builds it ----

check(!/ALLOW_ADDRESS|parse_qs|\?object=/.test(entry.STORE_ENTRY_PYTHON_SOURCE), 'the shipped Python entry has no address override');
const platformPair = await generateScopeStoreKeyPair();
function filesUnder(dir, prefix) {
  const found = [];
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    if (name.name === '__pycache__' || name.name.endsWith('.pyc')) continue;
    const rel = `${prefix}/${name.name}`;
    if (name.isDirectory()) found.push(...filesUnder(join(dir, name.name), rel));
    else found.push({ name: rel, content: readFileSync(join(dir, name.name)) });
  }
  return found;
}
const driverModules = [
  ...filesUnder(join(here, 'src', DRIVER_PACKAGE), DRIVER_PACKAGE),
  ...filesUnder(join(here, 'src', 'python_modules'), 'python_modules'),
];
const built = withPythonStoreEntry(
  { entry: `${DRIVER_PACKAGE}/store.py`, modules: driverModules },
  { className: DRIVER_CLASS, script: vector.script, callerPublicKeys: [vector.publicKey], platformPublicKeys: [platformPair.publicKey] },
);
const contentType = Object.fromEntries(built.modules.map((module) => [module.name, module.contentType]));
check(contentType[`${DRIVER_PACKAGE}/store.py`] === 'text/x-python', 'the driver module uploads as Python');
check(contentType['python_modules/vendor_probe/__init__.py'] === 'application/octet-stream', 'a vendored .py uploads as a Data module');
check(contentType['python_modules/vendor_probe/payload.txt'] === 'application/octet-stream', 'a vendored data file uploads as a Data module');
check(
  !built.modules.some((module) => /(^|\/)(workers|js|pyodide)(\/|\.py$)/.test(module.name) || module.name.includes('_workers_sdk')),
  'the uploaded script does not ship the workers runtime SDK',
);
const vendoredModules = built.modules.filter((module) => module.name.startsWith('python_modules/'));
rmSync(out, { recursive: true, force: true });
// The entry and the driver go under src/, the directory of the upload's main module. The
// vendored modules are written later, after the dev install: see "the dev server" below.
for (const module of built.modules) {
  if (vendoredModules.includes(module)) continue;
  mkdirSync(dirname(join(out, 'src', module.name)), { recursive: true });
  writeFileSync(join(out, 'src', module.name), module.content);
}
// The probe's own main. `?object=` sends the call, unverified, straight to that object, past
// the default entrypoint, so the object's own checks are what answer it. `?unconfigured=1`
// runs the entry's check with an env that has no key lists, as an upload that bound none.
writeFileSync(
  join(out, 'src', 'probe_entry.py'),
  `from urllib.parse import parse_qs, urlparse

from js import Object
from workers import Response

import ${entry.STORE_ENTRY_PYTHON_MODULE.replace(/\.py$/, '')} as store_entry
from ${entry.STORE_ENTRY_PYTHON_MODULE.replace(/\.py$/, '')} import ${entry.STORE_OBJECT_CLASS}


class _Unconfigured:
    def __init__(self, env):
        self._env = Object.fromEntries([e for e in Object.entries(env._env) if not str(e[0]).endswith("_KEYS")])


class Default(store_entry.Default):
    async def fetch(self, request):
        query = parse_qs(urlparse(request.url).query)
        if query.get("unconfigured"):
            refused = await store_entry._verified(request, _Unconfigured(self.env))
            return refused if isinstance(refused, Response) else Response("admitted", status=200)
        asked = query.get("object")
        if not asked:
            return await super().fetch(request)
        namespace = getattr(self.env, "${entry.STORE_OBJECT_BINDING}")
        stub = namespace.get(namespace.idFromName(asked[0]))
        return await stub.fetch(request.url, method="POST", headers=request.js_object.headers, body=await request.js_object.arrayBuffer())
`,
);

// The upload's plain-text bindings become the dev server's vars; the driver gets one of its own.
const vars = {
  ...Object.fromEntries(built.bindings.filter((b) => b.type === 'plain_text').map((b) => [b.name, b.text])),
  DRIVER_SETTING: 'the driver may read this',
};
const namespace = built.bindings.find((b) => b.type === 'durable_object_namespace');
writeFileSync(
  join(out, 'wrangler.jsonc'),
  JSON.stringify(
    {
      name: 'substrat-store-entry-python-probe',
      main: 'src/probe_entry.py',
      compatibility_date: built.compatibilityDate,
      compatibility_flags: built.compatibilityFlags,
      rules: [{ type: 'ESModule', globs: [`**/${entry.STORE_VERIFIER_MODULE}`] }],
      durable_objects: { bindings: [{ name: namespace.name, class_name: namespace.class_name }] },
      migrations: [{ tag: 'v1', new_sqlite_classes: [entry.STORE_OBJECT_CLASS] }],
      vars,
    },
    null,
    2,
  ),
);
copyFileSync(join(here, 'pyproject.toml'), join(out, 'pyproject.toml'));
copyFileSync(join(here, 'uv.lock'), join(out, 'uv.lock'));
copyFileSync(join(here, '.python-version'), join(out, '.python-version'));

// The verifier the script ships, loaded here, is the oracle for every call.
const { storeCallVerdict } = await import(pathToFileURL(join(out, 'src', entry.STORE_VERIFIER_MODULE)).href);

// ---- the dev server ----

const port = await new Promise((resolve, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});
// python_modules sits at the worker root, beside pyproject.toml: wrangler reads it there and
// refuses one inside the module root. `pywrangler sync` removes and rewrites that directory with
// what pyproject.toml asks for, the runtime SDK among it. So the order is enforced rather than
// raced: the sync runs to completion here, the upload's vendored modules are written over its
// output, and only then does the dev server start. Its own sync finds nothing to do, since its
// tokens are newer than pyproject.toml and the lock; the check after it is ready proves that.
const synced = spawnSync('uv', ['run', '--frozen', 'pywrangler', 'sync'], { cwd: out, stdio: 'inherit' });
if (synced.status !== 0) {
  console.error(`FAIL  pywrangler sync exited ${synced.status}`);
  process.exit(1);
}
for (const module of vendoredModules) {
  mkdirSync(dirname(join(out, module.name)), { recursive: true });
  writeFileSync(join(out, module.name), module.content);
}
const syncToken = join(out, 'python_modules', '.synced');
const syncedAt = statSync(syncToken).mtimeMs;
const child = spawn('uv', ['run', '--frozen', 'pywrangler', 'dev', '--port', String(port), '--ip', '127.0.0.1'], {
  cwd: out,
  stdio: ['ignore', 'inherit', 'inherit'],
  detached: true,
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function ready() {
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`pywrangler exited ${child.exitCode} before it was ready`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', signal: AbortSignal.timeout(90_000) });
      const text = await response.text();
      // Our own script answers an unsigned call with its own refusal; anything else is not it.
      if (response.status === 401 && text === 'unauthorized: missing') return;
      throw new Error(`port ${port} answered ${response.status} ${text.slice(0, 80)}, not the store entry`);
    } catch (err) {
      if (String(err).includes('not the store entry')) throw err;
      await sleep(500);
    }
  }
  throw new Error('pywrangler did not answer within 240s');
}

// ---- signing ----

const callerKey = await webcrypto.subtle.importKey('pkcs8', base64UrlToBytes(vector.privateKeyPkcs8), { name: 'Ed25519' }, false, ['sign']);
const platformKey = await webcrypto.subtle.importKey('pkcs8', base64UrlToBytes(platformPair.privateKey), { name: 'Ed25519' }, false, ['sign']);
const callerKid = vector.kid;
const platformKid = platformPair.kid;
const strangerKid = await scopeStoreKeyId((await generateScopeStoreKeyPair()).publicKey);
const sign = async (key, bytes) => bytesToBase64Url(new Uint8Array(await webcrypto.subtle.sign('Ed25519', key, bytes)));
const zeroNonce = 'AAAAAAAAAAAAAAAAAAAAAA';

/** A call whose canonical lines are written by hand, signed over exactly those bytes. */
async function raw({ lines, body, key = callerKey, signature }) {
  const bytes = typeof lines === 'string' ? new TextEncoder().encode(lines) : lines;
  return {
    headers: {
      'x-substrat-store-envelope': bytesToBase64Url(bytes),
      'x-substrat-store-signature': signature ?? (await sign(key, bytes)),
    },
    body,
  };
}

const now = () => Math.floor(Date.now() / 1000);
const bodyOf = (objectName, operation) => JSON.stringify({ objectName, operation, input: {} });

/** The ten lines, with one field overridden. The actor is the audience's own. */
async function linesFor(name, op, body, patch = {}) {
  const fields = {
    v: '2',
    aud: 'caller',
    kid: callerKid,
    script: vector.script,
    name,
    op,
    actor: patch.aud === 'platform' ? 'platform' : 'app',
    digest: await scopeStoreBodyDigest(body),
    iat: String(now()),
    nonce: zeroNonce,
    ...patch,
  };
  return [fields.v, fields.aud, fields.kid, fields.script, fields.name, fields.op, fields.actor, fields.digest, fields.iat, fields.nonce].join('\n');
}

async function signed(name, op, options = {}) {
  const body = options.body ?? bodyOf(name, op);
  const aud = options.aud ?? 'caller';
  const issued = await issueScopeStoreEnvelope({
    privateKey: aud === 'platform' ? platformPair.privateKey : vector.privateKeyPkcs8,
    aud,
    script: vector.script,
    name,
    op,
    body,
    actor: options.actor ?? (aud === 'platform' ? 'platform' : 'app'),
  });
  return { headers: { 'x-substrat-store-envelope': issued.header, 'x-substrat-store-signature': issued.signature }, body: options.sendBody ?? body };
}

async function send(call, query = '') {
  const response = await fetch(`http://127.0.0.1:${port}/invoke${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...call.headers },
    body: call.body,
  });
  return { status: response.status, text: await response.text() };
}

/**
 * The status of a POST that declares `length` and writes at most `chunk` of it. The server answers
 * without the body, so the destroy after the response ends the socket on purpose and its reset is
 * ignored; a reset or silence BEFORE the response rejects, with a bounded wait, rather than hang.
 */
function declaredLength(length, chunk) {
  return new Promise((resolve, reject) => {
    let answered = false;
    const timer = setTimeout(() => fail(new Error(`no response to a declared Content-Length of ${length} within 30s`)), 30_000);
    const fail = (err) => {
      clearTimeout(timer);
      req.destroy();
      reject(err);
    };
    const req = httpRequest({ host: '127.0.0.1', port, path: '/invoke', method: 'POST', headers: { 'content-length': length } }, (res) => {
      answered = true;
      clearTimeout(timer);
      res.resume();
      resolve({ status: res.statusCode });
      req.destroy();
    });
    req.on('error', (err) => {
      if (!answered) fail(new Error(`the connection failed before a response to a declared Content-Length of ${length}: ${err.message}`));
    });
    if (chunk) req.write(chunk);
    else req.end();
  });
}

const result = (answer) => JSON.parse(answer.text).result;

try {
  await ready();
  check(
    statSync(syncToken).mtimeMs === syncedAt && vendoredModules.every((module) => readFileSync(join(out, module.name)).equals(Buffer.from(module.content))),
    "pywrangler dev did not sync again, so the worker runs the upload's own vendored modules, byte for byte",
  );
  // What dev's python_modules holds beyond the upload's: each is a file the upload refuses to ship.
  const vendoredNames = new Set(vendoredModules.map((module) => module.name));
  const devOnly = filesUnder(join(out, 'python_modules'), 'python_modules')
    .map((file) => file.name)
    .filter((file) => !vendoredNames.has(file));
  const shippable = devOnly.filter((file) => {
    try {
      classifyPythonStoreModule(file);
      return true;
    } catch {
      return false;
    }
  });
  check(devOnly.length > 0 && shippable.length === 0, "every file dev's python_modules holds beyond the upload's is one the upload refuses to ship", { shippable });
  console.log('NOTE  this runs local workerd under wrangler dev, which attaches python_modules/** as Data modules,');
  console.log('      the type the upload sends; the deployed runtime is not exercised here.');
  console.log(`NOTE  dev's python_modules also holds ${devOnly.length} file(s) pywrangler installs (the workers runtime SDK`);
  console.log('      and its markers) that the upload leaves out, so this probe cannot show whether the deployed');
  console.log('      runtime provides `workers` without them.');
  const name = `tenant/vertical/${randomUUID()}/graph`;
  const other = `tenant/vertical/${randomUUID()}/graph`;

  // ---- the differential corpus ----
  const corpus = [
    ['a caller call', await signed(name, 'increment')],
    ['a platform call on a reserved operation', await signed(name, 'substrat.size', { aud: 'platform' })],
    ['the shared vector (signature good, iat stale)', { headers: { 'x-substrat-store-envelope': vector.header, 'x-substrat-store-signature': vector.signature }, body: vector.body }],
    ['the shared vector with another signature', { headers: { 'x-substrat-store-envelope': vector.header, 'x-substrat-store-signature': vector.staleSignature }, body: vector.body }],
    ['a body changed after signing', await signed(name, 'increment', { sendBody: bodyOf(name, 'increment') + ' ' })],
    ['a body naming another object', await signed(name, 'increment', { body: bodyOf(other, 'increment') })],
    ['a body naming another operation', await signed(name, 'increment', { body: bodyOf(name, 'read') })],
    ['a body that is not JSON', await signed(name, 'increment', { body: 'not json' })],
    ['no envelope header', { headers: { 'x-substrat-store-signature': 'a'.repeat(86) }, body: bodyOf(name, 'read') }],
    ['no signature header', { headers: { 'x-substrat-store-envelope': (await signed(name, 'read')).headers['x-substrat-store-envelope'] }, body: bodyOf(name, 'read') }],
    ['a header that is not base64url', { headers: { 'x-substrat-store-envelope': 'not base64url!', 'x-substrat-store-signature': 'a'.repeat(86) }, body: '{}' }],
    ['a header that is not UTF-8', await raw({ lines: new Uint8Array([0xff, 0xfe, 0x0a, 0x31]), body: '{}' })],
    ['a bad signature', await signed(name, 'increment').then((call) => ({ ...call, headers: { ...call.headers, 'x-substrat-store-signature': 'a'.repeat(86) } }))],
  ];
  const b = bodyOf(name, 'read');
  const patched = async (label, patch, key) => corpus.push([label, await raw({ lines: await linesFor(name, 'read', b, patch), body: b, key })]);
  await patched('version 1', { v: '1' });
  corpus.push(['a version 1 envelope, nine lines', await raw({ lines: (await linesFor(name, 'read', b, { v: '1' })).split('\n').toSpliced(6, 1).join('\n'), body: b })]);
  await patched('an unknown audience', { aud: 'admin' });
  await patched('a platform envelope on a driver operation', { aud: 'platform', kid: platformKid }, platformKey);
  corpus.push(['a caller envelope on a reserved operation', await raw({ lines: await linesFor(name, 'substrat.wipe', bodyOf(name, 'substrat.wipe')), body: bodyOf(name, 'substrat.wipe') })]);
  await patched('a caller envelope signed with the platform key', {}, platformKey);
  await patched('a kid no key has', { kid: strangerKid });
  await patched('another script', { script: 'substrat-store-graph-other' });
  await patched('a stale iat', { iat: String(now() - 120) });
  await patched('an iat in the future', { iat: String(now() + 120) });
  await patched('an iat with a leading zero', { iat: `0${now()}` });
  await patched('an iat in Arabic-Indic digits', { iat: '١٧٠٠٠٠٠٠٠٠' });
  await patched('a negative iat', { iat: `-${now()}` });
  await patched('an iat of 16 digits', { iat: '1'.repeat(16) });
  await patched('a nonce with its unused bits set', { nonce: 'AAAAAAAAAAAAAAAAAAAAAB' });
  await patched('a nonce of 15 bytes', { nonce: 'AAAAAAAAAAAAAAAAAAAA' });
  await patched('a kid with its unused bits set', { kid: callerKid.slice(0, 10) + 'B' });
  await patched('an uppercase digest', { digest: (await scopeStoreBodyDigest(b)).toUpperCase() });
  corpus.push(['nine lines', await raw({ lines: (await linesFor(name, 'read', b)).split('\n').slice(0, 9).join('\n'), body: b })]);
  corpus.push(['eleven lines', await raw({ lines: `${await linesFor(name, 'read', b)}\n`, body: b })]);

  let admitted = 0;
  for (const [label, call] of corpus) {
    const expected = await storeCallVerdict(new Headers(call.headers), call.body, vars);
    const answer = await send(call);
    if (expected.ok) {
      admitted++;
      check(answer.status === 200, `${label}: the Python entry admits it, as the verifier does`, answer);
    } else {
      check(answer.status === expected.status && answer.text === expected.message, `${label}: the Python entry answers ${expected.status} ${expected.message}`, answer);
    }
  }
  check(admitted === 2, 'the oracle admits the two well-formed calls, so the corpus is not refused wholesale', admitted);

  // ---- the actor a call hands the driver (K-67) ----
  const person = `person:3q2-7wAAAAA:${'5f'.repeat(32)}`;
  check(result(await send(await signed(name, 'actor', { actor: person }))) === person, 'a call hands the driver its signed actor');
  const plain = await signed(name, 'actor');
  check(result(await send({ ...plain, headers: { ...plain.headers, 'x-substrat-store-actor': person } })) === 'app', 'and never one the caller sent as a header');

  // ---- the object, the body and the driver ----
  const count = result(await send(await signed(name, 'read')));
  const attacked = await send(await signed(other, 'increment'), `?object=${encodeURIComponent(name)}`);
  check(attacked.status === 401 && attacked.text === 'unauthorized: object', 'an object refuses a valid envelope for another name', attacked);
  check(result(await send(await signed(name, 'read'))) === count, 'and its count did not move');

  // The object checks the call itself, whatever reached it: sent past the default entrypoint.
  const direct = `?object=${encodeURIComponent(name)}`;
  const unsigned = await send({ headers: {}, body: bodyOf(name, 'increment') }, direct);
  check(unsigned.status === 401 && unsigned.text === 'unauthorized: missing', 'the object refuses an unsigned call sent straight to it', unsigned);
  const forged = await signed(name, 'increment');
  const forgedAnswer = await send({ ...forged, headers: { ...forged.headers, 'x-substrat-store-signature': 'a'.repeat(86) } }, direct);
  check(forgedAnswer.status === 401 && forgedAnswer.text === 'unauthorized: signature', 'and a forged one', forgedAnswer);
  const staleAnswer = await send(await raw({ lines: await linesFor(name, 'increment', bodyOf(name, 'increment'), { iat: String(now() - 120) }), body: bodyOf(name, 'increment') }), direct);
  check(staleAnswer.status === 401 && staleAnswer.text === 'unauthorized: stale', 'and a stale one', staleAnswer);
  check(result(await send(await signed(name, 'read'))) === count, 'and its count did not move for any of them');
  const admittedDirect = await send(await signed(name, 'read'), direct);
  check(admittedDirect.status === 200, 'while a valid call sent straight to it is admitted', admittedDirect);
  const once = await signed(name, 'increment');
  const first = await send(once);
  const again = await send(once);
  check(first.status === 200 && again.status === 401 && again.text === 'unauthorized: nonce', 'the same envelope is admitted once (K-59)', { first, again });
  check(result(await send(await signed(name, 'read'))) === count + 1, 'and the driver ran for it once');

  // An upload that bound no keys answers 503, not the caller's 401.
  const unconfigured = await send(await signed(name, 'read'), '?unconfigured=1');
  check(unconfigured.status === 503 && unconfigured.text === 'this store script is not configured', 'an unconfigured store answers 503', unconfigured);
  check(result(await send(await signed(name, 'constructed'))).count === 1, 'the driver is constructed once, however many calls it serves');
  const fresh = `tenant/vertical/${randomUUID()}/graph`;
  const refused = await send(await signed(other, 'increment'), `?object=${encodeURIComponent(fresh)}`);
  check(refused.status === 401, 'a call refused at the object', refused);
  await sleep(1500);
  const constructed = result(await send(await signed(fresh, 'constructed')));
  check(constructed.count === 1 && constructed.lead_ms < 1000, 'did not construct the driver there before it was refused', constructed);

  const exact = JSON.stringify({ objectName: name, operation: 'body', input: { text: 'é   \\u00e9' } });
  check(result(await send(await signed(name, 'body', { body: exact }))) === exact, 'the driver receives the exact body that was verified');

  // ---- the limit on a call body (#2811) ----
  // A body of exactly `bytes` UTF-8 bytes naming the operation and object, padded with `fill`.
  const bodyOfSize = (bytes, operation, fill = 'x', objectName = name) => {
    const frame = (pad) => JSON.stringify({ operation, input: { pad }, objectName });
    const size = (text) => Buffer.byteLength(text, 'utf8');
    const base = size(frame(''));
    const count = Math.floor((bytes - base) / size(fill));
    const body = frame(fill.repeat(count) + 'x'.repeat(bytes - base - count * size(fill)));
    if (size(body) !== bytes) throw new Error(`built ${size(body)} bytes, not ${bytes}`);
    return body;
  };
  const tooLarge = `payload too large: at most ${STORE_CALL_MAX_BYTES} bytes`;
  // Refused on its declared length, before it is read. Only a few bytes are written against the
  // declared length, so the answer cannot depend on a race with the server closing mid-upload.
  const declaredOver = await declaredLength(String(STORE_CALL_MAX_BYTES + 1), 'x');
  check(declaredOver.status === 413, 'a body declared over the limit is answered 413 before it is read', declaredOver);
  // A non-ASCII digit says nothing about the length, so the body read decides. The runtime may refuse such a header itself.
  const odd = await declaredLength('\u00b2');
  check(odd.status < 500, 'a Content-Length of a non-ASCII digit is no 500', odd);
  const countBefore = result(await send(await signed(name, 'read')));
  // Over the limit and chunked, with no Content-Length: read to the limit and refused there. A body
  // over the limit WITH a Content-Length is the declared-length case above; uploading it whole would
  // race the server closing after its early 413.
  const over = bodyOfSize(STORE_CALL_MAX_BYTES + 1, 'increment');
  const overBytes = Buffer.from(over, 'utf8');
  // Every byte is sent before the entry can decide, so the 413 cannot race the upload. The object is
  // probed the same way: its route forwards the body as a stream, so a declared length alone would wait.
  const sendChunked = async (query = '') => {
    const response = await fetch(`http://127.0.0.1:${port}/invoke${query}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(await signed(name, 'increment', { body: over })).headers },
      body: new ReadableStream({
        start(controller) {
          for (let at = 0; at < overBytes.length; at += 256 * 1024) controller.enqueue(overBytes.subarray(at, at + 256 * 1024));
          controller.close();
        },
      }),
      duplex: 'half',
    });
    return { status: response.status, text: await response.text() };
  };
  const chunked = await sendChunked();
  check(chunked.status === 413 && chunked.text === tooLarge, 'a body over the limit with no Content-Length is 413', chunked.status);
  const objectSide = await sendChunked(`?object=${encodeURIComponent(name)}`);
  check(objectSide.status === 413, 'and the object refuses it too', objectSide.status);
  check(result(await send(await signed(name, 'read'))) === countBefore, 'the driver was not reached by any of them');
  // At the limit, with characters of two, three and four bytes: the driver gets the bytes that were signed.
  const atLimit = bodyOfSize(STORE_CALL_MAX_BYTES, 'inspect', 'é€\u{1f600}');
  const admittedAtLimit = await send(await signed(name, 'inspect', { body: atLimit }));
  check(
    admittedAtLimit.status === 200 &&
      JSON.stringify(result(admittedAtLimit)) === JSON.stringify({ bytes: STORE_CALL_MAX_BYTES, sha256: createHash('sha256').update(atLimit, 'utf8').digest('hex') }),
    'a body at the limit is admitted and the driver receives its exact bytes, non-ASCII included',
    admittedAtLimit.status === 200 ? result(admittedAtLimit) : admittedAtLimit,
  );
  // Bytes nobody signed are refused: a BOM, an FF for a U+FFFD, a cut multi-byte sequence.
  const canonical = JSON.stringify({ operation: 'inspect', input: { s: 'a�bé' }, objectName: name });
  const good = Buffer.from(canonical, 'utf8');
  const cut = good.indexOf(Buffer.from([0xef, 0xbf, 0xbd]));
  const lead = good.lastIndexOf(0xc3);
  const unsignedBytes = [
    ['a BOM', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), good])],
    ['an FF for a U+FFFD', Buffer.concat([good.subarray(0, cut), Buffer.from([0xff]), good.subarray(cut + 3)])],
    ['a cut sequence', Buffer.concat([good.subarray(0, lead + 1), good.subarray(lead + 2)])],
  ];
  const canonicalCall = await signed(name, 'inspect', { body: canonical });
  for (const [label, bytes] of unsignedBytes) {
    const refusedBytes = await fetch(`http://127.0.0.1:${port}/invoke`, { method: 'POST', headers: canonicalCall.headers, body: bytes });
    check(refusedBytes.status === 401 && (await refusedBytes.text()) === 'unauthorized: digest', `${label} on a signed body is refused as a digest mismatch`);
  }
  const literal = await send(canonicalCall);
  check(literal.status === 200 && result(literal).sha256 === createHash('sha256').update(canonical, 'utf8').digest('hex'), 'the canonical body with a literal U+FFFD is admitted as signed');
  const lastAfter = await send(await signed(name, 'read'));
  check(lastAfter.status === 200, 'and the entry serves the next call after a body that size');

  // ---- the door fence (D-71): the same fence as the JavaScript entry, over this entry's own bridge ----
  const fencedName = `${name}-fenced`;
  check((await send(await signed(fencedName, 'increment'))).status === 200, 'a caller call on a live object is admitted');
  const staleCaller = await signed(fencedName, 'increment');
  const fenced = await send(await signed(fencedName, 'substrat.fence', { aud: 'platform' }));
  check(fenced.status === 200 && JSON.stringify(result(fenced)) === '{}', 'the fence reaches the driver as its wipe, and answers what the wipe answers', fenced);
  const refusedLate = await send(staleCaller);
  check(refusedLate.status === 410 && JSON.parse(refusedLate.text).error.code === 'store_fenced', 'a call signed before the fence and delivered after the wipe is refused', refusedLate);
  const refusedStage = await send(await signed(fencedName, 'substrat.stage-page', { aud: 'platform' }));
  check(refusedStage.status === 410, 'a platform call that writes is refused', refusedStage);
  const sizeAfter = await send(await signed(fencedName, 'substrat.size', { aud: 'platform' }));
  check(sizeAfter.status === 200 && result(sizeAfter) === 0, 'a platform read goes through, and the object holds nothing', sizeAfter);
  check((await send(await signed(fencedName, 'substrat.fence', { aud: 'platform' }))).status === 200, 'a fence asked again answers the same');
  check((await send(await signed(fencedName, 'increment'))).status === 410, 'and the object is still fenced after the driver took the mark with its wipe');

  const env = result(await send(await signed(name, 'env')));
  check(JSON.stringify(env.given) === JSON.stringify(['DRIVER_SETTING']), "the driver's env has none of the entry's bindings", env);
  check(env.importable.length === 0, 'an importable env reads nothing (disallow_importable_env)', env);
  check(env.exports === false, 'the driver has no ctx.exports (disable_ctx_exports)', env);

  // Asked before the vendored module is imported, so everything loaded is the runtime's, the
  // entry's, the probe's main or the driver's own.
  const modules = result(await send(await signed(name, 'modules')));
  const ours = new Set([DRIVER_PACKAGE, 'probe_entry']);
  const shadowable = [...new Set([...modules.stdlib, ...modules.loaded])].filter((top) => !ours.has(top));
  const vendorable = shadowable.filter((top) => {
    try {
      classifyPythonStoreModule(`python_modules/${top}.py`);
      return true;
    } catch {
      return false;
    }
  });
  check(
    modules.stdlib.length > 0 && modules.loaded.includes('workers') && vendorable.length === 0,
    "a release may vendor no name the runtime's standard library holds or the running worker has loaded",
    { vendorable },
  );
  check(!modules.loaded.includes('vendor_probe'), 'and the vendored module was not loaded before the driver imported it', modules.loaded);

  const vendored = result(await send(await signed(name, 'vendored')));
  check(vendored.label === 'vendor-probe' && vendored.payload === 'payload-ok', 'the driver imports a vendored module and reads its data file', vendored);

  check(result(await send(await signed(name, 'set-alarm'))) === true, 'the driver sets an alarm');
  let alarms = 0;
  for (let i = 0; i < 40 && alarms === 0; i++) {
    await sleep(250);
    alarms = result(await send(await signed(name, 'alarms')));
  }
  check(alarms === 1, "the object's alarm reaches the driver", alarms);
} catch (err) {
  failed++;
  console.error(`FAIL  ${err?.stack ?? err}`);
} finally {
  // The dev server is a tree (uv, pywrangler, wrangler, workerd): end the whole group.
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {}
}
if (failed > 0) {
  console.error(`python store entry: ${failed} failed`);
  process.exit(1);
}
console.log('python store entry passed');
