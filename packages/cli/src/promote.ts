/**
 * `substrat promote <slug> --version <id>` — a builder points its ONE channel (`prod`,
 * the serving pointer) at a version. Prod is self-serve while the vertical is PRIVATE
 * (builder-plane.md §4-revised; a listed vertical's prod is a staff decision again — the
 * control plane refuses it). `dev`/`staging` were retired (#509): a non-prod environment
 * is a scope with data — a preview (`substrat preview create`) — not a second pointer.
 * The slug is BARE — the control plane forms `<tenantSlug>/<slug>` from the caller's tenant
 * (§5), so a builder never types their own prefix. Only admitted versions promote; a changed
 * digest is refused without acknowledgement (the two checkpoints), surfaced as a 4xx here —
 * re-run with `--ack-permissions` / `--ack-migrations` after reading the two diffs it prints.
 *
 * #1705 PR 3: a promote that drops or re-versions an exported event an installed app imports
 * is refused too (409), and the refusal lists the apps it would break: the caller's own tenant's
 * by name, any other tenant only as a count. `--ack-export-break` passes it once that is read.
 *
 * #2333: an acknowledgement answers ONE review — the diffs printed against the version prod served
 * when they were read. Every refusal that prints them also prints the `--review` token they were
 * read with, and the control plane refuses a token whose base or stored rows have moved since
 * (and a consumed permission or migration acknowledgement sent without one), so a person
 * never acknowledges a diff they were not shown.
 *
 * K-79: a version that changes the database is released after the platform has copied the data it
 * migrates. A copy that fails refuses the promote with nothing changed; `--without-copy` releases it
 * without one, and is recorded with the acknowledgements.
 *
 * K-79 (amended): an install whose script serves a copy marked as carried away gets no copy, and the
 * promote is refused until a person names each such install (`--copy-skipped <id,…>`). The refusal
 * lists them, and prints that command for a person to run; nothing here ever adds the flag itself,
 * and the control plane takes it only from a person's sign-in, never from a push token.
 */
import {
  connectorNote,
  delegationNote,
  issuerScopeNote,
  offerNote,
  scopeTypeNote,
  scopeTypesRunning,
  diffRegistries,
  grantShapeHolderNotes,
  RESERVED_KEY_MARK,
  reservationNote,
  roleHolderNote,
  isPrePromoteCopyRefusal,
  prePromoteCopySkipsIn,
  prePromoteNoCopyIn,
  promoteReviewReasonIn,
  clipReviewText,
  discardTally,
  reviewLine,
  reviewSql,
  reviewText,
  storeClassNotes,
  unitemisedRegistryChanges,
  type ExportBreak,
  type MigrationDiff,
  type MigrationEntry,
  type PermissionRegistry,
  type StoreClassDiff,
} from '@substrat-run/contracts';
import {
  ControlPlaneError,
  type ExportBreaks,
  type MintedStore,
  type PromoteAcknowledge,
  type PromoteResult,
  type PromoteReviewBinding,
} from '@substrat-run/control-plane-client';
import type { AckFlag } from './promote-review.js';
import { planeFor, viaPlane, walkAll } from './plane.js';
import { failureMessage, readProblem, readRefused } from './problem.js';

// A tool reads the review as data itself. Do not fetch a second, possibly different
// review just to render the terminal explanation first.
export class PromotionWaiting extends Error {
  constructor(
    message: string,
    readonly needs: AckFlag[],
    readonly exportBreaks?: ExportBreaks | null,
    readonly exportBreakCounts?: { eventTypes: number; apps: number },
  ) {
    super(message);
  }
}

export interface PromoteOptions {
  structuredReview?: boolean;
  controlPlaneUrl: string;
  header: Record<string, string>;
  slug: string;
  channel: string;
  versionId: string;
  acknowledge?: PromoteAcknowledge;
  /** K-65: when this promote releases a listed app's new major, when the major it supersedes ends. */
  earlierMajorEndsAt?: string;
  /** K-65 (#3539): release the version into this earlier major of a listed app, on its own script. */
  earlierMajor?: number;
}

/** How a review binding is written on the command line: `<base>:<digest>`, `-` for no base. */
export function reviewToken(review: PromoteReviewBinding): string {
  return `${review.base ?? '-'}:${review.digest}`;
}

