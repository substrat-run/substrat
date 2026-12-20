/**
 * The version 2 preflight (K-66, #3372): every page of one readiness walk (`wireReadinessReport`),
 * folded into one answer to "may the router be set to sign `substrat-wire/2` now?".
 *
 * A page answers for its own scripts only, so a page with no `version2` blocker says nothing about
 * the next one. This fold answers for the fleet, and it **fails closed**: it recommends activation
 * only when it holds a whole walk with nothing unknown in it. It holds for:
 *
 * - no page, or a page that could not be read (the caller passes `{ failed }` for it);
 * - a walk that does not start at the start of the fleet, skips or repeats a page, or stops before
 *   the end (`next` not null on the last page);
 * - a confirming walk that is unknown on any page, or not the same one on every page (a confirming
 *   walk ran while the pages were read, so the early pages judged against an older one);
 * - any `version2` blocker on any page: an entry that verifies version 1 only, a record that is
 *   unknown or unconfirmed, an unknown confirming walk;
 * - any script whose status is `unknown`, or that is not `confirmed: true`, even if a page leaves it
 *   off its blockers;
 * - a walk that read no script at all;
 * - any envelope refused in the cutover window outside the noise of a client that sent nothing, as
 *   the flip's gate reads it (an entry answers a version it does not read `version` or `malformed`,
 *   among others), or counts on a page that cannot show there was none: absent, unread, sampled or cut
 *   short. The records say what each entry reads; only the lines say what was sent and refused.
 *
 * Asked about the MCP line's caller row (`gate: 'mcpLineCaller'`, #4159), which a router built since
 * W9 names on every line delivery, it folds that gate's blockers instead, which hold every `version2` blocker and every entry
 * built before the amendment (K-66 amended, #4149). A page saved before the report listed them is a
 * page it could not read.
 *
 * It reads nothing, calls nothing and writes nothing: it judges the pages it is handed, which a person
 * fetched from `POST /wire-auth/readiness` (`pnpm wire-keys version2-preflight`). It does not switch
 * anything on. Its answer is as of the records, like the report's (`asOf`): read the pages right
 * after a confirming pass. Neither signer consults it: since W9 both sign only version 2, so its answer
 * is the person's evidence for deploying such a build.
 */
import type { WireReadinessReport } from './wire-readiness.js';

/** The two switches the fold answers for: the signers' version 2, and the MCP line's caller row (#4159). */
export type WirePreflightGate = 'version2' | 'mcpLineCaller';

/** A page the caller could not read: why, in its own words (never a credential). */
export interface WirePageFailure {
  readonly failed: string;
}

export type WireVersion2Preflight =
  | {
      readonly recommend: 'activate';
      /** When the confirming walk every page judged against began. */
      readonly confirmedAt: string;
      readonly pages: number;
      readonly scripts: number;
    }
  | { readonly recommend: 'hold'; readonly reasons: readonly string[] };

/** The fixed sentences, so every copy reads the same. */
export const WIRE_VERSION2_HOLDS = {
  noPages: 'no page of the readiness report was read',
  failed: 'a page of the readiness report could not be read',
  notFromStart: 'the first page does not start at the start of the fleet',
  notContiguous: 'a page does not start where the page before it ended: a page is missing, repeated or out of order',
  notToEnd: 'the last page does not reach the end of the fleet',
  confirmationUnknown: 'the last confirming walk is unknown',
  confirmationMoved: 'the pages judge against different confirming walks: one ran while they were read; read every page again',
  noScripts: 'the pages list no script',
  scriptUnknown: 'its record is unknown',
  scriptUnconfirmed: 'its record is not confirmed by the last confirming walk',
  countsAbsent: 'a page carries no cutover counts, so whether an envelope was refused for its version in the window is unknown',
  countsUnread: 'the cutover counts could not be read',
  countsSampled: 'the cutover counts are estimated from sampled lines, so a zero may hide a refused envelope',
  countsIncomplete: 'the cutover counts do not hold every group of lines',
  countsMalformed: 'the cutover counts are not of the shape the report answers, so the refused total is unknown',
  refused: 'envelopes were refused in the window, outside the noise of a client that sent nothing',
} as const;

const isFailure = (page: WireReadinessReport | WirePageFailure): page is WirePageFailure => 'failed' in page;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCursor = (v: unknown) => v === null || (typeof v === 'string' && v.length > 0);

/** Counts a saved page may carry in any shape: both flags stated, and a refused total that is a count. */
const countsReadable = (counts: object): boolean => {
  const c = counts as Record<string, unknown>;
  const refused = isObject(c.tally) ? c.tally.refused : undefined;
  return typeof c.sampled === 'boolean' && typeof c.complete === 'boolean' && typeof refused === 'number' && Number.isFinite(refused) && refused >= 0;
};

