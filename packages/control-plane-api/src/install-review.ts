/**
 * #3613 (`docs/rfc/plugin-listing.md` §5), the read half: before a tenant's admin installs an app,
 * what the version the install would bind asks of the tenant, read from that version's stored rows,
 * with a digest a later install can be bound to.
 *
 * D-84 names two checkpoints taken at install: the permission keys and roles, and the migrations,
 * beside the host contracts a plugin uses and the hosts it declares. This read computes all of it
 * from the version's stored manifest and stored migrations:
 *
 * - **permissions**: the stored permission registry as the push carried it, the rows
 *   `PERMISSIONS.md` is rendered from (keys with their descriptions and `holder: 'system'` on a
 *   reserved one, roles, entity-grant shapes, delegations, imports, connection landings, connector
 *   grants, stores, scope types), and the keys the installing admin is granted (`ownerGrants`);
 * - **migrations**: the stored set, in host order, with each one's declared moves and discards;
 * - **apps it names**: the other apps the version calls or takes its people from (`namedAppsOf`,
 *   as the install preflight reads them), and the one `dependencies` declaration as recorded;
 * - **hosts it declares**: `outbound`, the public read (D-86) and the declared connectors.
 *
 * The digest is the server's, over the server's stored rows, as the promote review's is
 * (`promoteReviewDigest`), under its own tag, so a promote's or a rebind's binding is never taken
 * for an install's. The SQL is in the digest whoever reads, and is withheld from a reader who does
 * not own the app, as the rebind review withholds it (#2347): the reader still sees each migration
 * and what it declares, and can still be bound.
 *
 * The read refuses nothing. An install that carries the binding it hands out is refused when the
 * binding no longer holds ({@link assertInstallReviewCurrent}), and the provision's admin-log row
 * records it. An install that carries none is judged as before: whether every install of somebody
 * else's listed app must carry one, or only a plugin's, is owner question Q4.
 *
 * Target architecture: the "apps it names" half reads today's `calls` and `people`, which the one
 * dependency of target §3 replaces, and a plugin's host contracts (app-contracts.md) are not built.
 */
import {
  appDependencies,
  connectorsOfManifestJson,
  INSTALL_REVIEW_REASONS,
  substratError,
  type InstallReviewBinding,
  outboundOfManifestJson,
  permissionKey,
  permissionRegistry,
  PUBLIC_READ_MAX_BYTES_CEILING,
  type AppDependencies,
  type DeclaredMigration,
  type PermissionRegistry,
  type VerticalConnectorDeclaration,
  z,
} from '@substrat-run/contracts';
import { majorOf, type HostAdmin } from '@substrat-run/kernel';
import { namedAppsOf, versionToBind, type InstallPreflightDeps, type NamedVia } from './install-preflight.js';

/** The tag every install review digest starts with. A new shape of what is shown is a new tag. */
export const INSTALL_REVIEW_TAG = 'install-review/1';

/** What an install review shows, every field read from the version's stored rows. */
export interface InstallReviewFacts {
  readonly versionId: string;
  readonly version: string;
  readonly major: number | null;
  /** The stored permission registry. Null when the version carries none (pushed before #286), or it is unreadable. */
  readonly permissions: PermissionRegistry | null;
  /** The keys the installing admin is granted on the install. Null when the version declares none. */
  readonly ownerGrants: readonly string[] | null;
  /** The stored migrations in host order. Null when none can be shown, which is "not available", never "none". */
  readonly migrations: readonly DeclaredMigration[] | null;
  /** The other apps the version names, by `calls` and `people`. `declared` is false when it has no `calls`. */
  readonly apps: { readonly declared: boolean; readonly named: readonly { readonly app: string; readonly via: readonly NamedVia[] }[] };
  /** The one dependency declaration as the push recorded it. Null when it records none. */
  readonly dependencies: AppDependencies | null;
  /** The third-party hosts the worker fetches directly. Null for a version pushed before the declaration. */
  readonly outbound: readonly string[] | null;
  /** The public read (D-86). Null when it declares none. */
  readonly publicRead: { readonly maxBytes: number } | null;
  /** The declared connectors. Null when it declares none. */
  readonly connectors: readonly VerticalConnectorDeclaration[] | null;
  /** The manifest fields that are present and do not parse, so the review cannot show them. */
  readonly unreadable: readonly string[];
}

const publicReadField = z.object({ maxBytes: z.number().int().min(1).max(PUBLIC_READ_MAX_BYTES_CEILING) }).strict();

/**
 * The facts of an install review of one version, from its stored manifest JSON and its stored
 * migrations. Pure, so the read and a later install compute the same facts from the same rows.
 */
export function installReviewFactsOf(input: {
  vertical: string;
  versionId: string;
  version: string;
  manifestJson: string | null | undefined;
  migrations: readonly DeclaredMigration[] | null;
}): InstallReviewFacts {
  let raw: Record<string, unknown> = {};
  const unreadable: string[] = [];
  if (input.manifestJson) {
    try {
      const parsed: unknown = JSON.parse(input.manifestJson);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>;
      else unreadable.push('manifest');
    } catch {
      unreadable.push('manifest');
    }
  }
  /** A present field read with its schema; a field that does not parse is named in `unreadable`. */
  const field = <T>(name: string, schema: z.ZodType<T, unknown>): T | null => {
    const value = raw[name];
    if (value === undefined || value === null) return null;
    const p = schema.safeParse(value);
    if (p.success) return p.data;
    unreadable.push(name);
    return null;
  };
  const connectors = connectorsOfManifestJson(input.manifestJson);
  if (connectors.kind === 'unreadable' && !unreadable.includes('manifest')) unreadable.push('connectors');
  // `outboundOfManifestJson` keeps the strings of a list and is null for anything else, as the fence reads it.
  if (raw.outbound !== undefined && raw.outbound !== null && !Array.isArray(raw.outbound)) unreadable.push('outbound');
  return {
    versionId: input.versionId,
    version: input.version,
    major: majorOf(input.version),
    permissions: field('registry', permissionRegistry),
    ownerGrants: field('ownerGrants', z.array(permissionKey)),
    migrations: input.migrations,
    apps: namedAppsOf(input.manifestJson, input.vertical),
    dependencies: field('dependencies', appDependencies),
    outbound: outboundOfManifestJson(input.manifestJson),
    publicRead: field('publicRead', publicReadField),
    connectors: connectors.kind === 'connectors' ? connectors.rows : null,
    unreadable: unreadable.sort(),
  };
}

