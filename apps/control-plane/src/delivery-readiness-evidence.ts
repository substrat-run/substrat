/**
 * #3473 (K-74): the evidence for retiring the drain, aggregated offline from saved readiness reports.
 * Each report is one answer of `GET /api/delivery-broker/retirement-readiness` (`DeliveryReadiness`,
 * `delivery-readiness-read.ts`) for one tenant and app. This module reads those answers beside an
 * inventory of the tenant/app pairs a person expects, supplied independently of the reports, and says
 * what they do and do not show. It runs no read of its own and changes nothing.
 *
 * Two axes, judged apart, each `blocked`, `consistent` or `unproven`:
 *
 * - **intents**: what each scope is configured to ask first, against what the receipts attribute.
 *   `blocked` on any definite fact that the drain is still a path: a scope configured `drain` or
 *   `unsupported` (as `retirementReadiness` counts it), a team issuer whose mail is not configured to
 *   the broker and acknowledged by the issuer (K-74), or a receipt naming `drain`.
 *   A blocker is never hidden by anything else. `consistent` only when every scope is the broker's,
 *   coverage is complete, nothing was cut, every install's own window holds at least one receipt
 *   attributed to a `broker-kick` or to the broker's own delivery of a queued peer call (`broker`,
 *   D-90 §5; a report from before that count reads as none), and no window holds a `drain`, unattributed or unreadable row
 *   (a kind outside what the receipts attribute is unattributed, so it keeps the pair unproven).
 *   It is limited to those observed windows: older rows, unsettled intents and kinds the windows did
 *   not reach are not seen. Anything else is `unproven`.
 * - **lake**: the configured path only. These reports carry no evidence of who shipped a scope's
 *   lake, so the lake is `blocked` or `unproven`, never `consistent`, from these inputs.
 *
 * Globally, the intents are `consistent` only if the inventory says it is complete, names at least
 * one pair, every pair is `consistent`, and no report falls outside it. That reads as "consistent with
 * retirement as of" the reports' times, never as ready: retirement is a person's decision.
 *
 * Types only are imported, so a CLI can run this file directly (`tools/broker-retirement-evidence.mts`).
 */
import type { DeliveryReadiness, KindEvidence, ScopeReadiness } from './delivery-readiness-read.js';
import type { ConfiguredPath } from './delivery-retirement-readiness.js';

/** The statuses of an install that runs nothing: its journal is not read, and its version decides (`delivery-readiness-read.ts` lists the same). */
const INACTIVE_STATUSES: readonly string[] = ['suspended', 'archiving', 'archived'];

/**
 * The two kinds a person settles on a page (the consent page, the credential form): no drain or broker kick ever records a path for
 * them, so their settled rows are a limits line, not an unproven pair. A listed constant, never a pattern: a saved report naming
 * another kind `consent-page` is not believed. Settled rows only (the window reads settled rows); a pending one still counts.
 */
const CONSENT_PAGE_KINDS: readonly string[] = ['connect-provider', 'connect-credential'];

export const RETIREMENT_INVENTORY_FORMAT = 'broker-retirement-inventory/1';

/** The pairs a person expects, from a source independent of the reports. */
export interface RetirementInventory {
  format: typeof RETIREMENT_INVENTORY_FORMAT;
  /** Who or what produced it, so a reader can judge it. */
  source: string;
  asOf: string;
  /** Whether its producer vouches that it names every tenant/app pair. */
  complete: boolean;
  entries: { tenantId: string; app: string }[];
}

/** One saved answer of the readiness read, with what was asked and when. */
export interface ReadinessReportFile {
  fetchedAt: string;
  query: { tenantId: string; app: string; scopeIds?: string[]; limit?: number };
  /** The HTTP status the read answered. */
  status: number;
  /** The answer: a `DeliveryReadiness` on 200, anything else otherwise. */
  body: unknown;
}

export type EvidenceVerdict = 'consistent' | 'blocked' | 'unproven';

/** How a pair's report came out before any judgement. More than one report for a pair is `duplicate`. */
export type ReportState = 'read' | 'missing' | 'failed' | 'unreadable' | 'mismatched' | 'duplicate';

export interface Receipts {
  brokerKick: number;
  drain: number;
  unattributed: number;
  unreadable: number;
}