/** `reviewToken` read back, or null when it is not one. The digest is hex, so the last `:` splits it. */
export function parseReviewToken(token: string): PromoteReviewBinding | null {
  const at = token.lastIndexOf(':');
  const base = token.slice(0, at);
  const digest = token.slice(at + 1);
  if (at <= 0 || !/^[0-9a-f]{64}$/.test(digest)) return null;
  return { base: base === '-' ? null : base, digest };
}

/** The listing a refused (or acknowledged) export break carries, one line per affected app. */
export function exportBreakLines(b: ExportBreaks): string[] {
  const lines = b.affected.map(
    (r) =>
      `  ${r.vertical} (scope ${r.scopeId}) imports ${r.type} v${r.schemaVersion} — ` +
      (r.incoming === null ? 'this version no longer exports it' : `this version exports v${r.incoming}`),
  );
  if (b.otherTenants) lines.push(`  …and apps in ${b.otherTenants} other tenant(s)`);
  return lines;
}

/** The listing a refusal prints, and how to answer it once it has been read. */
export function exportBreakListing(b: ExportBreaks): string {
  return `\n${exportBreakLines(b).join('\n')}\n(re-run with --ack-export-break once read)`;
}

export type { ExportBreaks, MintedStore, PromoteResult };

export async function promote(opts: PromoteOptions): Promise<PromoteResult> {
  // `advisory`: a promote is one of the three commands that nudge a stale CLI, off every
  // answer — success or refusal — before it is read.
  const client = planeFor(opts.controlPlaneUrl, opts.header, { advisory: true });
  try {
    // The refusal is passed through as it is: it needs a second round-trip to explain, which a
    // synchronous mapper cannot make.
    return await viaPlane(
      () => client.promoteChannel(opts.slug, opts.channel, opts.versionId, opts.acknowledge,
        opts.earlierMajorEndsAt || opts.earlierMajor !== undefined
          ? {
              ...(opts.earlierMajorEndsAt ? { earlierMajorEndsAt: opts.earlierMajorEndsAt } : {}),
              ...(opts.earlierMajor !== undefined ? { earlierMajor: opts.earlierMajor } : {}),
            }
          : undefined).catch(async (e: unknown) => {
            throw e instanceof ControlPlaneError && answerLost(e) ? new Error(await lostAnswer(opts, e), { cause: e.cause ?? e }) : e;
          }),
      (e) => e,
    );
  } catch (e) {
    if (!(e instanceof ControlPlaneError)) throw e;
    const body = e.body ?? '';
    // A refused promote is exactly where the problem document earns its keep: the two
    // checkpoints answer 4xx with the digests that need acknowledging (#971) — and, since
    // #1677, with the two diffs those digests stand for, so `--ack-*` is an informed answer.
    // An export-break refusal (#1705 PR 3) carries its own listing of the apps it breaks.
    let parsed: { entitlementRename?: unknown; exportBreaks?: ExportBreaks | null; exportBreaksUnavailable?: string; installsNotMoved?: { scopeId: string; reason: string }[] } = {};
    try {
      parsed = JSON.parse(body) as typeof parsed;
    } catch {
      // Not JSON: the failure message below carries the body as it is.
    }
    const listing = parsed.exportBreaks
      ? exportBreakListing(parsed.exportBreaks)
      : parsed.exportBreaksUnavailable
        ? `\n  (${parsed.exportBreaksUnavailable}; re-run with --ack-export-break to promote anyway)`
        : '';
    // A refusal after the serve (a stranded export break) also names the installs it left behind for a
    // marked copy: said as a live promote says them, under the refusal's own sentence.
    const notMovedText = Array.isArray(parsed.installsNotMoved) ? parsed.installsNotMoved.map((s) => `\n${notMovedLine(s)}`).join('') : '';
    const message = failureMessage('promote failed', e.status, body) + notMovedText;
    // K-79 (amended): the installs it would take no copy of, every one, and the command a PERSON runs
    // once they have read them. Said the same way to `push --promote` (a red failure, never `waiting`
    // with a flag a script could append): no automatic run may acknowledge it.
    // K-79 (amended): installs that get no copy at all (a listed app's, an earlier major's, a platform
    // app's past the copy cap), in counts, and the same promote naming both, for a person to run.
    const none = prePromoteNoCopyIn(body);
    if (none) {
      const acknowledge = opts.acknowledge?.review ? opts.acknowledge : { ...opts.acknowledge, review: await currentBinding(opts) };
      if (!acknowledge.review) throw new Error(`${message}\nThe current review could not be read. Promote again to read it.`);
      throw new Error(
        `${message}\n\na person who has read this may release it without those copies, from their own sign-in:\n  ` +
          withoutCopyCommand({ ...opts, acknowledge }, undefined, none),
      );
    }
    const skips = prePromoteCopySkipsIn(body);
    if (skips) {
      const acknowledge = opts.acknowledge?.review ? opts.acknowledge : { ...opts.acknowledge, review: await currentBinding(opts) };
      if (!acknowledge.review) throw new Error(`${message}\n${copySkipLines(skips).join('\n')}\nThe current review could not be read. Promote again to read it.`);
      throw new Error(
        `${message}\n${copySkipLines(skips).join('\n')}\n\n` +
          `a person who has read this may release it without those copies, from their own sign-in:\n  ${withoutCopyCommand({ ...opts, acknowledge }, skips.map((x) => x.scopeId))}`,
      );
    }
    const needsReview = message.includes(NEEDS_ACK) || promoteReviewReasonIn(parsed) !== undefined;
    const refused = {
      permission: message.includes('changes the permission surface'),
      migration: message.includes('changes migrations'),
    };
    if (opts.structuredReview && e.status >= 400 && e.status < 500) {
      const needs: AckFlag[] = [];
      if (needsReview && refused.permission) needs.push('--ack-permissions');
      if (needsReview && refused.migration) needs.push('--ack-migrations');
      // If the host discovers a break during binding, the post-serve 409 has
      // only the bind gate's counts. No structured list or reason accompanies it.
      const stranded = e.status === 409 && message.includes('promoted and served, but an app still on its own version') &&
        message.includes('Promote again with the export-break acknowledgement');
      const counts = stranded && !listing
        ? /(\d+) exported event type\(s\) that (\d+) installed app\(s\)/.exec(message)
        : null;
      if (listing || stranded) needs.push('--ack-export-break');
      if (parsed.entitlementRename) needs.push('--ack-entitlement-change');
      if (isPrePromoteCopyRefusal(body)) needs.push('--without-copy');
      if (needsReview || needs.length) {
        throw new PromotionWaiting(message, needs, parsed.exportBreaks,
          counts ? { eventTypes: Number(counts[1]), apps: Number(counts[2]) } : undefined);
      }
    }
    if (isPrePromoteCopyRefusal(body)) {
      let acknowledge = opts.acknowledge;
      if (!acknowledge?.review) {
        const binding = await currentBinding(opts);
        if (!binding) throw new Error(`${message}\nThe current review could not be read. Retry the promotion with a copy.`);
        // Prod may have moved after the refusal. Only the waiver answers this new
        // binding. Let the gate ask again for any changes the person has not reviewed.
        acknowledge = { review: binding };
      }
      throw new Error(`${message}\n\nto release it without a copy:\n  ${withoutCopyCommand({ ...opts, acknowledge })}`);
    }
    // A review that moved under the acknowledgement, or an acknowledgement sent with none
    // (#2333), is answered like a digest refusal: by the diffs as they stand now, and their token.
    if (!needsReview) {
      // An export break alone waits on a person too; anything else is a failure, said as it is.
      throw new Error(listing ? `${message}${listing}\n\n${waitingLine(opts.slug)}` : message);
    }
    const lines = await explainRefusal(opts, refused);
    throw new Error(`${message}${listing}\n\n${lines.join('\n')}\n\n${waitingLine(opts.slug)}`);
  }
}