/**
 * One page as it was saved, read for what the fold judges: a cursor pair, a confirmation, a script
 * list and the `version2` blockers, each of the shape the report answers. Anything else (an error
 * body, a truncated file, a page from before `version2` existed) is a page that could not be read.
 */
export function wireReadinessPageOf(value: unknown, gate: WirePreflightGate = 'version2'): WireReadinessReport | WirePageFailure {
  const refused = (why: string): WirePageFailure => ({ failed: `not a readiness report page: ${why}` });
  if (!isObject(value)) return refused('not an object');
  if (!('from' in value) || !isCursor(value.from) || !('next' in value) || !isCursor(value.next)) return refused('no cursor pair');
  const c = value.confirmation;
  const confirmed = isObject(c) && c.status === 'confirmed' && typeof c.startedAt === 'string';
  if (!confirmed && !(isObject(c) && c.status === 'unknown')) return refused('no confirmation');
  if (!Array.isArray(value.scripts)) return refused('no script list');
  for (const s of value.scripts) {
    if (!isObject(s) || typeof s.deploymentRef !== 'string' || typeof s.vertical !== 'string' || typeof s.status !== 'string' || !('confirmed' in s)) {
      return refused('a script of another shape');
    }
  }
  const v2 = isObject(value.blockers) ? value.blockers.version2 : undefined;
  if (!Array.isArray(v2) || v2.some((b) => !isObject(b) || typeof b.reason !== 'string')) return refused('no version2 blockers');
  if (gate === 'mcpLineCaller') {
    const line = isObject(value.blockers) ? value.blockers.mcpLineCaller : undefined;
    if (!Array.isArray(line) || line.some((b) => !isObject(b) || typeof b.reason !== 'string')) return refused('no mcpLineCaller blockers');
  }
  return value as unknown as WireReadinessReport;
}

/** Fold one whole readiness walk, its pages in the order they were read, into one recommendation. */
export function wireVersion2Preflight(
  pages: readonly (WireReadinessReport | WirePageFailure)[],
  gate: WirePreflightGate = 'version2',
): WireVersion2Preflight {
  const H = WIRE_VERSION2_HOLDS;
  const reasons: string[] = [];
  const hold = (reason: string) => {
    if (!reasons.includes(reason)) reasons.push(reason);
  };
  if (pages.length === 0) return { recommend: 'hold', reasons: [H.noPages] };
  if (pages.some(isFailure)) hold(H.failed);
  const read = pages.filter((p): p is WireReadinessReport => !isFailure(p));
  if (read.length > 0 && read.length === pages.length) {
    if (read[0]!.from !== null) hold(H.notFromStart);
    for (let i = 1; i < read.length; i++) if (read[i]!.from === null || read[i]!.from !== read[i - 1]!.next) hold(H.notContiguous);
    if (read[read.length - 1]!.next !== null) hold(H.notToEnd);
  }
  const started = new Set<string>();
  for (const page of read) {
    if (page.confirmation.status === 'confirmed') started.add(page.confirmation.startedAt);
    else hold(H.confirmationUnknown);
  }
  if (started.size > 1) hold(H.confirmationMoved);
  let scripts = 0;
  for (const page of read) {
    for (const b of page.blockers[gate]) hold(b.vertical ? `${b.vertical} (${b.deploymentRef}): ${b.reason}` : b.reason);
    for (const s of page.scripts) {
      scripts++;
      if (s.status === 'unknown') hold(`${s.vertical} (${s.deploymentRef}): ${H.scriptUnknown}`);
      else if (s.confirmed !== true) hold(`${s.vertical} (${s.deploymentRef}): ${H.scriptUnconfirmed}`);
    }
  }
  if (read.length === pages.length && scripts === 0) hold(H.noScripts);
  for (const page of read) {
    const counts = page.counts;
    if (!counts) hold(H.countsAbsent);
    else if ('unread' in counts) hold(`${H.countsUnread}: ${counts.unread}`);
    else if (!countsReadable(counts)) hold(H.countsMalformed);
    else {
      if (counts.sampled) hold(H.countsSampled);
      if (!counts.complete) hold(H.countsIncomplete);
      if (counts.tally.refused > 0) hold(`${H.refused} (${counts.tally.refused}, ${counts.since} to ${counts.until})`);
    }
  }
  if (reasons.length > 0) return { recommend: 'hold', reasons };
  return { recommend: 'activate', confirmedAt: [...started][0]!, pages: read.length, scripts };
}
