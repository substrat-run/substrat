/**
 * `substrat promote <slug> --review-only` — what a promote to prod would change, read BEFORE
 * promoting, and never promoting. The dashboard's promote dialog reads the same four routes
 * (`apps/dashboard/src/promotion-review.ts`) and asks with the same rules
 * (`apps/dashboard/web/src/lib/promote-review.ts`); this is that review for a terminal, and as
 * JSON for a tool (the plugin's approvals pane) that shows it to the person who acknowledges.
 *
 * Until now the CLI showed the diffs only after a refused promote, so a promote run elsewhere —
 * a vertical's CI deploy on merge — left nothing for a person to read locally. This reads the
 * review whoever promoted, including when nothing has.
 *
 * What it asks for is the gate's own answer (`promotionNeeds`, read with the migrations), never
 * worked out from the diffs: the digests cover more than a diff itemises, a Durable Object class for
 * one, and a review that inferred it said "nothing" of a change the promote then refused. The
 * `--review` token printed binds an acknowledgement to exactly what is shown (#2333).
 */
import { diffRegistries, hasRegistryChange, isPrereleaseVersion, promotionNeeds, reviewLine, type MigrationDiff, type PermissionRegistry, type PromotionNeeds, type StoreClassDiff } from '@substrat-run/contracts';
import type { EntitlementRename, ExportBreaks, PromoteReviewBinding, RoleRefusals, VersionRow } from '@substrat-run/control-plane-client';
import { exportBreakLines, formatMigrationDiff, formatRegistryDiff, formatStoreClasses, idOf, reviewToken, type PromotionWaiting } from './promote.js';
import { planeFor, viaPlane, walkAll } from './plane.js';
import { readRefused } from './problem.js';

/** The acknowledgements a promote can need, as the flags that give them. */
const ACK_FLAGS = ['--ack-permissions', '--ack-migrations', '--ack-export-break', '--ack-entitlement-change', '--without-copy'] as const;
export type AckFlag = (typeof ACK_FLAGS)[number];

export interface PromoteReview {
  slug: string;
  channel: string;
  /** What the channel serves now, or null for a first promotion. */
  serving: { versionId: string; version: string | null } | null;
  incoming: { versionId: string; version: string | null };
  servingRegistry: PermissionRegistry | null;
  incomingRegistry: PermissionRegistry | null;
  /** Null: nothing to compare, or the incoming manifest carries no SQL (see `needs`). */
  migrations: MigrationDiff | null;
  /** The Durable Object classes added or removed. Null: nothing to compare, or the plane does not report them. */
  classes: StoreClassDiff | null;
  exportBreaks: ExportBreaks | null;
  exportBreakCounts?: { eventTypes: number; apps: number };
  /** #3721: the workspaces a renamed entitlement would strand. */
  entitlementRename?: EntitlementRename;
  /** Why those workspaces could not be read; the promote refuses then too. */
  entitlementRenameUnavailable?: string;
  /** #3721: the scopes whose seats refuse this version's roles. The promote is refused, whatever is acknowledged. */
  roleRefusals?: RoleRefusals;
  /** Why the roles could not be judged, for some of the scopes or all. */
  roleRefusalsUnavailable?: string;
  /** The `--review` token the acknowledgements answer, or null when the plane hands none out. */
  review: string | null;
  /** The flags a promote of `incoming` needs, in the order the CLI takes them. Empty: it promotes as is. */
  needs: AckFlag[];
  /** The exact command a person runs to promote after reading this. */
  command: string;
}

/** The versions a review may be read for: the newest admitted release, when none is named. */
interface VersionLike {
  id: string;
  version: string;
  admission: string;
}

/**
 * The newest admitted RELEASE (ULIDs sort by time), or undefined when none is admitted. Production
 * moves to releases alone, so a prerelease (a PR preview's `0.23.1-pr-1048.2`) is never the
 * version a review or `status` offers; naming one with `--version` still reads its review.
 */