export interface PairEvidence {
  tenantId: string;
  app: string;
  report: ReportState;
  fetchedAt: string | null;
  issuer: boolean | null;
  intents: {
    verdict: EvidenceVerdict;
    reasons: string[];
    /** Scopes per configured path, `broker` or `<path>:<why>`. */
    configured: Record<string, number>;
    /** #3810's `provision-reconcile` receipts, summed over the scopes read. */
    receipts: Receipts | null;
    /** Every kind in the scopes' windows, as each kind's own receipt writer attributes it. */
    byKind: KindEvidence[];
  };
  lake: { verdict: Exclude<EvidenceVerdict, 'consistent'>; reasons: string[]; configured: Record<string, number> };
  coverage: { complete: boolean | null; scopesRead: number; scopesListed: number; gaps: string[]; copies: number };
  /** Issuer, named-environment and adapter limits on what the report can say. */
  limits: string[];
}

export interface RetirementEvidence {
  inventory: { source: string | null; asOf: string | null; complete: boolean; pairs: number; problems: string[] };
  /** The earliest and latest `fetchedAt` of the reports read. */
  window: { from: string | null; to: string | null };
  intents: EvidenceVerdict;
  lake: Exclude<EvidenceVerdict, 'consistent'>;
  pairs: PairEvidence[];
  /** Reports for a pair the inventory does not name. */
  unexpected: { tenantId: string; app: string }[];
  reasons: string[];
  /** What a `consistent` intents answer is limited to, or null when the answer is not consistent. */
  claim: string | null;
}

/** The one kind an issuer's window reads (`SEND_EMAIL_KIND` in the readiness read; types only are imported here). */
const SEND_EMAIL = 'send-email';

const NO_LAKE_EVIDENCE = 'these reports carry no evidence of who shipped a scope\'s lake: configured only';

/** A kind's receipts naming the broker: a drain it asked for, or (D-90 §5) its own delivery; absent before that count. */
const brokerReceipts = (k: KindEvidence): number => k.brokerKick + (isCount(k.broker) ? k.broker : 0);

const keyOf = (tenantId: string, app: string) => `${tenantId}\u0000${app}`;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isStrings = (v: unknown) => Array.isArray(v) && v.every((item) => typeof item === 'string');
const isPath = (v: unknown) => isObj(v) && (v.path === 'broker' || (v.path === 'none' && v.why === 'no-kernel-scope')
  || ((v.path === 'drain' || v.path === 'unknown' || v.path === 'unsupported') && typeof v.why === 'string'));

const hasReceiptCounts = (v: unknown): v is Record<string, unknown> =>
  isObj(v) && ['brokerKick', 'drain', 'unattributed', 'unreadable'].every((key) => isCount(v[key]));

const hasKindRows = (v: unknown): v is Record<string, unknown> => isObj(v) && Array.isArray(v.kinds) && v.kinds.every((row: unknown) =>
  hasReceiptCounts(row) && typeof row.kind === 'string' && isCount(row.settled) && (row.why === null || typeof row.why === 'string'));

/** Whether a file's body has the parts of `DeliveryReadiness` this aggregation reads. */
function isReadiness(body: unknown): body is DeliveryReadiness {
  if (!isObj(body) || typeof body.tenantId !== 'string' || typeof body.app !== 'string' || typeof body.issuer !== 'boolean') return false;
  if (typeof body.verdict !== 'string' || (body.adapters !== 'uniform' && body.adapters !== 'mixed') || !Array.isArray(body.scopes)) return false;
  if (!hasReceiptCounts(body.evidence) || !hasKindRows(body.evidenceByKind)) return false;
  const cov = body.coverage;
  if (!isObj(cov) || typeof cov.complete !== 'boolean' || !isCount(cov.scopesRead) || !isCount(cov.scopesListed)) return false;
  if (!isStrings(cov.configured) || !isStrings(cov.evidence)) return false;
  return body.scopes.every((s) => {
    if (!isObj(s) || typeof s.scopeId !== 'string' || typeof s.primary !== 'boolean' || !isStrings(s.errors)) return false;
    if (s.platformBroker !== null && s.platformBroker !== 'unread' && typeof s.platformBroker !== 'boolean') return false;
    if (s.configured !== null && !(isObj(s.configured) && isPath(s.configured.intents) && isPath(s.configured.lake))) return false;
    if (typeof s.status !== 'string') return false;
    // An install's journal is not applicable only while it is inactive: a positive list, so a missing or misspelled status hides nothing.
    if (s.evidenceNotApplicable !== null && ((s.primary && !INACTIVE_STATUSES.includes(s.status) && !(isObj(s.configured) && isObj(s.configured.intents) && s.configured.intents.path === 'none')) || typeof s.evidenceNotApplicable !== 'string' || s.evidenceNotApplicable === '')) return false;
    if (s.evidence !== null && !(hasReceiptCounts(s.evidence) && typeof s.evidence.limited === 'boolean')) return false;
    return s.evidenceByKind === null || (hasKindRows(s.evidenceByKind) && typeof s.evidenceByKind.limited === 'boolean');
  });
}