/** The review a waiver answers, read as prod stands now; undefined when it cannot be read (a waiver without one is refused). */
async function currentBinding(opts: PromoteOptions): Promise<PromoteReviewBinding | undefined> {
  const client = planeFor(opts.controlPlaneUrl, opts.header);
  try {
    const channels = await walkAll((page) => client.listChannels(opts.slug, page));
    const base = channels.find((ch) => ch.channel === opts.channel)?.versionId ?? null;
    return (await client.getVersionMigrations(opts.slug, opts.versionId, base)).review;
  } catch {
    return undefined;
  }
}

/** Each install a refused promote would take no safety copy of, and why (K-79). */
export function copySkipLines(skips: readonly { scopeId: string; reason: string }[]): string[] {
  return skips.map((skip) => `  no safety copy of install ${idOf(skip.scopeId)}: ${reviewLine(skip.reason)}`);
}

/**
 * The promote that was refused for want of a safety copy (K-79), with what it acknowledged: without
 * the copy (`--without-copy`), or, given the installs a refusal named, without theirs (`--copy-skipped`).
 */
export function withoutCopyCommand(
  opts: Pick<PromoteOptions, 'slug' | 'versionId' | 'acknowledge' | 'earlierMajor'>,
  copySkipped?: readonly string[],
  noCopy?: { installs: number; teams: number },
): string {
  const ack = opts.acknowledge;
  // What the refusal asks for, and otherwise what the person already gave for the other refusal, so a
  // release that meets both is not sent back and forth.
  const skips = copySkipped ?? ack?.copySkipped;
  const counts = noCopy ?? ack?.noCopy;
  return [
    `substrat promote ${idOf(opts.slug)} --version ${idOf(opts.versionId)}`,
    ...(ack?.permissionChange ? ['--ack-permissions'] : []),
    ...(ack?.migrationChange ? ['--ack-migrations'] : []),
    ...(ack?.exportBreak ? ['--ack-export-break'] : []),
    ...(ack?.entitlementChange ? ['--ack-entitlement-change'] : []),
    ...(ack?.review ? [`--review ${idOf(reviewToken(ack.review))}`] : []),
    ...(opts.earlierMajor !== undefined ? [`--earlier-major ${opts.earlierMajor}`] : []),
    ...(ack?.withoutCopy || (!copySkipped && !noCopy) ? ['--without-copy'] : []),
    ...(skips ? [`--copy-skipped ${skips.map(idOf).join(',')}`] : []),
    ...(counts ? [`--no-copy ${counts.installs}:${counts.teams}`] : []),
  ].join(' ');
}

