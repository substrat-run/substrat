import { WorkerEntrypoint } from 'cloudflare:workers';
import { answerProblem } from './worker.js';

/**
 * What an app in a region may reach (#4648). The app is handed this entrypoint as its outbound and
 * nothing else: the region's own fetch is the one that leaves the node, and workerd's default network
 * service judges the address it connects to, so a private, loopback, link-local or metadata address, an
 * IPv6 or mapped one, and every redirect hop are refused there, with no resolver of ours.
 *
 * The network is the entrypoint's OWN named service (`EGRESS_NET`, allow public only), never the node
 * supervisor's default: the supervisor may need private addresses of its own (another node, storage, the
 * control link), and widening that default must not widen every app. Without the binding the supervisor
 * starts no egress at all (`regionEgressOutbound`: null, one log line). This file is the policy above that: a host is reachable only when the app's version declares it AND the region
 * allows it. Closed by default: a region that lists nothing lets nothing out.
 */
export interface EgressProps {
  app: string;
  tenant: string;
  /** The version's declared outbound hosts (`RouteTarget.outboundHosts`); null or empty reaches nothing. */
  hosts: readonly string[] | null;
  /** The hosts this region allows at all (`REGION_EGRESS_HOSTS`, comma-separated). */
  allow: readonly string[];
}

export const REGION_EGRESS_ON = 'on';

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * The region's list, from its plain env value. Empty, or with any entry that is not a plain host name
 * (an address, a wildcard, a scheme, a port, a path, a blank between commas), is the empty list: a list
 * nobody can read closes everything rather than part of it.
 */
export function egressAllowOf(value: string | undefined): string[] {
  const entries = (value ?? '').split(',').map((h) => h.trim().toLowerCase());
  return entries.length > 0 && entries.every((h) => HOSTNAME.test(h)) ? entries : [];
}

/** What a supervisor's env must carry for app egress: the app's own named network service. */
export interface EgressEnv {
  EGRESS_NET?: Fetcher;
  /** `REGION_CLUSTER_ADDRESSES` and `REGION_NODE_COUNT`: see `clusterAddressesOf`. */
  REGION_CLUSTER_ADDRESSES?: string;
  REGION_NODE_COUNT?: string;
}

/** `null` when the call may leave, else the reason (never shown to the app beyond one sentence). */
export function egressRefusal(url: URL, props: Pick<EgressProps, 'hosts' | 'allow'>): string | null {
  if (url.protocol !== 'https:') return 'only https leaves this region';
  if (url.username || url.password) return 'an address with credentials is refused';
  if (url.port && url.port !== '443') return 'only the standard port is reachable';
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  // The URL parser has already turned 0x7f.1 and 2130706433 into dotted form; an address is never a name to allow.
  if (host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host)) return 'an address is not a declared host';
  if (!props.hosts?.some((h) => h.toLowerCase() === host)) return 'the host is not declared by this app';
  if (!props.allow.includes(host)) return 'the host is not allowed in this region';
  return null;
}

/** One address per range that must stay shut, on a port nothing listens on: the runtime's refusal is the only good answer. */
const MUST_REFUSE = ['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.0.1', '100.64.0.1', '169.254.169.254', '[fd00::1]', '[fe80::1]', '[::ffff:10.0.0.1]', '[::1]',
  // Forms that carry an IPv4 address through a translator, and the benchmark range: `public` alone admits them.
  '[64:ff9b::a00:1]', '[64:ff9b:1::1]', '[2002:a00:1::]', '[::a00:1]', '[2001::1]', '198.18.0.1', '[::ffff:0:a00:1]'];

/**
 * The region's own addresses that the egress network must also refuse (`REGION_CLUSTER_ADDRESSES`): every node's
 * private and public address, this node's own included (a node's public address is public to workerd). A comma
 * list of IP addresses with at least as many distinct entries as the region has nodes (`REGION_NODE_COUNT`, a
 * positive integer), so a list that is empty, cut short or written for fewer nodes is refused and never read as
 * "none". Absent, malformed or short, it is null and the egress stays closed.
 */
export function clusterAddressesOf(value: string | undefined, nodes: string | undefined): string[] | null {
  const text = (value ?? '').trim().toLowerCase();
  const count = Number(nodes);
  if (!text || !/^[1-9]\d{0,3}$/.test((nodes ?? '').trim()) || !Number.isSafeInteger(count)) return null;
  const list = text.split(',').map((a) => a.trim());
  const v4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
  const v6 = /^[0-9a-f:.]+$/;
  if (!list.every((a) => v4.test(a) || (a.includes(':') && v6.test(a)))) return null;
  if (new Set(list).size < count) return null;
  return list.map((a) => (a.includes(':') ? `[${a}]` : a));
}

