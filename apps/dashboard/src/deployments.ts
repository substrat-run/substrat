import type { ProjectRepositoryStatus, TenantId, VersionOrigin } from '@substrat-run/contracts';
import { LIST_PAGE_MAX, substratError } from '@substrat-run/contracts';
import type { TenantNarrowedControlPlane } from './authority.js';

/**
 * The builder-facing "Deployments" view (builder-plane.md §7, Phase 4) — the mirror of
 * the staff console's Verticals, narrowed to ONE tenant's own verticals. A customer sees
 * the verticals they pushed (`substrat push`), each version's admission state, and which
 * channel points where; they self-serve `dev`/`staging` promotion, while `prod` stays a
 * staff decision (model B).
 *
 * Ownership is `vertical.ownerTenant === tenant` (the `owner_tenant` column), read from the
 * shared control plane with a credential narrowed to the caller's tenant: a slug from
 * another tenant is never assembled and never promotable (checked in `assertOwnedFromCp`).
 */

export interface DeploymentVersion {
  id: string;
  version: string;
  admission: string;
  admissionNote: string | null;
  deploymentRef: string | null;
  /**
   * This version's migrations differ from its PREDECESSOR's (#286) — updating to it
   * crosses a migration boundary, so the deployments UI badges it: a code-only
   * version is freely deployable and rollbackable; a schema-changing one triggers
   * the pre-migration bookmark and offers the time-boxed backout. False for the
   * first version (there is no update that reaches it).
   */
  schemaChange: boolean;
  /** Where this push came from (git CI vs a terminal) — null for a pre-tracking push. */
  origin: VersionOrigin | null;
  /**
   * #3374 (c): the date the platform stops serving this version, set by staff because it holds the
   * withdrawal of the shared credentials back (K-58 step 7). Null when none is set.
   */
  retiresAt: string | null;
  createdAt: string;
}

export interface Deployment {
  /** The full registry id, e.g. `acme-co/helpdesk` — what API calls use. */
  slug: string;
  /** The bare name for display, prefix stripped (`helpdesk`). */
  displaySlug: string;
  name: string;
  source: string;
  /** Published to the public marketplace (marketplace-publish.md §2) vs private to this team. */
  listed: boolean;
  /** Newest-first (the id is a ULID — lexicographic order is chronological). */
  versions: DeploymentVersion[];
  channels: Array<{ channel: string; versionId: string; servingVersionId?: string | null }>;
}

function repository(status?: ProjectRepositoryStatus): DeploymentRow['repository'] {
  if (!status) return { state: 'unknown', kind: 'unknown' };
  return { ...status, kind: status.state };
}

export interface DeploymentRow extends Deployment {
  repository: {
    state: string; kind: string; projectId?: string; branch?: string;
    owner?: string; repo?: string; directory?: string;
  };
  versionsTotal: number;
  gitRepo: string | null;
}

interface RawVertical {
  repository?: ProjectRepositoryStatus;
  slug: string;
  name: string;
  source: string;
  ownerTenant: TenantId | null;
  listed?: boolean;
}
interface RawVersion {
  id: string;
  version: string;
  admission: string;
  admissionNote?: string | null;
  deploymentRef?: string | null;
  migrationDigest?: string;
  previousDigest?: string | null;
  origin?: VersionOrigin | null;
  retiresAt?: string | null;
  createdAt?: string;
}