const leftOutWords = (leftOut: string[] | 'not known' | undefined): string =>
  leftOut === 'not known' ? '. It does not say which indexes, triggers and views the app has, so a restore puts none back'
  : leftOut?.length ? `. A restore of it does not put back: ${leftOut.join(', ')}`
  : '';

/**
 * The first adapter whose suspended or archived scope waits for its migration. A version does not record the one
 * it was built with, so the line names it and claims nothing of this app.
 */
const HELD_WAITS_SINCE = '0.308.0';

/** What a promote says of the copies it took, and of each install it took none of, one line each (K-79). */
export function safetyCopyLines(result: Pick<PromoteResult, 'safetyCopies' | 'safetyCopiesSkipped' | 'installsNotMoved' | 'noCopyTaken' | 'otherTeamsCopied' | 'heldInstalls'>): string[] {
  const taken = (result.safetyCopies ?? []).map((copy) => {
    const until = `kept until ${copy.expiresAt.slice(0, 10)}`;
    return copy.kind === 'backup'
      ? `  copied install ${copy.scopeId} before the release: backup ${copy.capturedAt}, ${until}${leftOutWords(copy.leftOut)}`
      : `  copied install ${copy.scopeId} before the release: snapshot ${copy.snapshotScopeId}, ${until}`;
  });
  const unmoved = new Set((result.installsNotMoved ?? []).map((skip) => skip.scopeId));
  const skipped = (result.safetyCopiesSkipped ?? []).map((skip) =>
    `  did NOT copy install ${skip.scopeId} before the release: ${skip.reason}. ` +
    (unmoved.has(skip.scopeId) ? 'It was not moved onto the new version either, so the migration has not run on it' : 'The migration runs on it without a copy'),
  );
  const none = result.noCopyTaken
    ? [`  took NO safety copy of ${result.noCopyTaken.installs} install(s) in ${result.noCopyTaken.teams} team(s), as acknowledged. The migration runs on them without one`]
    : [];
  const others = result.otherTeamsCopied
    ? [`  copied ${result.otherTeamsCopied.installs} install(s) in ${result.otherTeamsCopied.teams} other team(s) before the release`]
    : [];
  const { suspended = 0, archived = 0, otherTeams = 0 } = result.heldInstalls ?? {};
  const all = suspended + archived + otherTeams;
  const own = [...(suspended > 0 ? [`${suspended} suspended`] : []), ...(archived > 0 ? [`${archived} archived`] : [])].join(', ');
  const split = otherTeams === 0 ? own : `${own ? `${own}, ` : ''}${otherTeams} in other teams`;
  const held = all > 0
    ? [
        `  ${all === 1 ? '1 install is' : `${all} installs are`} suspended or archived and ${all === 1 ? 'was' : 'were'} not copied by this release (${split}). ` +
          `${all === 1 ? 'It is' : 'Each is'} copied before it is made active again. If the app is built with @substrat-run/adapter-cloudflare older than ` +
          `${HELD_WAITS_SINCE}, it may be migrated before that, without a copy`,
      ]
    : [];
  return [...taken, ...others, ...skipped, ...none, ...held, ...(result.installsNotMoved ?? []).map(notMovedLine)];
}

