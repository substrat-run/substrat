// The workerd config of a region node: `config.capnp` beside the worker bundle it embeds, written by the one generator
// the region's proofs run (`tools/local-env/capnp.mjs`).
//
//   node scripts/region-node-config.mjs <worker.js> <out-dir>
//
// The file is the same for every region and every node: it holds nothing about one. No region id, no address, no port,
// no secret. The sockets and the cluster address are `workerd serve`'s flags; the region's id, the node's id, the
// platform secret and the region's node addresses and count are read from the node's environment (`fromEnvironment`: a
// name the node does not set reads as null, and the worker refuses or closes on it, never defaults); the version is in
// the signed bundle that carries this file. The app gets no internet service of its own (the generator's is loopback
// only): what it may reach is one network of public addresses, minus a fixed set of every private and reserved range.
// The region's own private range is inside that set, and `public` already excludes all of it; the set is the second guard.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { writeCapnp } from '../../../tools/local-env/capnp.mjs';

/**
 * What the node reads from its own environment at start. An unset name is null to the worker, not a refusal to start:
 * without the region's id or the secret it refuses (`region.ts`), without the addresses the egress stays closed
 * (`clusterAddressesOf`), without its id the node registers no build and is credited with nothing.
 */
export const FROM_ENVIRONMENT = ['REGION_ID', 'REGION_PLATFORM_SECRET', 'REGION_NODE_ID', 'REGION_CLUSTER_ADDRESSES', 'REGION_NODE_COUNT'];

/**
 * Every private, shared, loopback, link-local, multicast and reserved range, on top of the generator's fixed deny (translated-IPv4 forms and
 * the benchmark range). The same for every region, so the bundle is: a node's first boot reads its private range as
 * inside this set.
 */
export const PRIVATE_RANGES = [
  '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '169.254.0.0/16', '127.0.0.0/8', '0.0.0.0/8', '224.0.0.0/4', '240.0.0.0/4',
  'fc00::/7', 'fe80::/10', '::1/128', 'ff00::/8',
];
export const EGRESS_NETWORKS = [{ name: 'EGRESS_NET', allow: ['public'], deny: PRIVATE_RANGES, trustBrowserCas: true }];

/** Writes `config.capnp`, `worker.js` and the variable files into `dir`; returns the config's path. */
export async function writeRegionNodeConfig(workerJs, dir, wranglerPath = resolve(import.meta.dirname, '..', 'wrangler.celld.jsonc')) {
  const wrangler = JSON.parse(readFileSync(wranglerPath, 'utf8'));
  const cfg = {
    compatibility_date: wrangler.compatibility_date,
    vars: { ...wrangler.vars },
    durable_objects: wrangler.durable_objects,
    worker_loaders: wrangler.worker_loaders,
    migrations: [{ new_sqlite_classes: wrangler.durable_objects.bindings.map((b) => b.class_name) }],
  };
  return writeCapnp(cfg, dir, { workerJs, secrets: FROM_ENVIRONMENT, cluster: true, networks: EGRESS_NETWORKS });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [, , workerPath, outDir] = process.argv;
  if (!workerPath || !outDir) throw new Error('Expected worker.js and an output directory');
  console.log(await writeRegionNodeConfig(readFileSync(workerPath), outDir));
}
