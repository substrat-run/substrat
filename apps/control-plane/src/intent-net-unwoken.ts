/**
 * K-69 (#3540): the sign, per app, that a scope's own wake was lost, read before and while `INTENT_DRAIN_NET` is on for it.
 *
 * The comparison's `missed` does not show one: the pass that compares also runs a lost request within 15 minutes, and
 * `missed` counts only those past the hour. `scope-wake-check` counts `unwoken` at any age and for every app together. Here
 * it is counted for each app the setting names, past {@link INTENT_NET_UNWOKEN_MS}, and the scopes are named.
 *
 * A request lost less than that before the pass is run by the same pass and counted `young`, with those whose wake is
 * seconds away. So zero in both on every pass is the clean answer, and `young` alone says only that a pass came early.
 */
import type { TenantDueEvidenceEntry } from '@substrat-run/adapter-cloudflare';

/** How old a request its scope's wake never asked about must be to count: a wake asks after two seconds, and once more a minute later. */
export const INTENT_NET_UNWOKEN_MS = 5 * 60_000;
/** The most scopes one app names on the line. */
export const INTENT_NET_UNWOKEN_NAMED = 10;
/** The most tenants one evidence record names. */
const EVIDENCE_NAMED = 20;

export interface AppUnwoken {
  /** Scopes of the app whose requests this pass judged, so none that is archived or whose tenant is suspended. Under `on` that is the listed ones and the daily visit's. */
  read: number;
  /** Scopes, and their requests, past the bound. Of a scope's queue the first page is judged, so a long one counts at least this many. */
  scopes: number;
  requests: number;
  /** Requests no wake had asked about yet, not past the bound. */
  young: number;
  named: { scopeId: string; tenantId: string; requests: number; oldestAt: string }[];
}

interface UnwokenReport {
  unreachable?: boolean;
  /** The scope's lifecycle held the drain, which answers before any request is judged. */
  held?: boolean;
  unwoken?: number;
  unwokenPast?: { count: number; oldestAt: string };
}

export function intentNetUnwoken(apps: ReadonlySet<string> | 'all') {
  const empty = (): AppUnwoken => ({ read: 0, scopes: 0, requests: 0, young: 0, named: [] });
  // A named app is on every line, so one whose scopes were not read shows as `read: 0` rather than not at all.
  const byApp = new Map<string, AppUnwoken>(apps === 'all' ? [] : [...apps].map((app) => [app, empty()]));
  return {
    add(app: string, tenantId: string, scopeId: string, r: UnwokenReport): void {
      if (r.unreachable || r.held) return;
      let a = byApp.get(app);
      if (!a) byApp.set(app, (a = empty()));
      a.read += 1;
      a.young += (r.unwoken ?? 0) - (r.unwokenPast?.count ?? 0);
      if (!r.unwokenPast) return;
      a.scopes += 1;
      a.requests += r.unwokenPast.count;
      if (a.named.length < INTENT_NET_UNWOKEN_NAMED) a.named.push({ scopeId, tenantId, requests: r.unwokenPast.count, oldestAt: r.unwokenPast.oldestAt });
    },
    /** One line a pass, zeros included: a pass with no line is no evidence. */
    line: () => ({ substrat: 'intent-net-unwoken', overMs: INTENT_NET_UNWOKEN_MS, apps: Object.fromEntries(byApp) }),
    /** Kept 90 days beside the net's other evidence, and only when there is one: the pass that found none writes nothing. */
    evidence(at: number): TenantDueEvidenceEntry | null {
      const found = [...byApp.values()].filter((a) => a.scopes > 0);
      if (found.length === 0) return null;
      return {
        at,
        source: 'intent-net-unwoken',
        counts: { scopes: found.reduce((n, a) => n + a.scopes, 0), requests: found.reduce((n, a) => n + a.requests, 0) },
        named: found.flatMap((a) => a.named).slice(0, EVIDENCE_NAMED)
          .map((n) => ({ tenantId: n.tenantId, verdict: 'unwoken', dueAt: Date.parse(n.oldestAt), indexedAt: 'absent' as const })),
      };
    },
  };
}
