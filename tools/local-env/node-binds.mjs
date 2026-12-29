/**
 * What a workerd node listens on, and the one place that says so. A node opens exactly two ports of its own — the service
 * port (the router's requests, and the health route and the supervisor, which are routes and objects behind it) and the
 * cluster port — and nothing else: no inspector, and no ssh (the OS's, closed by default). `nodeServeArgs` builds the
 * command line from two addresses and refuses anything that would widen that:
 *   - the cluster port and the address advertised to the peers are one specific private address, never a wildcard, never a
 *     public address (workerd also refuses a public cluster address without `unsafePublicAddress`, which is never passed);
 *   - the service port is a specific address, or all addresses only when the caller says it is the public service port.
 * `capnp.mjs` writes both sockets as `127.0.0.1:0` and these flags override them, so the config never carries a wildcard.
 * Only the local proof starts a node through it today: no deploy path does, so it protects nothing deployed yet.
 */
import { isIP } from 'node:net';

const WILDCARD = new Set(['0.0.0.0', '::', '[::]', '*', '']);

/**
 * The one test of "a private address of this node". Provisioning's own check of the region's private range should be this function (or this
 * one's range), not a second copy: two lists of the range are two places to get it wrong.
 * `a.b.c.d` in 10/8, 172.16/12, 192.168/16, or loopback (the local environment); an IPv6 address is not accepted here. */
export function privateIPv4(address) {
  if (isIP(address) !== 4) return false;
  const [a, b] = address.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a === 127;
}

/**
 * @param {{ dataDir: string, config: string, entry: string, envFile?: string, service: { address: string, port: number, allAddresses?: boolean }, cluster?: { address: string, port: number } }} o
 * @returns {string[]} the arguments after `workerd`
 */
export function nodeServeArgs(o) {
  const { service, cluster } = o;
  if (WILDCARD.has(service.address) && !service.allAddresses) throw new Error('the service port binds all addresses only when it is declared the public service port');
  if (!WILDCARD.has(service.address) && isIP(service.address.replace(/^\[|\]$/g, '')) === 0) throw new Error(`the service address is not an IP address: ${service.address}`);
  const args = ['serve', '--experimental', '-d', `do-storage=${o.dataDir}`, '-s', `http=${service.address}:${service.port}`];
  if (cluster) {
    if (WILDCARD.has(cluster.address)) throw new Error('the cluster port never binds all addresses');
    if (!privateIPv4(cluster.address)) throw new Error(`the cluster address must be a private address of this node, not ${cluster.address}`);
    args.push('--cluster-addr', `${cluster.address}:${cluster.port}`, '--cluster-advertise', `${cluster.address}:${cluster.port}`);
  }
  if (o.envFile) args.push('--env-file', o.envFile);
  args.push(o.config, o.entry);
  listenersOf(args);
  return args;
}

/** Every address a generated `config.capnp` binds: the `sockets` entries and the `cluster` block. */
export function configBinds(text) {
  return [...text.matchAll(/\baddress\s*=\s*"([^"]*)"/g)].map((m) => m[1]);
}

/**
 * The command line, judged against an allowlist: exactly the flags `nodeServeArgs` writes, each in its separate form and with a
 * value that holds the rule, and no other. A flag this does not name (`-i`, `-S`, `--inspector-addr`, `--socket-fd`, the joined
 * `--flag=value` forms of any of them) throws, so a new way to listen has to be added here on purpose. Answers the addresses the
 * node will listen on.
 */
export function listenersOf(args) {
  const listens = [];
  const positional = [];
  const takes = new Set(['-d', '-s', '--cluster-addr', '--cluster-advertise', '--env-file']);
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === 'serve' && i === 0) continue;
    if (a === '--experimental') continue;
    if (takes.has(a)) {
      const value = args[i + 1];
      if (value === undefined || value.startsWith('-')) throw new Error(`${a} has no value`);
      i += 1;
      if (a === '-s') {
        if (!/^http=[^=]+:\d+$/.test(value)) throw new Error(`-s ${value}: only the http service socket is allowed`);
        listens.push(value.slice('http='.length));
      }
      if (a === '--cluster-addr') listens.push(value);
      continue;
    }
    if (a.startsWith('-')) throw new Error(`${a} is not a flag a node is started with`);
    positional.push(a);
  }
  if (positional.length !== 2) throw new Error('a node is started with its config file and its entry name, and nothing else');
  return listens;
}