/**
 * The one line `push --json` prints. `installsNotMoved` is there only when a live promote left some
 * install behind, so a script reading stdout that never met one sees the shape it always did.
 */
export function pushResultBody(
  outcome: 'live' | 'waiting' | 'failed',
  version: string | null,
  needs: string[],
  review: unknown,
  installsNotMoved: { scopeId: string; reason: string }[] = [],
): string {
  return JSON.stringify({ outcome, version, needs, review, ...(installsNotMoved.length > 0 ? { installsNotMoved } : {}) });
}

/** One install a promote did not move onto the new version, in the words a live promote and a refused one share. */
function notMovedLine(skip: { scopeId: string; reason: string }): string {
  return `  did NOT move install ${skip.scopeId} onto the new version: ${skip.reason}. The release is live, and the installs that could move did. It keeps running on the version it had, and shows that emptied copy until it is fixed. Platform staff see it on an ops row (promote.serve, adopt-skipped); a later promote moves it once its script serves where its data is`;
}

/**
 * A promote nobody answered: the connection went, or what came back is not the control plane's own
 * (a killed request). Its own answer is a problem document, which has a title even when it names no
 * code (`about:blank`, as its 502s are), and says what to do next itself.
 */
const answerLost = (e: ControlPlaneError): boolean => {
  if (e.status === 0) return true;
  const { code, title } = readProblem(e.body ?? '');
  return e.status >= 500 && code === undefined && title === undefined;
};

/**
 * What to say of a promote whose answer was lost (K-79). It may have died while it copied the data,
 * with nothing released, or after the release. So prod is read, and only what it says is said. The
 * likeliest cause of the first is an app too large to copy in one request, which no refusal names.
 */
async function lostAnswer(opts: PromoteOptions, e: ControlPlaneError): Promise<string> {
  const cause = e.cause instanceof Error ? e.cause.message : e.message;
  const lost = e.status === 0 ? `promote: no answer from the control plane (${cause})` : failureMessage('promote failed', e.status, e.body ?? '');
  // K-65: a release into an earlier major never moves the channel, so the channel cannot answer for it.
  if (opts.earlierMajor !== undefined) {
    return `${lost}\nwhether this version was released into major ${opts.earlierMajor} is not known: such a release leaves ${opts.channel} as it is, so ${opts.channel} does not show it.`;
  }
  const check = `substrat versions ${idOf(opts.slug)}`;
  const channels = await walkAll((page) => planeFor(opts.controlPlaneUrl, opts.header).listChannels(opts.slug, page)).catch(() => null);
  const now = channels?.find((c) => c.channel === opts.channel);
  const pointer = channels === null
    ? `${opts.channel} could not be read.`
    : `${opts.channel} names ${now ? idOf(now.versionId) : 'no version'}.`;
  const serving = now?.servingVersionId && now.servingVersionId !== now.versionId
    ? ` Currently serving ${idOf(now.servingVersionId)}.`
    : '';
  return `${lost}\nThe outcome of this request is unknown. ${pointer}${serving}\nCheck again with:\n  ${check}`;
}

/**
 * The last line of a refusal that waits on a person (#3194). Most promotes run in CI after a
 * merge, where the refusal reads like a broken job and the `--review` token sits in a log. This
 * says what it is, and where the person answers it: the Substrat pane in Claude, which reads the
 * same review with `--review-only`, or that command in a terminal. The `--ack-*` line above it
 * still works for anyone who acknowledges by hand.
 */
export function waitingLine(slug: string): string {
  return `waiting for a person, not broken: approve it in the Substrat pane (/substrat in Claude), or read it with \`substrat promote ${idOf(slug)} --review-only\``;
}

