/**
 * K-65 between majors (#3539 part 3): the rules behind an install's move from an earlier major of a
 * listed app to the newest one, the refusal of a bind that would name a version of another major,
 * and the notice each install is shown. Pure, so both the control plane and a test can hold them.
 *
 * An install of a listed app follows its publisher within its major (K-65). A new major is served
 * from a script of its own (#3539 part 2), and the installs of the earlier major stay on theirs.
 * An install moves to the new major only when its tenant chooses to, through the hop K-33 already
 * has: export from the script that holds its data, restore into the new major's script, then flip
 * the route. These rules are what the control plane judges before anything moves.
 */
import type { EarlierMajor } from '@substrat-run/contracts';
import { isDerivedMigrationVersion } from './migration-digest.js';
import { majorOf } from './release-within-major.js';

/** The `reason` a move between majors carries when the two majors' migrations cannot be judged compatible. */
export const MAJOR_MIGRATIONS_DIVERGE_REASON = 'major_migrations_diverge';

/** The `reason` a bind carries when it would name a version of another major than its script serves. */
export const CROSS_MAJOR_BIND_REASON = 'cross_major_bind';

/** A vertical's serving state, as the rules here read it: the newest major's script, and the earlier ones'. */
export interface MajorsServed {
  /** The newest major's serving script and the version it runs, with that version's label. */
  readonly current: { readonly ref: string; readonly versionId: string; readonly version: string } | null;
  /** Every earlier major still served, oldest first (`verticals.earlier_majors`). */
  readonly earlier: readonly EarlierMajor[];
}

/** Which major a serving script serves, and the version it runs: the current one, an earlier one, or none. */
export type ScriptMajor =
  | { readonly kind: 'current'; readonly major: number | null; readonly versionId: string }
  | { readonly kind: 'earlier'; readonly major: number; readonly versionId: string; readonly entry: EarlierMajor };

/**
 * The major `ref` serves, or `null` when it is none of the vertical's serving scripts (a scope on
 * per-version dispatch, or one pinned to a script the directory no longer names). The current
 * major's number is read from its version label, so a label that is not semver gives `null`.
 */
export function scriptMajorOf(ref: string | null | undefined, served: MajorsServed): ScriptMajor | null {
  if (!ref) return null;
  if (served.current && ref === served.current.ref) {
    return { kind: 'current', major: majorOf(served.current.version), versionId: served.current.versionId };
  }
  const entry = served.earlier.find((m) => m.ref === ref);
  return entry ? { kind: 'earlier', major: entry.major, versionId: entry.versionId, entry } : null;
}

/** One side of a move between majors: the version a script runs, and the migrations stored for it. */
export interface MajorSide {
  readonly major: number;
  readonly version: string;
  /** The version's stored migrations (`versionMigrations`), or `null` when none are stored to show. */
  readonly migrations: readonly { readonly moduleId: string; readonly version: string; readonly sql: string }[] | null;
}

/** How many divergent migrations a refusal names before it counts the rest. */
const NAMED = 5;

/**
 * Why a scope that ran `from`'s migrations cannot be moved onto a script that runs `to`'s, or `null`
 * when it can. Judged before anything moves, because the scope's journal travels with its data, and
 * the destination's next migration pass fails the scope closed on a journal it cannot trust (#2066)
 * — after the route has flipped, which is the one place the move must not fail.
 *
 * For every module both versions register, `from`'s authored migrations, in order, must be the
 * first of `to`'s, with the same SQL: the append-only rule `lint:migration-ledger` holds within a
 * lineage, applied across the two majors. `to` then applies only what follows them. A module that
 * only `from` registers is left behind: its journal rows and tables stay, and nothing runs them. A
 * migration the kernel derives from a declaration (`search/…`, `state/…`, `list/…`) is never compared,
 * as `migrationSetDigest` does not compare it. A side whose migrations are not stored cannot be
 * judged, and is refused: nothing else can say the move is safe.
 */
