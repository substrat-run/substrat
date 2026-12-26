import { WorkerEntrypoint } from 'cloudflare:workers';
import { answerProblem } from './worker.js';

/**
 * What an app in a region may reach (#4648). The app is handed this entrypoint as its outbound and
 * nothing else: the region's own fetch is the one that leaves the node, and workerd's default network
 * service judges the address it connects to, so a private, loopback, link-local or metadata address, an
 * IPv6 or mapped one, and every redirect hop are refused there, with no resolver of ours. This file is
 * the policy above that: a host is reachable only when the app's version declares it AND the region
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

/** The region's list, from its plain env value. */
export function egressAllowOf(value: string | undefined): string[] {
  return (value ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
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

/** The app's outbound in a region. Logs the host only, never a path, a query or a body. */
export class RegionEgress extends WorkerEntrypoint<unknown, EgressProps> {
  override async fetch(request: Request): Promise<Response> {
    const { app, tenant } = this.ctx.props;
    const started = Date.now();
    const url = new URL(request.url);
    const line = (verdict: string, status?: number) =>
      console.log(JSON.stringify({ event: 'region_egress', app, tenant, host: url.hostname, verdict, status, ms: Date.now() - started }));
    const reason = egressRefusal(url, this.ctx.props);
    if (reason) {
      line('refused');
      return answerProblem(403, `This region does not allow that call: ${reason}.`);
    }
    // Never follow: a hop the app sees is judged here again as a new call.
    const response = await fetch(new Request(request, { redirect: 'manual' })).catch(() => undefined);
    if (!response) {
      line('failed');
      return answerProblem(502, 'The call could not be completed.');
    }
    line(response.status >= 300 && response.status < 400 ? 'redirect' : 'allowed', response.status);
    return response;
  }
}