function shape(
  v: RawVertical,
  versions: RawVersion[],
  channels: Array<{ channel: string; versionId: string; servingVersionId?: string | null }>,
): Deployment {
  const i = v.slug.indexOf('/');
  return {
    slug: v.slug,
    displaySlug: i >= 0 ? v.slug.slice(i + 1) : v.slug,
    name: v.name,
    source: v.source,
    listed: !!v.listed,
    versions: (() => {
      // Chronological (ULID ids) to find each version's predecessor, then newest-first
      // for display. `schemaChange` is a digest comparison against the predecessor —
      // the same signal promote's acknowledgement gate reads (#286).
      const chrono = [...versions].sort((a, b) => (a.id < b.id ? -1 : 1));
      const changed = new Map<string, boolean>(
        chrono.map((r, i) => {
          const previousDigest = r.previousDigest === undefined ? chrono[i - 1]?.migrationDigest : r.previousDigest;
          return [
            r.id,
            previousDigest != null && r.migrationDigest !== undefined && r.migrationDigest !== previousDigest,
          ];
        }),
      );
      return chrono.reverse().map((r) => ({
        id: r.id,
        version: r.version,
        admission: r.admission,
        admissionNote: r.admissionNote ?? null,
        deploymentRef: r.deploymentRef ?? null,
        schemaChange: changed.get(r.id) ?? false,
        origin: r.origin ?? null,
        retiresAt: r.retiresAt ?? null,
        createdAt: r.createdAt ?? '',
      }));
    })(),
    // Normalize: the host returns full VerticalChannel rows (verticalSlug, updatedAt);
    // the view needs which version each channel points at, plus what prod is ACTUALLY
    // serving (#321) so a failed in-place serve reads honestly instead of "deployed".
    channels: channels.map((c) => ({
      channel: c.channel,
      versionId: c.versionId,
      servingVersionId: c.servingVersionId ?? null,
    })),
  };
}

/** From the shared control plane (connected mode). `cp.listVerticals()` is tenant-filtered. */
export async function listDeploymentsFromCp(
  cp: TenantNarrowedControlPlane,
  history: string = '1',
  options: { aggregate?: boolean } = {},
): Promise<DeploymentRow[]> {
  if (history === '1') {
    const snapshots = await cp.deploymentSnapshots();
    if (snapshots) return snapshots.map((v) => ({
      ...shape(v, v.versions, v.channels), repository: repository(v.repository), versionsTotal: v.versionsTotal, gitRepo: v.gitRepo,
    }));
  }
  const owned = await cp.listVerticals(true);
  // The aggregate must distinguish an empty workspace from a failed read.
  const onError = options.aggregate ? 'throw' : 'empty';
  const read = async (v: RawVertical): Promise<DeploymentRow> => {
    if (history === 'all') {
      const [versions, channels] = await Promise.all([cp.listVersions(v.slug, onError), cp.listChannels(v.slug, onError)]);
      const row = shape(v, versions, channels);
      const git = row.versions.find(({ origin }) => origin?.source === 'git' && origin.gitRepo);
      return { ...row, repository: repository(v.repository), versionsTotal: row.versions.length, gitRepo: git?.origin?.gitRepo ?? null };
    }
    const count = Number(history);
    const [page, channels] = await Promise.all([
      cp.listVersionsPage(v.slug, { limit: Math.min(count, LIST_PAGE_MAX), order: 'desc' }, true, onError),
      cp.listChannels(v.slug, onError),
    ]);
    const versions: RawVersion[] = [...page.entries];
    let tail = page;
    while (tail.nextCursor && versions.length < count) {
      tail = await cp.listVersionsPage(v.slug, {
        limit: Math.min(count - versions.length, LIST_PAGE_MAX), cursor: tail.nextCursor, order: 'desc',
      }, true, onError);
      versions.push(...tail.entries);
    }
    const last = versions.at(-1);
    if (last && tail.previousDigest !== undefined) last.previousDigest = tail.previousDigest;
    const missing = new Set<string>();
    for (const { versionId, servingVersionId } of channels) {
      missing.add(versionId);
      if (servingVersionId) missing.add(servingVersionId);
    }
    for (const { id } of versions) missing.delete(id);
    const served = await Promise.all([...missing].map((id) => cp.versionById(v.slug, id)));
    for (const version of served) if (version) versions.push(version);
    return {
      ...shape(v, versions, channels),
      repository: repository(v.repository),
      versionsTotal: page.versionsTotal ?? versions.length,
      gitRepo: page.gitRepo ?? null,
    };
  };
  // Across workspaces the caller already runs several teams at once. An older
  // plane or oversized row must not multiply that fan-out by the app count.
  if (!options.aggregate) return Promise.all(owned.map(read));
  const rows: DeploymentRow[] = [];
  for (const app of owned) rows.push(await read(app));
  return rows;
}

