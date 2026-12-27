// Package a complete substrat-region fleet for celld 0.6.3. The private key
// stays with the build signer. Only the signed manifest and module travel.
import { createHash, createPrivateKey } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { build } from 'esbuild';
import { CompactSign } from 'jose';

const [, , plan, keyFile, output] = process.argv;
if (!plan || !keyFile || !output) throw new Error('Expected plan.json, Ed25519 PEM key path and output path');
const { regionId, previous, releases } = JSON.parse(readFileSync(plan, 'utf8'));
if (typeof regionId !== 'string' || !/^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(regionId) ||
    (previous !== null && (typeof previous !== 'string' || !/^[a-f0-9]{16}$/.test(previous))) ||
    !Array.isArray(releases) || !releases.length) throw new Error('Expected regionId, previous version (null for first deploy) and releases');
const modules = {};
for (const { app, release, path } of releases) {
  const key = JSON.stringify([app, release]);
  if (typeof app !== 'string' || !app || typeof release !== 'string' || !release || key in modules) throw new Error('Expected distinct app and release pairs');
  modules[key] = readFileSync(resolve(dirname(plan), path), 'utf8');
  if (!modules[key].trim()) throw new Error('Empty release module');
}
const root = resolve(import.meta.dirname, '..');
const config = JSON.parse(readFileSync(resolve(root, 'wrangler.celld.jsonc'), 'utf8'));
const result = await build({
  entryPoints: [resolve(root, config.main)], bundle: true, minify: true, write: false,
  format: 'esm', platform: 'neutral', conditions: ['workerd', 'worker', 'import'],
  mainFields: ['module', 'main'], external: ['cloudflare:*', 'node:*'],
  // The build's name: the router package's version and the commit it was built from, so a node's claim tells builds apart.
  define: { __REGION_RELEASES__: JSON.stringify(modules), __REGION_VERSION__: JSON.stringify(`${JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version}+${(process.env.GITHUB_SHA ?? 'local').slice(0, 12)}`) },
});
const source = result.outputFiles[0].text;
const objects = config.durable_objects.bindings;
// Match deploy.rs and protocol::deployment_version. Metadata keys in each
// object are sorted, as in celld's serde_json serialization.
const raw_metadata = {
  bindings: [
    ...objects.map(({ name, class_name }) => ({ class_name, name, type: 'durable_object_namespace' })),
    ...config.kv_namespaces.map(({ binding, id }) => ({ id, name: binding, type: 'kv' })),
    ...config.worker_loaders.map(({ binding }) => ({ name: binding, type: 'worker_loader' })),
    ...Object.entries({ ...config.vars, REGION_ID: regionId }).map(([name, text]) => ({ name, text, type: 'plain_text' })),
  ],
  compatibility_date: config.compatibility_date,
  main_module: 'index.js',
  migrations: { new_sqlite_classes: ['__KvNamespace'] },
};
const version = createHash('sha256').update('index.js\0').update(source).update(JSON.stringify(raw_metadata)).digest('hex').slice(0, 16);
const manifest = {
  schema_version: 1, version, script_name: config.name, main_module: 'index.js',
  do_classes: [...objects.map(o => o.class_name), '__KvNamespace'], sqlite_classes: ['__KvNamespace'],
  modules: [{ name: 'index.js', bytes: Buffer.byteLength(source), sha256: createHash('sha256').update(source).digest('hex') }],
  required_features: ['kv-v1'], raw_metadata,
};
const proof = await new CompactSign(Buffer.from(JSON.stringify({ regionId, previous, manifest })))
  .setProtectedHeader({ alg: 'EdDSA', typ: 'substrat-region-v1' })
  .sign(createPrivateKey(readFileSync(keyFile)));
const artifact = JSON.stringify({ proof, source });
if (Buffer.byteLength(artifact) > 20 * 1024 * 1024) throw new Error('Complete fleet build exceeds 20 MiB');
writeFileSync(output, artifact);
console.log(config.name, regionId, version);