/** A declaration record as sorted pairs, so key order never moves the digest. */
const pairs = (r: Readonly<Record<string, string>> | undefined): [string, string][] =>
  Object.entries(r ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** Lowercase hex SHA-256 of a value's JSON. */
async function digestOf(value: unknown): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value))));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The digest of an install review of `facts` for `vertical`: exactly what the review shows, with
 * each migration's SQL and declarations, and nothing else. The version's admission, origin and
 * deployment are left out, so changing them never turns a review stale. Lowercase hex SHA-256.
 */
export async function installReviewDigest(vertical: string, facts: InstallReviewFacts): Promise<string> {
  return digestOf([
    INSTALL_REVIEW_TAG,
    vertical,
    facts.versionId,
    facts.version,
    facts.permissions,
    facts.ownerGrants,
    facts.migrations === null
      ? null
      : facts.migrations.map((m) => [m.moduleId, m.version, m.sql, pairs(m.moves), pairs(m.discards)]),
    facts.apps,
    facts.dependencies,
    facts.outbound,
    facts.publicRead,
    facts.connectors,
    facts.unreadable,
  ]);
}

/** What the read answers. `migrations[].sql` is null when it is withheld from the reader. */
export interface InstallReview extends Omit<InstallReviewFacts, 'migrations' | 'versionId' | 'version' | 'major'> {
  readonly vertical: string;
  readonly version: { readonly versionId: string; readonly version: string; readonly major: number | null };
  readonly migrations: readonly (Omit<DeclaredMigration, 'sql'> & { readonly sql: string | null })[] | null;
  /** True when the reader does not own the app, so each migration's SQL is null. */
  readonly migrationsWithheld: boolean;
  /** What an install acknowledging this review would carry. */
  readonly review: { readonly versionId: string; readonly digest: string };
}

export interface InstallReviewDeps {
  readonly admin: Pick<HostAdmin, 'verticalServing' | 'listChannels' | 'getVersion' | 'versionManifest' | 'versionMigrations'>;
  readonly actor: InstallPreflightDeps['actor'];
}

/**
 * The install review of `vertical`, over the version a new install would bind (the newest major's
 * serving version, otherwise `prod`'s), or null when there is none. Reads only. The caller has
 * already judged that it may read `vertical`, and says whether the SQL is withheld from it.
 */
export async function installReviewOf(
  deps: InstallReviewDeps,
  vertical: string,
  opts: { withholdSql: boolean },
): Promise<InstallReview | null> {
  const versionId = await versionToBind(deps, vertical);
  const record = versionId ? await deps.admin.getVersion(deps.actor, versionId, vertical) : null;
  if (!versionId || !record) return null;
  const [manifestJson, migrations] = await Promise.all([
    deps.admin.versionManifest(deps.actor, vertical, versionId),
    deps.admin.versionMigrations(deps.actor, vertical, versionId),
  ]);
  const facts = installReviewFactsOf({ vertical, versionId, version: record.version, manifestJson, migrations });
  const { versionId: _id, version, major, migrations: shown, ...rest } = facts;
  return {
    vertical,
    version: { versionId, version, major },
    ...rest,
    migrations: shown === null ? null : shown.map((m) => ({ ...m, sql: opts.withholdSql ? null : m.sql })),
    migrationsWithheld: opts.withholdSql,
    review: { versionId, digest: await installReviewDigest(vertical, facts) },
  };
}

/**
 * The install's check of the review its admin acknowledged (#3613): the version a new install of
 * `vertical` would bind is still the one the review was read over, and the review of it, recomputed
 * from the stored rows now, still gives the acknowledged digest. Refused `precondition_failed` with
 * `install_review_stale` otherwise, before anything is provisioned. The refusal carries nothing to
 * retry with: reading the review again is what shows the admin what an install would now bind.
 *
 * It holds at the moment of the install. A later promote within the major moves what the install
 * runs as it moves every install on that major (K-65), which is owner question Q5's to rank.
 */
export async function assertInstallReviewCurrent(
  deps: InstallReviewDeps,
  vertical: string,
  binding: InstallReviewBinding,
): Promise<void> {
  const now = await installReviewOf(deps, vertical, { withholdSql: true });
  const stale = (why: string) =>
    substratError('precondition_failed', `the install review is stale: ${why}. Read the review again and acknowledge what it shows now`, {
      reason: INSTALL_REVIEW_REASONS.stale,
    });
  if (!now) throw stale(`app '${vertical}' has no version an install would bind`);
  if (now.review.versionId !== binding.versionId) throw stale('an install would now bind another version than the one it was read over');
  if (now.review.digest !== binding.digest) throw stale('the stored rows of the version it was read over no longer give the digest it was acknowledged with');
}