/**
 * ONE of this team's own deployments by slug, or null when the vertical is not among
 * them. The ownership question is answered from the tenant-filtered vertical list alone;
 * versions and channels are read for the match only, so a route that wants a single
 * publisher's record does not hydrate every vertical the team owns to find it (#1459).
 */
export async function ownedDeploymentFromCp(
  cp: TenantNarrowedControlPlane,
  slug: string,
): Promise<Deployment | null> {
  const v = (await cp.listVerticals()).find((v) => v.slug === slug);
  if (!v) return null;
  const [versions, channels] = await Promise.all([cp.listVersions(slug), cp.listChannels(slug)]);
  return shape(v, versions, channels);
}

/** A slug that is not the caller's own deployment reads as not-found, not a leak. */
const notOwned = (slug: string): Error => substratError('not_found', `vertical '${slug}' is not one of your deployments`);

/**
 * The ownership gate alone — for a route that acts on a slug and reads nothing off the
 * deployment record. The tenant-filtered vertical list answers it; hydrating every
 * version of every vertical the team owns to reach the same boolean is what these
 * routes used to do (#1459 fixed one of them). Throws `not_found` for a slug that is not
 * theirs, and hands back the vertical row for the caller that wants a fact off it (`listed`).
 */
export async function assertOwnedFromCp(
  cp: TenantNarrowedControlPlane,
  slug: string,
): Promise<Awaited<ReturnType<TenantNarrowedControlPlane['listVerticals']>>[number]> {
  const mine = (await cp.listVerticals()).find((v) => v.slug === slug);
  if (!mine) throw notOwned(slug);
  return mine;
}

/**
 * The row of the team's own vertical a BARE name (`helpdesk`) refers to. The registry keys a
 * vertical by `<tenantSlug>/<name>`, and the control plane resolves a bare name to that id
 * from the tenant header, but one-click setup stores only the bare name on a repo's link, so
 * a gate that compares it with the registry id refuses every vertical the team owns. Matched
 * on the name after the tenant prefix, inside the list already narrowed to this tenant.
 */
export function ownedByBareName<V extends { slug: string }>(owned: readonly V[], name: string): V | undefined {
  return owned.find((v) => v.slug === name || v.slug.slice(v.slug.indexOf('/') + 1) === name);
}

/** `assertOwnedFromCp` for a bare name, as a repo link stores it. */
export async function assertOwnedBareFromCp(
  cp: TenantNarrowedControlPlane,
  name: string,
): Promise<Awaited<ReturnType<TenantNarrowedControlPlane['listVerticals']>>[number]> {
  const mine = ownedByBareName(await cp.listVerticals(), name);
  if (!mine) throw notOwned(name);
  return mine;
}

/** `ownedDeploymentFromCp`, for a route that must refuse an unowned slug rather than read null. */
export async function ownedDeploymentOrThrow(cp: TenantNarrowedControlPlane, slug: string): Promise<Deployment> {
  const deployment = await ownedDeploymentFromCp(cp, slug);
  if (!deployment) throw notOwned(slug);
  return deployment;
}

/**
 * ONE vertical's deployment record (versions + channels) by slug — for the per-app
 * Deployments tab. Unlike the tenant-level lists above, this is keyed by the app's own
 * vertical (which may be a platform vertical the tenant doesn't "own"), so the app can
 * show which version it runs (the `prod` channel) and what else exists in the registry.
 */
export async function verticalDeploymentFromCp(cp: TenantNarrowedControlPlane, slug: string): Promise<Deployment> {
  return shape({ slug, name: slug, source: 'builtin', ownerTenant: null }, await cp.listVersions(slug), await cp.listChannels(slug));
}