const pathKey = (p: ConfiguredPath) => (p.path === 'broker' ? 'broker' : `${p.path}:${p.why}`);
const tally = (paths: readonly ConfiguredPath[]) => {
  const out: Record<string, number> = {};
  for (const p of paths) out[pathKey(p)] = (out[pathKey(p)] ?? 0) + 1;
  return out;
};

function emptyPair(tenantId: string, app: string, report: ReportState, fetchedAt: string | null, why: string): PairEvidence {
  return {
    tenantId,
    app,
    report,
    fetchedAt,
    issuer: null,
    intents: { verdict: 'unproven', reasons: [why], configured: {}, receipts: null, byKind: [] },
    lake: { verdict: 'unproven', reasons: [why], configured: {} },
    coverage: { complete: null, scopesRead: 0, scopesListed: 0, gaps: [why], copies: 0 },
    limits: [],
  };
}

/** One report, judged on its own. */
export function pairEvidenceOf(file: ReadinessReportFile): PairEvidence {
  const { tenantId, app } = file.query;
  if (file.status !== 200) return emptyPair(tenantId, app, 'failed', file.fetchedAt, `the read answered ${file.status}`);
  if (!isReadiness(file.body)) return emptyPair(tenantId, app, 'unreadable', file.fetchedAt, 'the saved answer is not a readiness report this aggregation can read');
  const r = file.body;
  if (r.tenantId !== tenantId || r.app !== app) {
    return emptyPair(tenantId, app, 'mismatched', file.fetchedAt, 'the answer names another tenant or app than the read asked about');
  }

  const scopes: ScopeReadiness[] = r.scopes;
  const configured = scopes.flatMap((s) => (s.configured ? [s.configured] : []));
  const intentPaths = configured.map((c) => c.intents);
  const lakePaths = configured.map((c) => c.lake);
  const blocked: string[] = [];
  const unproven: string[] = [];
  const limits: string[] = [];
  const gaps: string[] = [];

  // -- what keeps the report from covering the app ------------------------------------------------
  // A read narrowed by `scopeIds` or `limit` that leaves an active scope out says so in
  // `coverage.configured`, so it is incomplete here and a gap like any other.
  gaps.push(...r.coverage.configured, ...r.coverage.evidence);
  if (!r.coverage.complete && gaps.length === 0) gaps.push('report marks coverage incomplete');
  if (r.coverage.scopesRead < r.coverage.scopesListed) gaps.push(`${r.coverage.scopesRead} of ${r.coverage.scopesListed} active scopes read`);
  if (scopes.length === 0) gaps.push('no scope read');
  for (const s of scopes) {
    if (s.configured === null) gaps.push(`scope ${s.scopeId}: configuration not read`);
    if (s.platformBroker === 'unread') gaps.push(`scope ${s.scopeId}: serving version's broker decision not read`);
    if (s.errors.length > 0) gaps.push(...s.errors.map((e) => `scope ${s.scopeId}: ${e}`));
    if (!r.issuer && s.evidenceNotApplicable === null && s.evidence === null) gaps.push(`scope ${s.scopeId}: journal not read`);
    // The per-kind window is a second read with its own failure: one that threw is named only in
    // the report's `evidenceByKind.omitted`, never in `errors` or `coverage`, so read its absence here.
    if (!r.issuer && s.evidenceNotApplicable === null && s.evidenceByKind === null) gaps.push(`scope ${s.scopeId}: settled-intent window not read`);
    if (s.evidence?.limited) gaps.push(`scope ${s.scopeId}: receipts cut at the read's limit`);
    if (s.evidenceByKind?.limited) gaps.push(`scope ${s.scopeId}: settled-intent window full, older rows not read`);
  }
  const copies = scopes.filter((s) => s.evidenceNotApplicable !== null && !s.primary).length;
  const coverageComplete = r.coverage.complete && gaps.length === 0;
  if (gaps.length > 0) unproven.push(`coverage: ${gaps.length} gap${gaps.length === 1 ? '' : 's'}`);

  // -- limits on what the report can say ------------------------------------------------------------
  // K-74: an issuer whose every install's mail is configured to the broker and acknowledged by the issuer
  // (`broker` on each intent path) is judged by its mail receipts below; any other issuer is blocked.
  const issuerOnBroker = r.issuer && intentPaths.length > 0 && intentPaths.every((p) => p.path === 'broker');
  if (r.issuer && !issuerOnBroker) {
    limits.push('team issuer: its mail is reported unsupported; the mail receipt reports past delivery and does not verify the receiver binding');
    blocked.push('team issuer: intents unsupported');
  } else if (issuerOnBroker) {
    limits.push('team issuer: the issuer acknowledged the live mail receiver; only its send-email receipts are read');
  }
  if (r.adapters === 'mixed') {
    limits.push('scopes run versions that disagree about the platform\'s broker');
    unproven.push('mixed adapters');
  }
  for (const p of intentPaths) {
    if (p.path === 'unknown' && p.why === 'environment-adapter-unrecorded') {
      limits.push('a live named environment: told live only by an adapter no record carries');
    }
  }

  // -- intents: configuration, then the receipts ----------------------------------------------------
  // A copy's queued work has no outward effect (the drain refuses it, #2005), but its `model-usage` and `sweep-runs` records
  // are handled only by the drain, so a copy is counted: it still needs the old path or its replacement.
  const copyPaths = intentPaths.filter((p) => p.path === 'drain' && p.why === 'copy-record-kinds');
  if (copyPaths.length > 0) limits.push(`${copyPaths.length} cop${copyPaths.length === 1 ? 'y' : 'ies'}: no outward effect (the drain refuses what it queues), but its model-usage and sweep-runs records still need the old path or its replacement`);
  const noScope = intentPaths.filter((p) => p.path === 'none');
  if (noScope.length > 0) limits.push(`${noScope.length} scope${noScope.length === 1 ? '' : 's'} with no kernel scope (recorded by the platform at push): nothing to deliver, so neither owed nor delivered. The fleet census reads records only: whether such an install runs a kernel scope after all is shown by this per-app read, as an error on its journal`);
  const sleeping = intentPaths.filter((p) => p.path === 'drain' && p.why === 'inactive-needs-old-path');
  if (sleeping.length > 0) limits.push(`${sleeping.length} inactive install${sleeping.length === 1 ? '' : 's'}: inactive, needs the old path when it resumes (its version predates the hand-off)`);
  const nonBroker = intentPaths.filter((p) => p.path === 'drain' || p.path === 'unsupported');
  if (nonBroker.length > 0 && !r.issuer) blocked.push(`${nonBroker.length} scope${nonBroker.length === 1 ? '' : 's'} configured off the broker (${[...new Set(nonBroker.map(pathKey))].join(', ')})`);
  const unknown = intentPaths.filter((p) => p.path === 'unknown');
  if (unknown.length > 0) unproven.push(`${unknown.length} scope${unknown.length === 1 ? '' : 's'} with an unknown configured path (${[...new Set(unknown.map(pathKey))].join(', ')})`);

  const receipts: Receipts = { brokerKick: r.evidence.brokerKick, drain: r.evidence.drain, unattributed: r.evidence.unattributed, unreadable: r.evidence.unreadable };
  const byKind = r.evidenceByKind.kinds;
  const kindDrain = byKind.reduce((n, k) => n + k.drain, 0);
  const kindKick = byKind.reduce((n, k) => n + brokerReceipts(k), 0);
  if (receipts.drain > 0 || kindDrain > 0) blocked.push(`receipts name the drain as the path (${Math.max(receipts.drain, kindDrain)} at least)`);
  if (receipts.brokerKick + kindKick === 0 && (!r.issuer || issuerOnBroker)) unproven.push('no receipt attributes a broker kick');
  // Empty observations stay unproven install by install: one install's receipts say nothing of another's.
  for (const s of scopes) {
    if (r.issuer || s.evidenceNotApplicable !== null || s.evidence === null) continue;
    const kicks = s.evidence.brokerKick + (s.evidenceByKind?.kinds ?? []).reduce((n, k) => n + brokerReceipts(k), 0);
    if (kicks === 0) unproven.push(`scope ${s.scopeId}: no receipt in its window attributes a broker kick`);
  }
  // An acknowledged issuer's installs, the same way: its only window is each install's send-email
  // intents (its journal is never read, so `evidence` is always null), and one install's mail says
  // nothing of another's.
  if (issuerOnBroker) {
    for (const s of scopes) {
      if (s.evidenceNotApplicable !== null) continue;
      if (s.evidenceByKind === null) {
        unproven.push(`scope ${s.scopeId}: its send-email window was not read`);
        continue;
      }
      const kicks = s.evidenceByKind.kinds.filter((k) => k.kind === SEND_EMAIL).reduce((n, k) => n + k.brokerKick, 0);
      if (kicks === 0) unproven.push(`scope ${s.scopeId}: no send-email receipt in its window attributes a broker kick`);
    }
  }
  if (receipts.unattributed > 0) unproven.push(`${receipts.unattributed} provision-reconcile receipts record no path`);
  if (receipts.unreadable > 0) unproven.push(`${receipts.unreadable} provision-reconcile receipts unreadable`);
  for (const k of byKind) {
    // A kind settled by the consent page a person visits (`connect-provider`, `connect-credential`) is never delivered by a
    // drain or a broker kick: no path applies to it and none can ever be recorded, so its rows are exempt, with the reason.
    if (k.attribution === 'consent-page' && CONSENT_PAGE_KINDS.includes(k.kind)) {
      if (k.settled > 0) limits.push(`${k.kind}: ${k.settled} settled row${k.settled === 1 ? '' : 's'} exempt: ${k.why ?? 'settled by a consent page, never delivered by a drain or a broker kick'}`);
      continue;
    }
    if (k.unattributed > 0) unproven.push(`${k.kind}: ${k.unattributed} settled rows unattributed${k.why ? ` (${k.why})` : ''}`);
    if (k.unreadable > 0) unproven.push(`${k.kind}: ${k.unreadable} settled rows unreadable`);
  }

  // -- lake: configuration only ----------------------------------------------------------------------
  const lakeBlocked = lakePaths.filter((p) => p.path === 'drain' || p.path === 'unsupported');
  const lakeReasons = [NO_LAKE_EVIDENCE];
  if (lakeBlocked.length > 0) lakeReasons.unshift(`${lakeBlocked.length} scope${lakeBlocked.length === 1 ? '' : 's'} configured off the broker (${[...new Set(lakeBlocked.map(pathKey))].join(', ')})`);
  const lakeUnknown = lakePaths.filter((p) => p.path === 'unknown');
  if (lakeUnknown.length > 0) lakeReasons.push(`${lakeUnknown.length} scope${lakeUnknown.length === 1 ? '' : 's'} with an unknown lake path (${[...new Set(lakeUnknown.map(pathKey))].join(', ')})`);

  return {
    tenantId,
    app,
    report: 'read',
    fetchedAt: file.fetchedAt,
    issuer: r.issuer,
    intents: {
      verdict: blocked.length > 0 ? 'blocked' : unproven.length > 0 ? 'unproven' : 'consistent',
      reasons: [...blocked, ...unproven],
      configured: tally(intentPaths),
      receipts,
      byKind,
    },
    lake: { verdict: lakeBlocked.length > 0 ? 'blocked' : 'unproven', reasons: lakeReasons, configured: tally(lakePaths) },
    coverage: { complete: coverageComplete, scopesRead: r.coverage.scopesRead, scopesListed: r.coverage.scopesListed, gaps, copies },
    limits: [...new Set(limits)],
  };
}

