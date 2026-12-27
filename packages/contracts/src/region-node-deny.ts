// What a region node's app-egress network denies, and the one function that writes it. Pure: no node:fs, no clock, so the
// control plane makes the text and delivers the bytes, and the node only checks them and writes them as they are.
//
// The node's workerd config is the same bytes for every region and IMPORTS `node-deny.capnp` for the deny list of its egress
// network: workerd does not start without the file or on one that does not parse. The worker reads the same list of
// addresses (`REGION_CLUSTER_ADDRESSES`, `REGION_NODE_COUNT`) to probe that the network refuses each one, so the file and
// the two values come from one list, here, and cannot differ.

/** The file the config imports, beside it. */
export const NODE_DENY_FILE = 'node-deny.capnp';

/**
 * The forms of `public` that carry an IPv4 address or are not a host (NAT64, 6to4, IPv4-compatible, Teredo, SIIT) and the
 * benchmark range. `tools/local-env/capnp.mjs` writes the same set into a proof's network; a test holds the two equal.
 */
export const EGRESS_FORM_DENY: readonly string[] = ['64:ff9b::/96', '64:ff9b:1::/48', '2002::/16', '::/96', '2001::/32', '198.18.0.0/15', '::ffff:0:0:0/96'];

/** Every private, shared, loopback, link-local, multicast and reserved range. The same for every region. */
export const PRIVATE_RANGES: readonly string[] = [
  '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '169.254.0.0/16', '127.0.0.0/8', '0.0.0.0/8', '224.0.0.0/4', '240.0.0.0/4',
  'fc00::/7', 'fe80::/10', '::1/128', 'ff00::/8',
];

/**
 * Whether an address is one a machine on the internet can have: not private, loopback, link-local, shared (CGNAT),
 * benchmark, multicast, reserved or unspecified. An IPv6 address is public only inside 2000::/3, and not in 2001::/23
 * (Teredo and the other protocol assignments), 2002::/16 (6to4), 2001:db8::/32 or 3fff::/20 (documentation).
 */
export function isPublicAddress(address: string): boolean {
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)));
  }
  const groups = address.split(':');
  const hex = (g: string | undefined) => (/^[0-9a-f]{1,4}$/.test(g ?? '') ? Number.parseInt(g as string, 16) : -1);
  const top = hex(groups[0]);
  if (top < 0x2000 || top > 0x3fff) return false;
  const second = groups[1] === '' || groups[1] === undefined ? 0 : hex(groups[1]);
  if (top === 0x2001 && (second < 0x200 || second === 0xdb8)) return false;
  if (top === 0x2002) return false;
  if (top === 0x3fff && second >= 0 && second < 0x1000) return false;
  return true;
}

/**
 * The region's own addresses that the egress network must also refuse (`REGION_CLUSTER_ADDRESSES`): every node's private
 * and public address, this node's own included (a node's public address is public to workerd, which is why it is
 * listed; its private one is already denied). A comma list of IP addresses with at least as many distinct PUBLIC entries
 * as the region has nodes (`REGION_NODE_COUNT`, a positive integer): private entries may be there and do not count, so a
 * list with half the public addresses missing is refused. Empty, cut short, written for fewer nodes or malformed it is
 * null and the egress stays closed, never read as "none". `loopbackNodes` is a local proof's way in: it counts loopback
 * entries as public ones, because a proof's nodes share one machine.
 */
export function clusterAddressesOf(value: string | null | undefined, nodes: string | null | undefined, loopbackNodes = false): string[] | null {
  const text = (value ?? '').trim().toLowerCase();
  const count = Number(nodes);
  if (!text || !/^[1-9]\d{0,3}$/.test((nodes ?? '').trim()) || !Number.isSafeInteger(count)) return null;
  const list = text.split(',').map((a) => a.trim());
  const v4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
  const v6 = /^[0-9a-f:.]+$/;
  if (!list.every((a) => v4.test(a) || (a.includes(':') && v6.test(a)))) return null;
  const counted = new Set(list.filter((a) => isPublicAddress(a) || (loopbackNodes && (a === '::1' || a.startsWith('127.')))));
  if (counted.size < count) return null;
  return list.map((a) => (a.includes(':') ? `[${a}]` : a));
}

/**
 * The node's deny file and its two environment values, from the one list. `null` for a list the worker would refuse
 * (not addresses, fewer distinct public ones than `nodeCount`, a count that is not a positive integer): nothing is made
 * from it. The file is one constant, the fixed forms, every private and reserved range, then each address as its own /32
 * or /128; the environment values are what `clusterAddressesOf` reads back to the same addresses.
 */
export function nodeDenyFile(nodeCount: number | string, list: string): { file: string; env: { REGION_CLUSTER_ADDRESSES: string; REGION_NODE_COUNT: string } } | null {
  const addresses = clusterAddressesOf(list, String(nodeCount));
  if (!addresses) return null;
  const plain = addresses.map((a) => a.replace(/^\[|\]$/g, ''));
  const deny = [...new Set([...EGRESS_FORM_DENY, ...PRIVATE_RANGES, ...plain.map((a) => (a.includes(':') ? `${a}/128` : `${a}/32`))])];
  return {
    file: `@0xb3a1c2d4e5f60718;\nconst egressDeny :List(Text) = [${deny.map((d) => JSON.stringify(d)).join(', ')}];\n`,
    env: { REGION_CLUSTER_ADDRESSES: plain.join(','), REGION_NODE_COUNT: String(Number(nodeCount)) },
  };
}