export function newestAdmitted(versions: readonly VersionLike[]): VersionLike | undefined {
  return [...versions]
    .filter((v) => v.admission === 'admitted' && !isPrereleaseVersion(v.version))
    .sort((a, b) => (a.id < b.id ? 1 : -1))[0];
}

/**
 * Which acknowledgements the review asks for. `judged` is the gate's own rule over the stored
 * digests. Null only from a plane that hands out neither its answer nor the digests; then the diffs
 * are all there is, and a side that cannot be compared asks.
 */
export function needsOf(
  r: Pick<PromoteReview, 'serving' | 'incoming' | 'servingRegistry' | 'incomingRegistry' | 'migrations' | 'exportBreaks' | 'entitlementRename' | 'entitlementRenameUnavailable'>,
  judged: PromotionNeeds | null,
): AckFlag[] {
  if (r.serving === null || r.serving.versionId === r.incoming.versionId) return [];
  const needs: AckFlag[] = [];
  const from = r.servingRegistry;
  const to = r.incomingRegistry;
  if (judged ? judged.permissionChange : from === null || to === null || hasRegistryChange(diffRegistries(from, to))) needs.push('--ack-permissions');
  if (judged ? judged.migrationChange : r.migrations === null || r.migrations.total > 0) needs.push('--ack-migrations');
  const b = r.exportBreaks;
  if (b && (b.affected.length > 0 || (b.otherTenants ?? 0) > 0)) needs.push('--ack-export-break');
  if (r.entitlementRename || r.entitlementRenameUnavailable) needs.push('--ack-entitlement-change');
  return needs;
}

/** The gate's rule over the digests the version list carries, for a plane whose review read does not answer it. */
function judgedFromRows(serving: VersionRow | undefined, incoming: VersionRow): PromotionNeeds | null {
  const side = (v: VersionRow | undefined) =>
    v?.permissionDigest !== undefined && v.migrationDigest !== undefined
      ? { id: v.id, permissionDigest: v.permissionDigest, migrationDigest: v.migrationDigest }
      : null;
  const [from, to] = [side(serving), side(incoming)];
  return from && to ? promotionNeeds(from, to) : null;
}