function inventoryProblems(inv: unknown): string[] {
  if (!isObj(inv) || inv.format !== RETIREMENT_INVENTORY_FORMAT) return [`not a ${RETIREMENT_INVENTORY_FORMAT} inventory`];
  const problems: string[] = [];
  if (typeof inv.source !== 'string' || inv.source.trim() === '') problems.push('the inventory names no source');
  if (typeof inv.complete !== 'boolean') problems.push('the inventory does not say whether it is complete');
  if (!Array.isArray(inv.entries) || !inv.entries.every((e) => isObj(e) && typeof e.tenantId === 'string' && e.tenantId !== '' && typeof e.app === 'string' && e.app !== '')) {
    problems.push('the inventory\'s entries are not a list of { tenantId, app }');
  }
  return problems;
}

/** The aggregate over an inventory and the saved reports. */
export function retirementEvidence(inventory: unknown, files: readonly ReadinessReportFile[]): RetirementEvidence {
  const problems = inventoryProblems(inventory);
  const inv = problems.length === 0 ? (inventory as RetirementInventory) : null;
  const entries = inv?.entries ?? [];
  const expected = new Map<string, { tenantId: string; app: string }>();
  for (const e of entries) {
    if (expected.has(keyOf(e.tenantId, e.app))) problems.push(`the inventory names ${e.tenantId} ${e.app} twice`);
    expected.set(keyOf(e.tenantId, e.app), e);
  }

  // Every file judged, grouped by the pair it asked about.
  const byPair = new Map<string, PairEvidence[]>();
  for (const f of files) {
    const k = keyOf(f.query.tenantId, f.query.app);
    byPair.set(k, [...(byPair.get(k) ?? []), pairEvidenceOf(f)]);
  }
  const settle = (k: string, tenantId: string, app: string): PairEvidence => {
    const got = byPair.get(k);
    if (!got || got.length === 0) return emptyPair(tenantId, app, 'missing', null, 'no report for this pair');
    if (got.length === 1) return got[0]!;
    // Choosing one coverage window is a person's call. Keep blockers from any window without
    // combining their counts or treating the duplicate as readable coverage.
    const duplicate = emptyPair(tenantId, app, 'duplicate', null, `${got.length} reports for this pair: keep the one that stands`);
    for (const axis of ['intents', 'lake'] as const) {
      const blockingReasons = got.flatMap((observed) => observed[axis].verdict === 'blocked'
        ? observed[axis].reasons.map((reason) => `report fetched ${observed.fetchedAt}: ${reason}`)
        : []);
      if (blockingReasons.length > 0) {
        duplicate[axis].verdict = 'blocked';
        duplicate[axis].reasons.push(...new Set(blockingReasons));
      }
    }
    return duplicate;
  };

  const pairs = [...expected.entries()].map(([k, e]) => settle(k, e.tenantId, e.app));
  const unexpected = [...byPair.keys()]
    .filter((k) => !expected.has(k))
    .map((k) => {
      const [tenantId, app] = k.split('\u0000') as [string, string];
      return { tenantId, app };
    });
  const extra = unexpected.map((u) => settle(keyOf(u.tenantId, u.app), u.tenantId, u.app));

  const reasons: string[] = [];
  if (problems.length > 0) reasons.push(...problems.map((p) => `inventory: ${p}`));
  if (inv && !inv.complete) reasons.push('inventory: its producer does not vouch that it names every pair');
  if (entries.length === 0) reasons.push('inventory: names no pair, and a check over nothing proves nothing');
  const missing = pairs.filter((p) => p.report !== 'read').length;
  if (missing > 0) reasons.push(`${missing} expected pair${missing === 1 ? '' : 's'} without exactly one readable report`);
  if (unexpected.length > 0) reasons.push(`${unexpected.length} report${unexpected.length === 1 ? '' : 's'} for a pair the inventory does not name`);

  const all = [...pairs, ...extra];
  const anyBlocked = all.some((p) => p.intents.verdict === 'blocked');
  const intents: EvidenceVerdict = anyBlocked
    ? 'blocked'
    : reasons.length === 0 && pairs.length > 0 && pairs.every((p) => p.intents.verdict === 'consistent')
      ? 'consistent'
      : 'unproven';
  if (anyBlocked) reasons.unshift(`${all.filter((p) => p.intents.verdict === 'blocked').length} pair(s) blocked: the drain is still a path`);
  else if (intents === 'unproven' && pairs.some((p) => p.intents.verdict === 'unproven')) {
    reasons.push(`${pairs.filter((p) => p.intents.verdict === 'unproven').length} pair(s) unproven`);
  }
  const lake = all.some((p) => p.lake.verdict === 'blocked') ? 'blocked' : 'unproven';

  const times = all.flatMap((p) => (p.report === 'read' && p.fetchedAt ? [p.fetchedAt] : [])).sort();
  const claim =
    intents === 'consistent'
      ? `consistent with retiring the drain for intents, within the observed and attributed receipt windows of these reports ` +
        `(fetched ${times[0]} to ${times.at(-1)}): nothing outside those windows is seen, the lake is not judged, and retiring is a person's decision`
      : null;
  return {
    inventory: { source: inv?.source ?? null, asOf: inv?.asOf ?? null, complete: inv?.complete === true, pairs: entries.length, problems },
    window: { from: times[0] ?? null, to: times.at(-1) ?? null },
    intents,
    lake,
    pairs: [...pairs, ...extra],
    unexpected,
    reasons,
    claim,
  };
}