/** What both digest refusals say (`… — acknowledge it explicitly to promote`). Case matters:
 *  the export-break refusal says "Acknowledge it explicitly (exportBreak)", and it is answered
 *  by its own listing, not by the digest diffs. */
const NEEDS_ACK = 'acknowledge it explicitly';

/**
 * The permission and migration diffs a refused promote stands for (#1677), as printable
 * lines: the version `prod` serves against the one being promoted, read over the same owner
 * routes the dashboard's dialog reads. Never throws — the refusal is the answer, and a diff
 * that could not be read is said so in a line rather than put in its place.
 */
export async function explainRefusal(
  opts: PromoteOptions,
  refused: { permission: boolean; migration: boolean },
): Promise<string[]> {
  const client = planeFor(opts.controlPlaneUrl, opts.header);
  let serving: string | undefined;
  try {
    const channels = await walkAll((page) => client.listChannels(opts.slug, page));
    // The channel's `versionId`, as the gate compares — not `servingVersionId`, which only
    // differs after a failed in-place serve (#1661 follows that one for reconcile).
    serving = channels.find((c) => c.channel === opts.channel)?.versionId;
  } catch (e) {
    return [`(the diffs could not be read: ${e instanceof Error ? e.message : String(e)})`];
  }
  if (!serving) return ['(nothing serves this channel yet, so there is nothing to diff against)'];
  return explainAgainst(opts, serving, refused, `${opts.channel} serves ${idOf(serving)}; promoting ${idOf(opts.versionId)}.`);
}

/**
 * The permission and migration diffs of `opts.versionId` over `serving`, as `explainRefusal` prints
 * them, with the `--review` token the migrations read answered beside them. #3638: an environment's
 * serve prints these against the version THAT environment serves, which is not prod's.
 */
export async function explainAgainst(
  opts: { controlPlaneUrl: string; header: Record<string, string>; slug: string; versionId: string },
  serving: string,
  refused: { permission: boolean; migration: boolean },
  heading: string,
): Promise<string[]> {
  const client = planeFor(opts.controlPlaneUrl, opts.header);
  const get = <T>(read: () => Promise<T>): Promise<T> => viaPlane(read, readRefused);
  try {
    const registry = (id: string) =>
      get(() => client.getVersionRegistry<PermissionRegistry>(opts.slug, id)).then((r) => r.registry);
    const [from, to, read] = await Promise.all([
      registry(serving),
      registry(opts.versionId),
      get(() => client.getVersionMigrations<MigrationDiff>(opts.slug, opts.versionId, serving)),
    ]);
    // The token is the one the migrations read answered beside the diff printed here, never one
    // put together from separate reads: the two must describe the same review.
    const token = read.review ? reviewToken(read.review) : null;
    // A refusal names the first checkpoint it met; the read says which of the two moved.
    const moved = {
      permission: refused.permission || read.needs?.permissionChange === true,
      migration: refused.migration || read.needs?.migrationChange === true,
    };
    return [
      heading,
      '',
      'permission changes:',
      ...formatRegistryDiff(from, to, moved.permission).map((l) => `  ${l}`),
      '',
      'migration changes:',
      ...formatMigrationDiff(read.migrations, moved.migration, to?.scopeTypes).map((l) => `  ${l}`),
      ...formatStoreClasses(read.classes, read.migrations, moved.migration).map((l) => `  ${l}`),
      '',
      token === null
        ? '(this control plane hands out no review token, so --review cannot be given)'
        : `to acknowledge exactly what is shown above, re-run with the --ack-* flags it needs and --review ${idOf(token)}`,
    ];
  } catch (e) {
    return [`(the diffs could not be read: ${e instanceof Error ? e.message : String(e)})`];
  }
}

/**
 * A permission-registry diff, one line per change — the dashboard's own `diffRegistries`
 * (contracts), rendered for a terminal. `null` on a side is a version that kept none.
 *
 * The digest hashes the whole registry and the diff itemises keys, roles and grant shapes, so
 * a field it does not itemise (exports, imports, which module declares a key) is NAMED rather
 * than dropped. `digestMoved` is whether the gate refused on the permission digest: then
 * "none" is never the answer, because the gate has just said there is a change.
 */