export async function readPromoteReview(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  slug: string;
  channel: string;
  /** The version to review; the newest admitted one when absent. */
  versionId?: string;
  /** A copy waiver requires a binding even for an empty or unchanged channel. */
  copyWaiver?: boolean;
}): Promise<PromoteReview> {
  const client = planeFor(opts.controlPlaneUrl, opts.header);
  // Every read must throw when it did not happen: a failure folded into null reads as "declares
  // no registry", which asks for an acknowledgement of a change nobody was shown.
  const get = <T>(read: () => Promise<T>): Promise<T> => viaPlane(read, readRefused);
  const [versions, channels] = await Promise.all([
    get(() => walkAll((page) => client.listVersions(opts.slug, page))),
    get(() => walkAll((page) => client.listChannels(opts.slug, page))),
  ]);
  const incoming = opts.versionId ? versions.find((v) => v.id === opts.versionId) : newestAdmitted(versions);
  if (!incoming) {
    throw new Error(
      opts.versionId
        ? `no version ${opts.versionId} of ${opts.slug} — \`substrat versions ${opts.slug}\` lists them`
        : `${opts.slug} has no admitted release to promote — \`substrat versions ${opts.slug}\` lists them`,
    );
  }
  const labelOf = (id: string) => versions.find((v) => v.id === id)?.version ?? null;
  // The channel's `versionId`, as the gate compares — not `servingVersionId` (see `explainRefusal`).
  const servingId = channels.find((c) => c.channel === opts.channel)?.versionId ?? null;
  const base = {
    slug: opts.slug,
    channel: opts.channel,
    incoming: { versionId: incoming.id, version: incoming.version },
  };
  const migrations = () => get(() => client.getVersionMigrations<MigrationDiff>(opts.slug, incoming.id, servingId));
  if (servingId === null) {
    const binding = opts.copyWaiver ? (await migrations()).review : undefined;
    const first = { ...base, serving: null, servingRegistry: null, incomingRegistry: null, migrations: null, classes: null, exportBreaks: null, review: binding ? reviewToken(binding) : null };
    return { ...first, needs: [], command: commandFor(first, []) };
  }
  const same = servingId === incoming.id;
  const registry = (id: string) => get(() => client.getVersionRegistry<PermissionRegistry>(opts.slug, id)).then((r) => r.registry);
  const [servingRegistry, incomingRegistry, read, impact] = await Promise.all([
    registry(servingId),
    same ? undefined : registry(incoming.id),
    same && !opts.copyWaiver ? undefined : migrations(),
    same ? undefined : get(() => client.promotionImpact(opts.slug, opts.channel, incoming.id, { roles: true })),
  ]);
  const review: PromoteReviewBinding | undefined = read?.review;
  const partial = {
    ...base,
    serving: { versionId: servingId, version: labelOf(servingId) },
    servingRegistry,
    incomingRegistry: incomingRegistry === undefined ? servingRegistry : incomingRegistry,
    migrations: same ? null : read?.migrations ?? null,
    classes: same ? null : read?.classes ?? null,
    exportBreaks: impact && (impact.affected.length > 0 || (impact.otherTenants ?? 0) > 0)
      ? { affected: impact.affected, ...(impact.otherTenants ? { otherTenants: impact.otherTenants } : {}) }
      : null,
    ...(impact?.entitlementRename ? { entitlementRename: impact.entitlementRename } : {}),
    ...(impact?.entitlementRenameUnavailable ? { entitlementRenameUnavailable: impact.entitlementRenameUnavailable } : {}),
    ...(impact?.roleRefusals ? { roleRefusals: impact.roleRefusals } : {}),
    ...(impact?.roleRefusalsUnavailable ? { roleRefusalsUnavailable: impact.roleRefusalsUnavailable } : {}),
    review: review ? reviewToken(review) : null,
  };
  const needs = needsOf(partial, read?.needs ?? judgedFromRows(versions.find((v) => v.id === servingId), incoming));
  return { ...partial, needs, command: commandFor(partial, needs) };
}

// The gate can see a digest change the stored diffs do not show, or a stranded
// install after the channel moved. Keep those decisions in the command and the review.
export function refusedReview(review: PromoteReview, refusal: PromotionWaiting): PromoteReview {
  if (refusal.needs.includes('--without-copy') && !review.review) {
    throw new Error('The current review could not be read. Retry the promotion with a copy.');
  }
  const needs = ACK_FLAGS.filter((flag) => review.needs.includes(flag) || refusal.needs.includes(flag));
  const exportBreaks = refusal.exportBreaks ?? review.exportBreaks;
  return { ...review, needs, exportBreaks, exportBreakCounts: refusal.exportBreakCounts, command: commandFor(review, needs) };
}

/** The promote a person runs once they have read the review: its flags and, with any, its token. */
function commandFor(r: { slug: string; incoming: { versionId: string }; review: string | null }, needs: readonly AckFlag[]): string {
  const token = needs.length > 0 && r.review !== null ? ` --review ${r.review}` : '';
  return `substrat promote ${r.slug} --version ${r.incoming.versionId}${needs.map((f) => ` ${f}`).join('')}${token}`;
}