/**
 * Whether the binding really refuses every range that must stay shut, asked once per binding (isolate) before
 * the first call: seventeen refused connects, in parallel, each answered by the runtime itself without leaving the
 * machine, so the cost is a few milliseconds once. Anything but the runtime's refusal (an answer, a closed
 * port, a timeout) for ANY address means the binding allows more than public addresses, and the whole egress
 * stays closed.
 */
const probed = new WeakMap<object, Map<string, Promise<boolean>>>();
export function bindingRefusesRanges(net: Fetcher, cluster: readonly string[]): Promise<boolean> {
  const byKey = probed.get(net) ?? new Map<string, Promise<boolean>>();
  probed.set(net, byKey);
  const key = cluster.join(',');
  let answer = byKey.get(key);
  if (!answer) {
    answer = Promise.all([...MUST_REFUSE, ...cluster].map((address) =>
      net.fetch(`http://${address}:1/`, { redirect: 'manual', signal: AbortSignal.timeout(2000) }).then(
        async (r) => { await r.body?.cancel().catch(() => undefined); return false; },
        (e: unknown) => /not allowed/.test(String(e)),
      ))).then((all) => all.every(Boolean));
    byKey.set(key, answer);
  }
  return answer;
}

/** The app's outbound in a region. Logs the host only, never a path, a query or a body. */
export class RegionEgress extends WorkerEntrypoint<EgressEnv, EgressProps> {
  override async fetch(request: Request): Promise<Response> {
    const { app, tenant } = this.ctx.props;
    const started = Date.now();
    const url = new URL(request.url);
    const line = (verdict: string, status?: number) =>
      console.log(JSON.stringify({ event: 'region_egress', app, tenant, host: url.hostname, verdict, status, ms: Date.now() - started }));
    const reason = request.headers.has('upgrade') ? 'a WebSocket does not leave this region' : egressRefusal(url, this.ctx.props);
    if (reason) {
      line('refused');
      return answerProblem(403, `This region does not allow that call: ${reason}.`);
    }
    const net = this.env.EGRESS_NET;
    if (!net) {
      line('failed');
      return answerProblem(502, 'The call could not be completed.');
    }
    const cluster = clusterAddressesOf(this.env.REGION_CLUSTER_ADDRESSES, this.env.REGION_NODE_COUNT);
    if (!cluster || !(await bindingRefusesRanges(net, cluster))) {
      line('failed');
      console.log(JSON.stringify({ event: 'region_egress_unavailable', reason: cluster ? 'EGRESS_NET allows an address that must stay shut' : 'REGION_CLUSTER_ADDRESSES is missing, malformed or shorter than REGION_NODE_COUNT' }));
      return answerProblem(503, 'The call could not be completed.');
    }
    // Never follow: a hop the app sees is judged here again as a new call. The Host is the URL's, never the app's.
    const headers = new Headers(request.headers);
    headers.delete('host');
    const response = await net.fetch(new Request(request, { redirect: 'manual', headers })).catch(() => undefined);
    if (!response) {
      line('failed');
      return answerProblem(502, 'The call could not be completed.');
    }
    line(response.status >= 300 && response.status < 400 ? 'redirect' : 'allowed', response.status);
    return response;
  }
}

/**
 * The outbound an app's facet gets: its entrypoint when the switch is on AND the named network service is
 * bound, else null (what an app has without egress). A missing binding is logged once per start, never
 * papered over with the default network.
 */
export function regionEgressOutbound<T>(
  env: EgressEnv & { REGION_EGRESS?: string },
  entrypoint: () => T,
  log: (line: string) => void = console.log,
): T | null {
  if (env.REGION_EGRESS !== REGION_EGRESS_ON) return null;
  if (!env.EGRESS_NET) {
    log(JSON.stringify({ event: 'region_egress_unavailable', reason: 'EGRESS_NET is not bound' }));
    return null;
  }
  if (!clusterAddressesOf(env.REGION_CLUSTER_ADDRESSES, env.REGION_NODE_COUNT)) {
    log(JSON.stringify({ event: 'region_egress_unavailable', reason: 'REGION_CLUSTER_ADDRESSES is missing, malformed or shorter than REGION_NODE_COUNT' }));
    return null;
  }
  return entrypoint();
}
