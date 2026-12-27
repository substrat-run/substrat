// The workerd config of a region node: `config.capnp` beside the worker bundle it embeds, written from what the trusted
// build says of the region, by the one generator the region's proofs run (`tools/local-env/capnp.mjs`).
//
//   node scripts/region-node-config.mjs <input.json> <worker.js> <out-dir>
//
// input.json: { "regionId": "...", "networks": [{ "name": "EGRESS_NET", "allow": ["public"], "deny": ["<private range>"], "trustBrowserCas": true }] }
//
// What the file holds is the same for every node of a region: no address, no port, no secret. The sockets and the
// cluster address come from `workerd serve`'s flags, the cluster settings and the platform secret from the node's
// environment (`fromEnvironment`: a name the node does not set reads as null, and the worker refuses or closes on it,
// never defaults), and the version from the signed bundle that carries this file, so the input names none of them and
// a key it does not know is refused. The app gets no internet service of its own (the generator's is
// loopback only); what it may reach is the networks, public addresses only, minus the region's private range.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { writeCapnp } from '../../../tools/local-env/capnp.mjs';

/**
 * What the node reads from its own environment at start: the platform secret, its own id and the region's nodes' addresses
 * and how many nodes there are. An unset name is null to the worker, not a refusal to start: without the secret it refuses
 * (`region.ts`), without the addresses the egress stays closed (`clusterAddressesOf`), without its id the node
 * registers no build and is credited with nothing.
 */
export const FROM_ENVIRONMENT = ['REGION_PLATFORM_SECRET', 'REGION_NODE_ID', 'REGION_CLUSTER_ADDRESSES', 'REGION_NODE_COUNT'];

const REGION_ID = /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const PRIVATE_RANGES = [[0x0a000000, 8], [0xac100000, 12], [0xc0a80000, 16]];

/** `a.b.c.d/n` as [address, bits], or undefined. */
function cidrOf(text) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(String(text));
  if (!m) return undefined;
  const octets = m.slice(1, 5).map(Number);
  const bits = Number(m[5]);
  if (octets.some((o) => o > 255) || bits > 32) return undefined;
  return [octets.reduce((a, o) => a * 256 + o, 0), bits];
}

/** Whether a range lies wholly inside one of the private ranges (10/8, 172.16/12, 192.168/16). */
export function isPrivateRange(text) {
  const c = cidrOf(text);
  if (!c) return false;
  const [address, bits] = c;
  return PRIVATE_RANGES.some(([base, size]) => bits >= size && Math.floor(address / 2 ** (32 - size)) === Math.floor(base / 2 ** (32 - size)));
}

/** The input, judged: the region's id and its networks, each denying the private range, or the reason it is refused. */
export function regionNodeInputOf(input) {
  const refuse = (why) => { throw new Error(`region node config: ${why}`); };
  if (!input || typeof input !== 'object' || Array.isArray(input)) refuse('the input is not an object');
  for (const key of Object.keys(input)) {
    if (key !== 'regionId' && key !== 'networks') {
      refuse(`"${key}" is not an input: ports and the cluster address are the node's flags, its version is in the signed bundle, the rest is read from its environment`);
    }
  }
  if (typeof input.regionId !== 'string' || !REGION_ID.test(input.regionId)) refuse('regionId is missing or not a region id');
  if (!Array.isArray(input.networks) || input.networks.length === 0) refuse('networks is missing: the app would have no network at all');
  const names = new Set();
  const networks = input.networks.map((n) => {
    if (!n || typeof n.name !== 'string' || !/^[A-Z][A-Z0-9_]*$/.test(n.name) || names.has(n.name)) refuse('a network has no name, a name that is not an upper-case binding name, or a name used twice');
    names.add(n.name);
    if (!Array.isArray(n.allow) || n.allow.length !== 1 || n.allow[0] !== 'public') refuse(`network ${n.name}: the only allow is "public"`);
    const deny = Array.isArray(n.deny) ? n.deny : [];
    if (!deny.some((d) => isPrivateRange(d))) refuse(`network ${n.name}: deny names no private range (10/8, 172.16/12 or 192.168/16, written as a CIDR): there is no default`);
    if (deny.some((d) => typeof d !== 'string' || (cidrOf(d) === undefined && !/^[0-9a-f:.]+(\/\d{1,3})?$/i.test(d)))) refuse(`network ${n.name}: deny holds something that is not an address or a range`);
    return { name: n.name, allow: ['public'], deny, trustBrowserCas: n.trustBrowserCas !== false };
  });
  return { regionId: input.regionId, networks };
}

/** Writes `config.capnp`, `worker.js` and the variable files into `dir`; returns the config's path. */
export async function writeRegionNodeConfig(input, workerJs, dir, wranglerPath = resolve(import.meta.dirname, '..', 'wrangler.celld.jsonc')) {
  const { regionId, networks } = regionNodeInputOf(input);
  const wrangler = JSON.parse(readFileSync(wranglerPath, 'utf8'));
  const cfg = {
    compatibility_date: wrangler.compatibility_date,
    vars: { ...wrangler.vars, REGION_ID: regionId },
    durable_objects: wrangler.durable_objects,
    worker_loaders: wrangler.worker_loaders,
    migrations: [{ new_sqlite_classes: wrangler.durable_objects.bindings.map((b) => b.class_name) }],
  };
  return writeCapnp(cfg, dir, { workerJs, secrets: FROM_ENVIRONMENT, cluster: true, networks });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [, , inputPath, workerPath, outDir] = process.argv;
  if (!inputPath || !workerPath || !outDir) throw new Error('Expected input.json, worker.js and an output directory');
  console.log(await writeRegionNodeConfig(JSON.parse(readFileSync(inputPath, 'utf8')), readFileSync(workerPath), outDir));
}
