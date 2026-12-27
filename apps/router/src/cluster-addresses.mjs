// The region's own node addresses, judged one way for the worker (the egress and the health answer) and for the
// script that writes the node's deny file (`scripts/region-node-config.mjs`): one source, so what the network denies and
// what the probe asks about cannot differ. Plain JavaScript with a declaration beside it, because a Node script and
// the worker bundle both import it.

/**
 * Whether an address is one a machine on the internet can have: not private, loopback, link-local, shared (CGNAT),
 * benchmark, multicast, reserved or unspecified. An IPv6 address is public only inside 2000::/3, and not in 2001::/23
 * (Teredo and the other protocol assignments), 2002::/16 (6to4), 2001:db8::/32 or 3fff::/20 (documentation).
 */
export function isPublicAddress(address) {
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)));
  }
  const groups = address.split(':');
  const hex = (g) => (/^[0-9a-f]{1,4}$/.test(g ?? '') ? Number.parseInt(g, 16) : -1);
  const top = hex(groups[0]);
  if (top < 0x2000 || top > 0x3fff) return false;
  const second = groups[1] === '' || groups[1] === undefined ? 0 : hex(groups[1]);
  if (top === 0x2001 && (second < 0x200 || second === 0xdb8)) return false;
  if (top === 0x2002) return false;
  if (top === 0x3fff && second >= 0 && second < 0x1000) return false;
  return true;
}

/**
 * The region's own addresses that the egress network must also refuse (`REGION_CLUSTER_ADDRESSES`): every node's
 * private and public address, this node's own included (a node's public address is public to workerd, which is why
 * it is listed; its private one is already denied). A comma list of IP addresses with at least as many distinct PUBLIC
 * entries as the region has nodes (`REGION_NODE_COUNT`, a positive integer): private entries may be there and do not
 * count, so a list with half the public addresses missing is refused. Empty, cut short, written for fewer nodes or
 * malformed it is null and the egress stays closed, never read as "none". `loopbackNodes` is a local proof's way in:
 * it counts loopback entries as public ones, because a proof's nodes share one machine.
 */
export function clusterAddressesOf(value, nodes, loopbackNodes = false) {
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