/** A `Deployment` whose `versions` is ONE keyset page (newest first); `nextCursor` walks older. */
export interface DeploymentPage extends Deployment {
  nextCursor: string | null;
}

/**
 * Shape ONE page of raw versions, newest-first, keyset on the ULID id (#458-shape).
 * `raws` arrives `order:'desc'` with ONE extra row over `limit` when the fetch could
 * overfetch, so the last DISPLAYED row still has its predecessor in hand for the
 * `schemaChange` digest comparison (in desc order a row's predecessor is the next
 * row). `tailCursor` covers the max-size page that could not overfetch: the source's
 * own nextCursor (its last row's schemaChange then reads false — predecessor unknown).
 */
export function shapeVersionsPage(
  raws: RawVersion[],
  limit: number,
  tailCursor: string | null,
): { versions: DeploymentVersion[]; nextCursor: string | null } {
  const display = raws.slice(0, limit);
  const versions = display.map((r, i) => {
    const prev = raws[i + 1];
    return {
      id: r.id,
      version: r.version,
      admission: r.admission,
      admissionNote: r.admissionNote ?? null,
      deploymentRef: r.deploymentRef ?? null,
      schemaChange:
        prev !== undefined && r.migrationDigest !== undefined && r.migrationDigest !== prev.migrationDigest,
      origin: r.origin ?? null,
      retiresAt: r.retiresAt ?? null,
      createdAt: r.createdAt ?? '',
    };
  });
  const last = display[display.length - 1];
  const nextCursor = raws.length > limit ? last!.id : display.length === limit ? tailCursor : null;
  return { versions, nextCursor };
}

/** The overfetch size for a versions page: one extra row for `schemaChange`, capped at the CP max. */
const versionsFetchLimit = (limit: number): number => Math.min(limit + 1, LIST_PAGE_MAX);

/**
 * ONE vertical's deployment record with a PAGED versions list (the per-app
 * Deployments tab, `GET /api/teams/:teamId/apps/:scopeId/deployments`): newest first, `limit`
 * rows, `cursor` walking older. Channels stay complete — there are ~3.
 */
export async function verticalDeploymentPageFromCp(
  cp: TenantNarrowedControlPlane,
  slug: string,
  page: { limit: number; cursor?: string },
): Promise<DeploymentPage> {
  const fetchLimit = versionsFetchLimit(page.limit);
  const [res, channels] = await Promise.all([
    cp.listVersionsPage(slug, { limit: fetchLimit, cursor: page.cursor, order: 'desc' }),
    cp.listChannels(slug),
  ]);
  const { versions, nextCursor } = shapeVersionsPage(res.entries, page.limit, res.nextCursor);
  return { ...shape({ slug, name: slug, source: 'builtin', ownerTenant: null }, [], channels), versions, nextCursor };
}

/**
 * The (running, update) version pair every per-app tab reasons about (#1236):
 * "running" is the router's truth — the bound version, else the prod head for an
 * unpinned (static-binding) scope — and an update is offered iff prod points
 * somewhere other than the version the scope EFFECTIVELY runs. Comparing prod to
 * a null pin would offer the head as its own update; this helper keeps that bug
 * fixed in one place instead of three route bodies. `updateApp` in provision.ts
 * stays deliberately outside it: an update PINS the scope, so its null-pin
 * semantics differ, and folding it in would change a mutation's behavior.
 */
export function versionPair(
  deployment: Deployment,
  boundVersionId: string | null,
): {
  runningId: string | null;
  runningLabel: string | null;
  updateId: string | null;
  updateLabel: string | null;
} {
  const prod = deployment.channels.find((ch) => ch.channel === 'prod');
  const runningId = boundVersionId ?? prod?.versionId ?? null;
  const updateId = prod && prod.versionId !== runningId ? prod.versionId : null;
  const labelOf = (id: string | null): string | null =>
    id === null ? null : (deployment.versions.find((v) => v.id === id)?.version ?? null);
  return { runningId, runningLabel: labelOf(runningId), updateId, updateLabel: labelOf(updateId) };
}