/** The review as a terminal prints it — the same sections a refused promote prints. */
export function formatPromoteReview(r: PromoteReview): string[] {
  const label = (v: { versionId: string; version: string | null }) => `${idOf(v.versionId)}${v.version ? ` (${v.version})` : ''}`;
  const counts = r.exportBreakCounts;
  const countLines = counts ? [`${counts.eventTypes} exported event type(s) imported by ${counts.apps} installed app(s) would break.`] : [];
  if (r.needs.length && (!r.serving || r.serving.versionId === r.incoming.versionId)) {
    return [
      r.serving ? `${r.channel} already serves ${label(r.incoming)}. The promotion still needs acknowledgement.`
        : `Promoting ${label(r.incoming)} needs acknowledgement.`,
      ...(r.exportBreaks ? exportBreakLines(r.exportBreaks) : countLines),
      '', r.command,
    ];
  }
  if (r.serving === null) {
    return [`${r.channel} serves nothing yet; promoting ${label(r.incoming)} is a first promotion and asks for no acknowledgement.`, '', r.command];
  }
  if (r.serving.versionId === r.incoming.versionId) {
    return [`${r.channel} already serves ${label(r.incoming)}; there is nothing to promote.`];
  }
  const lines = [
    `${r.channel} serves ${label(r.serving)}; promoting ${label(r.incoming)}.`,
    '',
    'permission changes:',
    ...(r.servingRegistry === null || r.incomingRegistry === null
      ? [`  cannot compare: ${r.servingRegistry === null ? 'the serving' : 'the incoming'} version carries no permission registry`]
      : formatRegistryDiff(r.servingRegistry, r.incomingRegistry, r.needs.includes('--ack-permissions')).map((l) => `  ${l}`)),
    '',
    'migration changes:',
    ...formatMigrationDiff(r.migrations, r.needs.includes('--ack-migrations'), r.incomingRegistry?.scopeTypes).map((l) => `  ${l}`),
    ...formatStoreClasses(r.classes, r.migrations, r.needs.includes('--ack-migrations')).map((l) => `  ${l}`),
  ];
  lines.push(...countLines);
  if (r.exportBreaks) {
    lines.push('', 'apps this promotion breaks (an export they import, dropped or re-versioned):', ...exportBreakLines(r.exportBreaks));
  }
  if (r.entitlementRename) {
    const e = r.entitlementRename;
    lines.push(
      '',
      `workspaces this promotion strands: it renames the entitlement its installs grant (${e.dropped.map(idOf).join(', ')} → ${e.added.map(idOf).join(', ')})`,
      ...e.affected.flatMap((t) => t.missing.map((key) => `  grant it first: substrat entitlements grant ${idOf(key)} --tenant ${idOf(t.tenantId)}`)),
      ...(e.otherTenants ? [`  …and ${e.otherTenants} other workspace(s)`] : []),
    );
  }
  if (r.entitlementRenameUnavailable) lines.push('', `workspaces this promotion strands: not known. ${reviewLine(r.entitlementRenameUnavailable)}`);
  if (r.roleRefusals) {
    const { affected, otherTenants } = r.roleRefusals;
    lines.push(
      '',
      "scopes that refuse this version's roles:",
      ...affected.map((s) => `  ${idOf(s.scopeId)}: ${reviewLine(s.refusal)}`),
      ...(otherTenants ? [`  …and scopes in ${otherTenants} other workspace(s)`] : []),
      '  a role seat that is in the way is taken back by the platform\'s staff',
    );
  }
  if (r.roleRefusalsUnavailable) lines.push('', `this version's roles are not judged everywhere: ${reviewLine(r.roleRefusalsUnavailable)}`);
  lines.push('');
  if (r.roleRefusals) {
    lines.push('a promote is refused until the scopes above are settled, whatever is acknowledged; then:', `  ${r.command}`);
  } else if (r.needs.length === 0) {
    lines.push('nothing here needs acknowledging; promote with:', `  ${r.command}`);
  } else {
    lines.push(
      `a promote needs ${r.needs.join(', ')}: the person who read the above runs`,
      `  ${r.command}`,
      ...(r.review === null ? ['(this control plane hands out no review token, so --review cannot be given)'] : []),
    );
  }
  return lines;
}