export function formatRegistryDiff(from: PermissionRegistry | null, to: PermissionRegistry | null, digestMoved: boolean): string[] {
  if (!from || !to) {
    return [`cannot compare: ${!from ? 'the serving' : 'the incoming'} version carries no permission registry`];
  }
  const diff = diffRegistries(from, to);
  const describe = (reg: PermissionRegistry, key: string) => reg.permissions.find((p) => p.key === key)?.description ?? '';
  const shape = (label: string, c: { added: string[]; removed: string[]; isNew: boolean; isGone: boolean }, name: string) =>
    `${label} ${name}${c.isNew ? ' (new)' : c.isGone ? ' (removed)' : ''}: ${[...c.added.map((k) => `+${k}`), ...c.removed.map((k) => `-${k}`)].join(' ')}`.trimEnd();
  const lines = [
    ...diff.addedKeys.map((k) => `+ ${k}  ${describe(to, k)}${diff.reservedAddedKeys.includes(k) ? `  (${RESERVED_KEY_MARK})` : ''}`),
    ...diff.changedKeys.map((k) => `~ ${k}  “${describe(from, k)}” → “${describe(to, k)}”`),
    ...diff.removedKeys.map((k) => `- ${k}  ${describe(from, k)}`),
    ...diff.reservationChanges.map((c) => `! ${reservationNote(c)}`),
    ...diff.roleChanges.flatMap((r) => {
      const held = roleHolderNote(r);
      return [shape('role', r, r.key), ...(held ? [`  ${held}`] : [])];
    }),
    ...diff.grantChanges.flatMap((g) => [
      shape('grant shape', g, g.entityType),
      ...grantShapeHolderNotes(g).map((n) => `  ${n}`),
    ]),
    // #3161: another app acting for the people here, by actor.
    ...diff.delegationChanges.map((c) => `${c.isGone ? '-' : c.isNew ? '+' : '~'} delegation ${delegationNote(c)}`),
    // App contracts §6: what an app a tenant binds for a contract may call and hold here.
    // The operation names are the pusher's text and the registry admits any string, so the line goes
    // through `reviewLine`: a control or newline in one prints as `<U+XXXX>`, never as itself.
    ...diff.offerChanges.map((c) => reviewLine(`${c.isGone ? '-' : c.isNew ? '+' : '~'} offer ${offerNote(c)}`)),
    // #2993 part 4: the declared scope types, one line per type that moved.
    ...diff.scopeTypeChanges.map((t) => `${t.isGone ? '-' : t.isNew ? '+' : '~'} ${scopeTypeNote(t)}`),
    ...diff.connectorChanges.map((c) => `${c.isGone ? '-' : c.isNew ? '+' : '~'} connector ${connectorNote(c)}`),
    // #3134 part 4: the issuer scopes the app's machine client asks its team auth-server for.
    ...diff.issuerScopeChanges.map((c) => `${c.change === 'added' ? '+' : '-'} issuer scope ${issuerScopeNote(c)}`),
  ];
  const unitemised = unitemisedRegistryChanges(from, to, diff);
  if (unitemised.length > 0) {
    lines.push(`changed, not itemised here: ${unitemised.join(', ')} — compare the two versions' registries`);
  }
  if (lines.length > 0) return lines;
  return digestMoved
    ? ["the permission digest changed, but the two stored registries read the same here — compare them in the repository"]
    : ['none'];
}

/**
 * Pusher-supplied text on one terminal line (#2322): every control, format and bidi character
 * made visible (`reviewText`), then quoted, which escapes the newlines and tabs it keeps. So no
 * reason, table name or id prints as a terminal command, a reordered word or a forged line.
 */
const quoted = (text: string): string => JSON.stringify(reviewText(text));

/** What an id may hold to print bare in the listing's one-line header. */
const PLAIN_ID = /^[A-Za-z0-9@/._~:+-]+$/;

/**
 * A module id or migration version on the listing's header line: bare when it is a plain id, as
 * every id the push boundary admits is, and `quoted` otherwise, so nothing in it can break the line.
 */
export const idOf = (text: string): string => (PLAIN_ID.test(text) ? text : quoted(text));

/**
 * A discard's reason as the listing shows it: quoted, and cut where the review cuts it
 * (`clipReviewText`: 280 characters or 6 lines), saying where the rest is. A terminal has no
 * expander, and the listing must stay readable down to the acknowledgement.
 */
function reasonOf(why: string): string {
  const { shown, clipped } = clipReviewText(why);
  return clipped ? `${JSON.stringify(shown)}… (cut; the whole reason is in the dashboard's promote dialog and the migration's source)` : quoted(why);
}

