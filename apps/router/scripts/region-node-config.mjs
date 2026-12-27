// The workerd config of a region node: `config.capnp` beside the worker bundle it embeds, written by the one generator
// the region's proofs run (`tools/local-env/capnp.mjs`).
//
//   node scripts/region-node-config.mjs <worker.js> <out-dir>          the config: the same bytes for every region
//   node scripts/region-node-config.mjs --addresses <out-dir> <count> <comma list>   the node's own file
//
// The config holds nothing about one region or one node: no region id, no address, no port, no secret. The sockets and
// the cluster address are `workerd serve`'s flags; the region's id, the node's id, the platform secret and the node
// addresses and count are read from the node's environment (`fromEnvironment`: a name the node does not set reads as
// null, and the worker refuses or closes on it); the version is in the signed bundle that carries this file. The app
// gets no internet service of its own (the generator's is loopback only): what it may reach is one network of public
// addresses minus a list it IMPORTS from `node-deny.capnp`, beside the config. That file is the one per-region thing:
// the fixed ranges, every private and reserved range, and the region's nodes' own addresses (a node's public address is
// public to workerd, so the network must deny it, and the egress probe asks it about each). Without the file, or with
// one that does not parse, workerd does not start. The control plane makes it with contracts' `nodeDenyFile`, which
// returns it with the two environment values from the one list (the deny and the probe cannot differ), and delivers
// the bytes; the node checks their digest and writes them as they are. `writeNodeAddresses` is the harness's own writer.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NODE_DENY_FILE as CAPNP_DENY_FILE, writeCapnp } from '../../../tools/local-env/capnp.mjs';
import { NODE_DENY_FILE, PRIVATE_RANGES, nodeDenyFile } from '@substrat-run/contracts';

if (CAPNP_DENY_FILE !== NODE_DENY_FILE) throw new Error('The generator and contracts name the node deny file differently');
export { PRIVATE_RANGES };

/**
 * What the node reads from its own environment at start. An unset name is null to the worker, not a refusal to start:
 * without the region's id or the secret it refuses (`region.ts`), without the addresses the egress stays closed
 * (`clusterAddressesOf`), without its id the node registers no build and is credited with nothing.
 */
export const FROM_ENVIRONMENT = ['REGION_ID', 'REGION_PLATFORM_SECRET', 'REGION_NODE_ID', 'REGION_CLUSTER_ADDRESSES', 'REGION_NODE_COUNT'];

export const EGRESS_NETWORKS = [{ name: 'EGRESS_NET', allow: ['public'], denyFile: true, trustBrowserCas: true }];

/**
 * The harness's way to put the node's file on disk: contracts' `nodeDenyFile` (the control plane makes the same text and
 * delivers the bytes; a node only checks them and writes them as they are). Throws, writing nothing, for a list the
 * worker would refuse. Returns the two environment values beside the file.
 */
export function writeNodeAddresses(dir, nodeCount, list) {
  const made = nodeDenyFile(nodeCount, String(list));
  if (!made) throw new Error('The node addresses must be IP addresses, at least as many distinct public ones as the nodes (a positive integer).');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, NODE_DENY_FILE), made.file);
  return made.env;
}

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

if (import.meta.url === `file://${process.argv[1]}` && process.argv[2] === '--addresses') {
  const [, , , outDir, count, list] = process.argv;
  if (!outDir || !count || !list) throw new Error('Expected --addresses <out-dir> <node count> <comma list>');
  for (const [k, v] of Object.entries(writeNodeAddresses(outDir, count, list))) console.log(`${k}=${v}`);
} else if (import.meta.url === `file://${process.argv[1]}`) {
  const [, , workerPath, outDir] = process.argv;
  if (!workerPath || !outDir) throw new Error('Expected worker.js and an output directory');
  console.log(await writeRegionNodeConfig(readFileSync(workerPath), outDir));
}