export function majorMigrationsRefusal(input: {
  readonly vertical: string;
  readonly from: MajorSide;
  readonly to: MajorSide;
}): string | null {
  const { vertical, from, to } = input;
  const subject = `moving an install of '${vertical}' from major ${from.major} (${from.version}) to major ${to.major} (${to.version})`;
  const missing = [from, to].filter((s) => s.migrations === null).map((s) => s.version);
  if (missing.length > 0) {
    return (
      `${subject} is refused: no migrations are stored for ${missing.join(' and ')} (pushed before they were carried, or ` +
      `over the push's caps), so whether its scopes can run the newer major's migrations cannot be judged. Nothing was moved.`
    );
  }
  const byModule = (ms: MajorSide['migrations']) => {
    const out = new Map<string, { version: string; sql: string }[]>();
    for (const m of ms ?? []) {
      if (isDerivedMigrationVersion(m.version)) continue;
      const list = out.get(m.moduleId) ?? [];
      list.push(m);
      out.set(m.moduleId, list);
    }
    return out;
  };
  const before = byModule(from.migrations);
  const after = byModule(to.migrations);
  const diverged: string[] = [];
  for (const [moduleId, applied] of before) {
    const next = after.get(moduleId);
    if (!next) continue;
    for (let i = 0; i < applied.length; i++) {
      const a = applied[i]!;
      const b = next[i];
      if (!b) {
        diverged.push(`${moduleId}@${a.version} is not in major ${to.major}`);
        break;
      }
      if (b.version !== a.version) {
        diverged.push(`${moduleId}@${a.version} is followed in major ${to.major} by ${moduleId}@${b.version} in its place`);
        break;
      }
      if (b.sql !== a.sql) {
        diverged.push(`${moduleId}@${a.version} has different SQL in major ${to.major}`);
        break;
      }
    }
  }
  if (diverged.length === 0) return null;
  const more = diverged.length > NAMED ? `; and ${diverged.length - NAMED} more` : '';
  return (
    `${subject} is refused: its scopes have applied migrations major ${to.major} does not continue from ` +
    `(${diverged.slice(0, NAMED).join('; ')}${more}). The newer major's next migration pass would fail the scope closed ` +
    `after its route had moved. A migration is never edited, removed or renumbered once shipped: the publisher releases a ` +
    `major whose migrations continue from the earlier one's. Nothing was moved.`
  );
}

/**
 * Why binding a scope pinned to `servingRef` to `target` is refused, or `null` (K-65, #3539 part 3).
 *
 * A scope on a serving script runs what that script runs, whatever version it is bound to: the bind
 * moves only its pointer. Within one major that pointer is the install's acknowledgement of what it
 * already runs. Bound to a version of ANOTHER major, it would name code the scope does not run, and
 * an Update would read as a move to the new major while the scope stayed on the old one. The move
 * between majors is its own act, which carries the data (`adopt-major`).
 *
 * Judged only for a vertical that serves more than one major, on a scope pinned to one of its
 * serving scripts, and only when both majors can be read. Everything else is not refused here.
 */
export function crossMajorBindRefusal(input: {
  readonly vertical: string;
  readonly scopeId: string;
  readonly servingRef: string | null | undefined;
  readonly served: MajorsServed;
  readonly target: { readonly versionId: string; readonly version: string };
}): string | null {
  const { vertical, scopeId, served, target } = input;
  if (served.earlier.length === 0) return null;
  const on = scriptMajorOf(input.servingRef, served);
  if (!on || on.major === null) return null;
  const targetMajor = majorOf(target.version);
  if (targetMajor === null || targetMajor === on.major) return null;
  return (
    `binding scope ${scopeId} of '${vertical}' to ${target.version} is refused: the scope is served by major ${on.major}'s ` +
    `script, so it would still run major ${on.major} while its version said major ${targetMajor} (K-65). A move to ` +
    `another major carries the scope's data onto that major's script: POST /tenants/:tenantId/scopes/:scopeId/adopt-major.`
  );
}