/**
 * What one migration declares it moves and discards (#2322), one line each under its id.
 * Every target and reason is the pusher's text, so each goes through `quoted`.
 */
function declarationLines(m: MigrationEntry): string[] {
  if (m.declarationsLeftOut) return ['    (declares moves or discards, left out: past the size bound of this answer; read them in the repository)'];
  return [
    ...Object.entries(m.discards ?? {}).map(([target, why]) => `    discards ${quoted(target)}: ${reasonOf(why)}`),
    ...Object.entries(m.moves ?? {}).map(([from, to]) => `    moves ${quoted(from)} → ${quoted(to)} (verified at apply)`),
  ];
}

/**
 * The migrations a promote adds, each with its SQL. `null` is a version whose manifest carries
 * none. `digestMoved` is whether the gate refused on the migration digest. `scopeTypes` (#2993
 * part 4) is the incoming version's declared types: each migration then names the types whose
 * scopes run it. Absent, a vertical declaring none, the listing is as it always was.
 */
export function formatMigrationDiff(
  diff: MigrationDiff | null,
  digestMoved: boolean,
  scopeTypes?: readonly { name: string; modules: readonly string[] }[],
): string[] {
  if (!diff) {
    return [
      `SQL not available for this version${digestMoved ? ' — the migration digest changed' : ''}: it was pushed by a CLI ` +
        'older than migrations in the manifest, or its migrations were over the size a manifest carries. Read them in the repository.',
    ];
  }
  // The id and the SQL are the pusher's text too. The header is one line, so the module and the
  // version print bare only when they are plain ids and are quoted otherwise (`idOf`): a newline
  // in either would forge another entry above the real one. The SQL is split into its lines after
  // `reviewSql`, so a control or bidi character in it prints as `<U+XXXX>`, not as itself.
  const typesOf = (moduleId: string) => {
    const running = scopeTypesRunning(scopeTypes, moduleId);
    return running === undefined ? '' : `  (scope type${running.length === 1 ? '' : 's'}: ${running.join(', ') || 'none'})`;
  };
  const entry = (mark: string, m: MigrationEntry) => [
    `${mark} ${idOf(m.moduleId)} ${idOf(m.version)}${typesOf(m.moduleId)}`,
    ...declarationLines(m),
    ...(m.sql === null ? ['    (SQL left out: past the size bound of this answer)'] : reviewSql(m.sql).split('\n').map((l) => `    ${l}`)),
  ];
  const discards = discardTally(diff);
  const lines = [
    ...(discards.count > 0
      ? [
          `! this promote deliberately discards data in ${discards.atLeast ? 'at least ' : ''}${discards.count} place${discards.count === 1 ? '' : 's'}; ` +
            "each reason is the migration author's own",
        ]
      : discards.atLeast
        ? ["! this list is cut, so it cannot show whether a migration left out of it discards data; read the rest in the repository"]
        : []),
    ...(diff.baseline === 'unavailable'
      ? ['(the serving version predates carried migrations, so every migration this version ships is listed)']
      : []),
    ...diff.changed.flatMap((m) =>
      entry(
        m.edited === 'declarations'
          ? '~ (declarations edited after shipping; a scope that already ran it is unaffected, one that has not is held to these)'
          : '~ (edited after shipping; a scope that already ran it will not run it again)',
        m,
      ),
    ),
    ...diff.added.flatMap((m) => entry('+', m)),
  ];
  if (diff.total === 0) {
    // Not "none": this is the SQL alone. What else moved the digest is `formatStoreClasses`'s to say.
    lines.push('no SQL migration added or edited');
  }
  if (diff.truncated) lines.push(`(${diff.added.length + diff.changed.length} of ${diff.total} shown; read the rest in the repository)`);
  return lines;
}

/**
 * The Durable Object classes a promote adds or removes, printed under the SQL. `digestMoved` is
 * whether the promote asks for the migration acknowledgement, so a change neither half shows is
 * said rather than read as nothing.
 */
export function formatStoreClasses(
  classes: StoreClassDiff | null | undefined,
  diff: Pick<MigrationDiff, 'total'> | null,
  digestMoved: boolean,
): string[] {
  const mark = { added: '+ ', removed: '- ', note: '' };
  return storeClassNotes(classes, digestMoved && diff?.total === 0).map((n) => `${mark[n.kind]}${n.text}`);
}
