/**
 * The deploy config `substrat serve` derives (`localConfigFor`), written as the Cap'n Proto config
 * `workerd serve` reads. workerd's own wrangler front end has no Worker Loader binding, and a
 * supervised scope is loaded through one, so this is the one translation the environment adds:
 * one worker, its Durable Object classes on the `do-storage` disk service, its vars as text, and
 * the entry bundled as `tools/bundled-entry.mjs` bundles it for the workerd suites.
 *
 * Nothing node-specific is written into it (the data folder, the socket and the cluster address
 * come from `workerd serve`'s flags), so every instance of a cluster reads the same file.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bundledEntry } from '../bundled-entry.mjs';

const q = (s) => JSON.stringify(String(s));

/**
 * What a region's app-egress network always denies, beside `public`: workerd's `public` admits IPv6 forms that carry
 * an IPv4 address (NAT64, 6to4, IPv4-compatible, Teredo) and the benchmark range, and a connect to one of them can
 * reach a private address through a translator. `network()` appends these to every named network.
 */
export const EGRESS_DENY = ['64:ff9b::/96', '64:ff9b:1::/48', '2002::/16', '::/96', '2001::/32', '198.18.0.0/15', '::ffff:0:0:0/96'];

/** The file a network's `denyFile` imports: workerd refuses to start when it is missing or malformed. */
export const NODE_DENY_FILE = 'node-deny.capnp';

/** An address as a deny entry: its own /32 or /128 (a range stays as it is). */
const denyEntry = (a) => (a.includes('/') ? a : a.includes(':') ? `${a.replace(/^\[|\]$/g, '')}/128` : `${a}/32`);

/** `deny` as the network service reads it: the fixed ranges, then the region's other nodes (an address becomes its own /32 or /128). */
function networkService(n) {
  if (n.allow.length !== 1 || n.allow[0] !== 'public') throw new Error(`network ${n.name}: the only allow is "public" (got ${JSON.stringify(n.allow)})`);
  const nodes = (n.deny ?? []).map(denyEntry);
  const deny = n.denyFile ? 'NodeDeny.egressDeny' : `[${[...EGRESS_DENY, ...nodes].map(q).join(', ')}]`;
  return `    ( name = ${q(`net-${n.name}`)}, network = (allow = ["public"], deny = ${deny}${n.trustBrowserCas ? ', tlsOptions = (trustBrowserCas = true)' : ''}) ),\n`;
}

/**
 * @param {Record<string, any>} cfg  `localConfigFor`'s answer
 * @param {string} dir  where `config.capnp` and the files it embeds are written
 * @param {{ cluster?: boolean, workerJs?: Uint8Array, internet?: string[], secrets?: string[], networks?: { name: string, allow: string[], deny?: string[], trustBrowserCas?: boolean, denyFile?: boolean }[], externals?: { name: string, address: string }[], sockets?: string[] }} [opts]  with `cluster`: a `cluster` block whose bucket and key
 *   come from the environment; with `workerJs`: a bundle the caller made (a suite whose entry needs its own bundling rules) written
 *   in place of the one `cfg.main` would give; `internet`: what the worker's own network reaches, `local` alone by default;
 *   `secrets`: names read from the instance's environment at start (`fromEnvironment`), never written to this file;
 *   `networks`: named network services bound to the worker under their name (`allow` must be ["public"], `deny` the region's private range and, in a proof, its other nodes' addresses, on top of EGRESS_DENY; with `denyFile` the deny list is the constant of `node-deny.capnp`, made by contracts' `nodeDenyFile` and delivered to the node, and the config does not carry it)
 *   `externals`: another local listener the worker calls as a service binding `APP_<name>`, the request's own Host kept;
 *   `sockets`: the addresses the worker listens on, `127.0.0.1:0` alone by default (a port the `-s http=` flag then sets)
 * @returns {Promise<string>} the path of `config.capnp`
 */
export async function writeCapnp(cfg, dir, opts = {}) {
  mkdirSync(dir, { recursive: true });
  const flags = cfg.compatibility_flags ?? [];
  writeFileSync(join(dir, 'worker.js'), opts.workerJs ?? (await bundledEntry(String(cfg.main), { nodeCompat: flags.includes('nodejs_compat') })));
  const bindings = [];
  for (const [name, value] of Object.entries(cfg.vars ?? {})) {
    const file = `var-${name}.txt`;
    writeFileSync(join(dir, file), String(value));
    bindings.push(`(name = ${q(name)}, text = embed ${q(file)})`);
  }
  for (const b of cfg.durable_objects?.bindings ?? []) {
    bindings.push(`(name = ${q(b.name)}, durableObjectNamespace = (className = ${q(b.class_name)}))`);
  }
  for (const name of opts.secrets ?? []) bindings.push(`(name = ${q(name)}, fromEnvironment = ${q(name)})`);
  for (const n of opts.networks ?? []) bindings.push(`(name = ${q(n.name)}, service = ${q(`net-${n.name}`)})`);
  for (const x of opts.externals ?? []) bindings.push(`(name = ${q(`APP_${x.name}`)}, service = ${q(`ext-${x.name}`)})`);
  for (const l of cfg.worker_loaders ?? []) bindings.push(`(name = ${q(l.binding)}, workerLoader = ())`);
  const classes = new Map();
  for (const m of cfg.migrations ?? []) {
    for (const c of m.new_sqlite_classes ?? []) classes.set(c, true);
    for (const c of m.new_classes ?? []) classes.set(c, false);
  }
  const imports = (opts.networks ?? []).some((n) => n.denyFile) ? `using NodeDeny = import ${q(NODE_DENY_FILE)};\n` : '';
  const text = `using Workerd = import "/workerd/workerd.capnp";
${imports}
const config :Workerd.Config = (
  services = [
    ( name = "main",
      worker = (
        modules = [(name = "worker.js", esModule = embed "worker.js")],
        compatibilityDate = ${q(cfg.compatibility_date)},
        compatibilityFlags = [${flags.map(q).join(', ')}],
        bindings = [
          ${bindings.join(',\n          ')}
        ],
        durableObjectNamespaces = [
          ${[...classes].map(([c, sql]) => `(className = ${q(c)}, uniqueKey = ${q(`substrat-local-${c}`)}, enableSql = ${sql})`).join(',\n          ')}
        ],
        durableObjectStorage = (localDisk = "do-storage"),
      ) ),
    ( name = "do-storage", disk = (writable = true) ),
    # Loopback only: the worker reaches the local issuer and nothing else, never the internet.
${(opts.externals ?? []).map((x) => `    ( name = ${q(`ext-${x.name}`)}, external = (address = ${q(x.address)}, http = ()) ),\n`).join('')}${(opts.networks ?? []).map(networkService).join('')}    ( name = "internet", network = (allow = [${(opts.internet ?? ['local']).map(q).join(', ')}]) )
  ],
  sockets = [ ${(opts.sockets ?? ['127.0.0.1:0']).map((a, i) => `( name = ${q(i === 0 ? 'http' : `http${i}`)}, address = ${q(a)}, http = (), service = "main" )`).join(',\n    ')} ]${
    opts.cluster ? `,\n  cluster = ( address = "127.0.0.1:0" )` : ''
  }
);
`;
  const file = join(dir, 'config.capnp');
  writeFileSync(file, text);
  return file;
}