/** One version, as a notice names it. */
export interface NoticeVersion {
  readonly versionId: string;
  readonly version: string;
}

/**
 * What an install is told about its app's releases (K-65, #3539 part 3). Derived from the directory
 * on every read, never stored: a row per install per release is the directory growing with tenants
 * times time, which the target architecture refuses to deepen.
 */
export interface InstallReleaseNotice {
  /** What the install runs, and its major (`null` when the label is not semver). Null when nothing can be named. */
  readonly running: (NoticeVersion & { readonly major: number | null }) | null;
  /**
   * The update the install was given within the major its script serves (K-65): an install follows
   * its publisher within a major, so the update already runs for it, and this is it being told.
   * `from` is the version it ran before, `to` what it runs. `badge` is K-33's: `schema-change` when
   * the two versions' migration digests differ, else `code-only`. `at` is when the release landed
   * on the install's script, `null` when only the scope's own version pointer says it moved.
   *
   * Null when no release into the install's major has landed since the install was created, when
   * the version before it is in another major (a new major's first serve is not an update to the
   * installs born on it), and when a version it names could not be read.
   */
  readonly update: {
    readonly from: NoticeVersion;
    readonly to: NoticeVersion;
    readonly badge: 'code-only' | 'schema-change';
    readonly at: string | null;
  } | null;
  /**
   * A newer major, served beside the install's own, that the install moves to only by its tenant's
   * choice (`adopt-major`). `endsAt` is when the install's own major stops being served, as recorded
   * at the new major's release; what happens then is not decided (K-65). Null on the newest major.
   */
  readonly newerMajor: (NoticeVersion & { readonly major: number | null; readonly endsAt: string }) | null;
  /**
   * #3374 decision (c): the version the install runs stops being served at `retiresAt`, a date staff
   * set (at least 90 days out, never moved earlier) because it holds the withdrawal of the shared
   * credentials (K-58 step 7) back. Its publisher is shown the same date. What happens at the date is
   * not decided. Null when the version the install runs has none, or nothing can be named.
   */
  readonly retirement: (NoticeVersion & { readonly retiresAt: string }) | null;
}

/** A version as the notice reads it: its label and its migration digest. */
export interface NoticeVersionFacts {
  readonly version: string;
  readonly migrationDigest: string;
  /** #3374 (c): the version's retirement date, when staff set one. */
  readonly retiresAt?: string | null | undefined;
}

/** One move of the vertical's `prod` channel, as `listChannelHistory` answers it. */
export interface NoticeChannelMove {
  readonly versionId: string;
  readonly fromVersionId: string | null;
  readonly at: string;
}

/** The scope the notice is for, as the directory records it. */
export interface NoticeScope {
  readonly verticalVersionId?: string | null | undefined;
  readonly servingRef?: string | null | undefined;
  /** When the install was created: a release that landed before it was not an update to it. */
  readonly createdAt?: string | null | undefined;
}

const RELEASE = /^v?(\d+)\.(\d+)\.(\d+)/;

/**
 * Whether `label` is a strictly older release than `than` by major, minor and patch. False when either
 * label is not semver, since nothing then says which came first.
 */
function isOlderRelease(label: string, than: string): boolean {
  const a = RELEASE.exec(label.trim());
  const b = RELEASE.exec(than.trim());
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i++) {
    const d = Number(a[i]) - Number(b[i]);
    if (d !== 0) return d < 0;
  }
  return false;
}

