/**
 * K-68: which teams a login is in, published from the directory to Workers KV (the owner's choice of
 * 2026-12-10). It is one more kind of entry in the routing read model (`route-read-model-publisher.ts`),
 * with the same capture, ledger, residency rule and single writer, so it is no second publisher.
 *
 * An entry is the directory's own answer to `listIdentityMemberships` for one central-pool login:
 * the same read (`readIdentityMemberships`) computes both, so the two cannot drift. It is published
 * only once somebody asked for it (`identityMemberships(…, { publish: true })`), like a peer-call
 * answer, so KV holds the logins that sign in, not every link the directory holds.
 *
 * **No entry** is the answer to fall back on the directory: a login with no team, a pool that is not
 * central, and a login in any team that keeps a scope in a pinned jurisdiction (K-36: KV has none).
 *
 * The KV key holds a digest of the login, never the login itself, so listing the namespace names
 * nobody. The entry is eventual: a reader that authorizes with it still confirms the team it lands in
 * with that tenant's own read.
 */
import {
  identityMembership,
  type IdentityMembership,
  type Tenant,
} from '@substrat-run/contracts';
import { ROUTE_READ_MODEL_VERSION } from './route-read-model.js';

/** `m/<digest>`: the teams one login is in. */
export interface LoginTeamsEntry {
  v: typeof ROUTE_READ_MODEL_VERSION;
  login: true;
  memberships: IdentityMembership[];
}

/** The publisher's own key for a login: `m:<code points of provider>:<provider><externalId>`. */
export const loginTeamsEntryKey = (provider: string, externalId: string): `m:${string}` =>
  `m:${Array.from(provider).length}:${provider}${externalId}`;

/** The same key as SQL, over a row's `provider` and `external_id` (SQLite's `length` counts code points). */
export const loginTeamsEntryKeySql = (row: string): string =>
  `'m:' || length(${row}.provider) || ':' || ${row}.provider || ${row}.external_id`;

/** A login key back into its two parts; undefined for one this code did not write. */
export function loginOfEntryKey(key: string): { provider: string; externalId: string } | undefined {
  const m = /^m:(\d+):/.exec(key);
  if (!m) return undefined;
  const rest = Array.from(key.slice(m[0].length));
  const n = Number(m[1]);
  if (!Number.isSafeInteger(n) || n < 1 || n > rest.length) return undefined;
  return { provider: rest.slice(0, n).join(''), externalId: rest.slice(n).join('') };
}

/** The KV key of a login's teams: a digest, so the namespace names no login. */
export async function loginTeamsKvKey(provider: string, externalId: string): Promise<string> {
  const text = `${provider}\n${externalId}`;
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return `route/v${ROUTE_READ_MODEL_VERSION}/m/${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The published teams of a login, or null: nothing published (ask the directory), or an entry this
 * reader cannot read. Parsed with the contract's own schema, as the directory's answer is.
 */
export async function readLoginTeams(
  kv: { get(key: string): Promise<string | null> },
  provider: string,
  externalId: string,
): Promise<IdentityMembership[] | null> {
  const text = await kv.get(await loginTeamsKvKey(provider, externalId));
  if (text === null) return null;
  try {
    const entry = JSON.parse(text) as Partial<LoginTeamsEntry>;
    if (entry.v !== ROUTE_READ_MODEL_VERSION || entry.login !== true || !Array.isArray(entry.memberships)) return null;
    return entry.memberships.map((m) => identityMembership.parse(m));
  } catch {
    return null;
  }
}

/** What the directory answers for a login: its pool's topology, and the login's teams when central. */
export interface IdentityMembershipsRead {
  topology: string | null;
  memberships: IdentityMembership[];
}

interface TenantRow {
  tenant_id: string;
  slug: string;
  name: string;
  status: string;
  created_at: string;
  deleting_at: string | null;
  provisioned_by_tenant: string | null;
}

/**
 * THE membership read, over the directory's tables: the directory's `identityMemberships` answers
 * with it and the publisher computes an entry with it. Not on a central pool, no memberships.
 *
 * `linkScope` (#1343 phase 6) adds `linkScopeId` to each membership: the scope the link itself names,
 * whether or not this directory holds a row for it. `scope` is joined to a scope row, so a link naming
 * a scope another directory keeps (the dashboard's) reads `scope: null`; the dashboard asks that scope
 * itself whether it belongs to the team. The publisher never asks, so the KV entry is unchanged.
 */
export function readIdentityMemberships(
  sql: SqlStorage,
  provider: string,
  externalId: string,
  options: { linkScope?: boolean } = {},
): IdentityMembershipsRead {
  const pool = sql.exec('SELECT topology FROM _substrat_identity_pools WHERE provider = ?', provider).toArray()[0] as
    | { topology: string }
    | undefined;
  const topology = pool?.topology ?? null;
  if (topology !== 'central') return { topology, memberships: [] };
  const rows = sql
    .exec(
      `SELECT i.principal_id, i.scope_id AS link_scope_id, s.scope_id, s.vertical, s.status AS scope_status,
              t.tenant_id, t.slug, t.name, t.status, t.created_at, t.deleting_at, t.provisioned_by_tenant
         FROM _substrat_identities i
         JOIN tenants t ON t.tenant_id = i.tenant_id
         LEFT JOIN scopes s ON s.scope_id = i.scope_id AND s.tenant_id = i.tenant_id
        WHERE i.provider = ? AND i.external_id = ?
        ORDER BY i.tenant_id`,
      provider,
      externalId,
    )
    .toArray() as unknown as Array<
    TenantRow & { principal_id: string; link_scope_id: string | null; scope_id: string | null; vertical: string | null; scope_status: string | null }
  >;
  // A link whose tenant row is gone names nothing a caller could land in: the inner join drops it.
  const memberships = rows.map((r) => ({
    tenant: {
      id: r.tenant_id,
      slug: r.slug,
      name: r.name,
      status: r.status,
      createdAt: r.created_at,
      deletingAt: r.deleting_at ?? null,
      provisionedByTenant: r.provisioned_by_tenant ?? null,
    } as Tenant,
    principal: r.principal_id,
    scope: r.scope_id === null ? null : { id: r.scope_id, vertical: r.vertical, status: r.scope_status ?? 'active' },
    ...(options.linkScope === true ? { linkScopeId: r.link_scope_id } : {}),
  })) as IdentityMembership[];
  return { topology, memberships };
}

/** A team of the login keeps a scope in a pinned jurisdiction: its entry stays out of KV (K-36). */
export function loginTouchesPinnedScope(sql: SqlStorage, memberships: readonly IdentityMembership[]): boolean {
  return memberships.some(
    (m) =>
      sql
        .exec(
          `SELECT 1 FROM scopes
            WHERE tenant_id = ? AND jurisdiction IS NOT NULL AND jurisdiction != 'global' LIMIT 1`,
          m.tenant.id,
        )
        .toArray().length > 0,
  );
}

/** A login's entry, from the directory: null when it has none to publish (see the header). */
export function computeLoginTeamsEntry(sql: SqlStorage, provider: string, externalId: string): LoginTeamsEntry | null {
  const { memberships } = readIdentityMemberships(sql, provider, externalId);
  if (memberships.length === 0 || loginTouchesPinnedScope(sql, memberships)) return null;
  return { v: ROUTE_READ_MODEL_VERSION, login: true, memberships };
}