/** The release that last landed on the install's script, before its major and the install's age are judged. */
function lastReleaseOf(
  on: ScriptMajor | null,
  history: readonly NoticeChannelMove[],
): { readonly fromVersionId: string; readonly at: string } | null {
  if (on?.kind === 'earlier') return on.entry.released ?? null;
  if (on?.kind === 'current') {
    // The newest major's script runs what `prod` was last served as; the move that put it there.
    const move = history.find((h) => h.versionId === on.versionId);
    return move?.fromVersionId && move.fromVersionId !== move.versionId ? { fromVersionId: move.fromVersionId, at: move.at } : null;
  }
  return null;
}

/**
 * Every version id the notice for one install may name, so the caller reads exactly those and no
 * more: the scope's pointer, what its script runs, the version before the last release onto that
 * script, and the newest major's.
 */
export function releaseNoticeVersionIds(input: {
  readonly scope: NoticeScope;
  readonly served: MajorsServed;
  readonly history?: readonly NoticeChannelMove[];
}): string[] {
  const on = scriptMajorOf(input.scope.servingRef, input.served);
  const ids = [
    input.scope.verticalVersionId,
    on?.versionId,
    lastReleaseOf(on, input.history ?? [])?.fromVersionId,
    input.served.current?.versionId,
  ];
  return [...new Set(ids.filter((id): id is string => Boolean(id)))];
}

/**
 * The notice for one install. `versions` holds the facts of every version named here that the
 * reader could find; a version it could not find is left out of the notice rather than guessed.
 * `history` is the vertical's `prod` channel moves, newest first; a page of the newest is enough,
 * since only the move onto what the newest major's script runs is read.
 */
export function installReleaseNoticeOf(input: {
  readonly scope: NoticeScope;
  readonly served: MajorsServed;
  readonly versions: ReadonlyMap<string, NoticeVersionFacts>;
  readonly history?: readonly NoticeChannelMove[];
}): InstallReleaseNotice {
  const { scope, served, versions } = input;
  const on = scriptMajorOf(scope.servingRef, served);
  const runningId = on ? on.versionId : (scope.verticalVersionId ?? null);
  const runningFacts = runningId ? versions.get(runningId) : undefined;
  const running = runningId && runningFacts
    ? { versionId: runningId, version: runningFacts.version, major: majorOf(runningFacts.version) }
    : null;

  const updateFrom = (fromId: string, at: string | null): InstallReleaseNotice['update'] => {
    const fromFacts = versions.get(fromId);
    if (!running || !runningFacts || !fromFacts || fromId === running.versionId) return null;
    if (majorOf(fromFacts.version) !== running.major) return null;
    // A move back to an older release (`prod` rolled back, or a pointer left ahead of its script)
    // is no update the install was given, and the notice must not word it as one.
    if (isOlderRelease(running.version, fromFacts.version)) return null;
    return {
      from: { versionId: fromId, version: fromFacts.version },
      to: { versionId: running.versionId, version: running.version },
      badge: fromFacts.migrationDigest === runningFacts.migrationDigest ? 'code-only' : 'schema-change',
      at,
    };
  };

  // The scope's pointer has not caught up with what its script runs: it ran the pointer's version.
  let update = scope.verticalVersionId ? updateFrom(scope.verticalVersionId, null) : null;
  if (!update) {
    const last = lastReleaseOf(on, input.history ?? []);
    const bornBefore = !scope.createdAt || !last || Date.parse(scope.createdAt) < Date.parse(last.at);
    if (last && bornBefore) update = updateFrom(last.fromVersionId, last.at);
  }

  let newerMajor: InstallReleaseNotice['newerMajor'] = null;
  const current = served.current;
  const currentFacts = current ? versions.get(current.versionId) : undefined;
  if (on?.kind === 'earlier' && current && currentFacts) {
    newerMajor = {
      versionId: current.versionId,
      version: currentFacts.version,
      major: majorOf(currentFacts.version),
      endsAt: on.entry.endsAt,
    };
  }
  const retirement = running && runningFacts?.retiresAt
    ? { versionId: running.versionId, version: running.version, retiresAt: runningFacts.retiresAt }
    : null;
  return { running, update, newerMajor, retirement };
}
