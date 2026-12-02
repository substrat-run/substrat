/**
 * Ad-insertion measurement — downloads and ad impressions from DECISION and DELIVERY records.
 *
 * A pure slice (#3712): records in, counted facts out. No `ctx`, no storage, no clock and no
 * I/O, so the rule can be read, tested and hashed on its own before anything decides where
 * the records come from (object storage) or when a run starts (a schedule). Neither of those
 * exists here, and nothing in this file assumes either.
 *
 * ## The two records
 *
 * A **DECISION** says which creative went into which slot of one stitched file (`combo`) for
 * one listener, and carries that file's layout: its length, where the counted minute starts,
 * its byte rate, and each slot's byte span. A **DELIVERY** is one stitched response: the
 * range asked for, the bytes actually sent, the status.
 *
 * Tock joins them, on `(UTC day, combo, listenerKey)`. The producer does not pre-join: a
 * delivery is written when bytes leave the edge, and a pre-joined record would have to wait
 * for a decision the edge already wrote separately. The listener key is pseudonymised by the
 * producer per day, so a join across days could not succeed anyway, and a delivery on a day
 * with no decision for its combo and listener is reported, never guessed at.
 *
 * ## The rule (IAB Podcast Measurement v2.x style)
 *
 * Per `(listenerKey, combo, UTC day)` the delivered byte ranges are unioned, after dropping
 * bot user-agent families and responses that sent no audio. Then:
 *
 * - a **download** is the union covering, contiguously, the span from `contentStartByte`
 *   through `downloadSeconds` of audio at the file's byte rate — or through the end of the
 *   file when the file is shorter than that;
 * - an **ad impression** is the union covering a slot's span from its first byte through
 *   `impressionPercent` of its length (rounded up to a whole byte);
 *
 * and each is counted at most once per `(listenerKey, episodeId, UTC day)` — an impression
 * once per slot, flight and creative within that. Thresholds are a declared rule with a
 * content hash (`ruleStatesOf`), recorded as `tock_rule_state` rows the same way a bot list
 * is, so a changed threshold is a new run with provenance of its own rather than an edit.
 *
 * ## Byte ranges are inclusive
 *
 * As HTTP writes them (`Content-Range: bytes 0-999/5000` is a thousand bytes). Every range
 * in and out of this file is `[first, last]`; the arithmetic inside is half-open.
 *
 * Nothing here can implement certification: section 5 of the concept still holds.
 */
import { z } from '@substrat-run/contracts';
import type { CALLER_RULE_KINDS } from '../spec/model.js';

/** A byte offset: a whole number a JavaScript number holds exactly. */
const byteOffset = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/**
 * An instant in UTC, `Z`-suffixed. Required rather than normalised: the UTC day is the
 * first ten characters, and an offset would make that slice a local day without a word.
 */
const utcInstant = z.string().datetime();

/** One creative placed in one slot, and where that slot sits in the stitched file. */
export const placementSchema = z
  .object({
    slotId: z.string().min(1),
    /**
     * The campaign the flight belongs to, when the producer says so. Optional: a report by
     * campaign groups only what the records carry, and a record without it lands in the
     * group that names no campaign rather than in one somebody guessed.
     */
    campaignId: z.string().min(1).optional(),
    flightId: z.string().min(1),
    creativeId: z.string().min(1),
    /** The slot's first and last byte in the stitched file, inclusive. */
    firstByte: byteOffset,
    lastByte: byteOffset,
  })
  .refine((p) => p.lastByte >= p.firstByte, { message: "a slot's last byte is before its first" });

export const decisionRecordSchema = z
  .object({
    kind: z.literal('DECISION'),
    occurredAt: utcInstant,
    /** The stitched file: one episode version with one set of creatives in its slots. */
    combo: z.string().min(1),
    episodeId: z.string().min(1),
    /** The show the episode belongs to, when the producer says so — optional, as `campaignId` is. */
    showId: z.string().min(1).optional(),
    /** Pseudonymised by the producer, per day. Tock never sees what it was made from. */
    listenerKey: z.string().min(1),
    subscriberToken: z.string().min(1).nullable(),
    country: z.string().min(1).nullable(),
    uaHash: z.string().min(1),
    uaFamily: z.string().min(1),
    /** The stitched file's length in bytes. */
    fileBytes: byteOffset.min(1),
    /** Where the counted minute starts, as the producer declares it (after any header). */
    contentStartByte: byteOffset,
    /** The stitched audio's constant byte rate — what turns a duration into a byte span. */
    bytesPerSecond: byteOffset.min(1),
    creatives: z.array(placementSchema),
  })
  .refine((d) => d.contentStartByte < d.fileBytes, { message: 'content starts past the end of the file' })
  .refine((d) => d.creatives.every((c) => c.lastByte < d.fileBytes), { message: 'a slot ends past the end of the file' })
  .refine((d) => new Set(d.creatives.map((c) => c.slotId)).size === d.creatives.length, {
    message: 'one slot holds two creatives',
  });

export const deliveryRecordSchema = z
  .object({
    kind: z.literal('DELIVERY'),
    occurredAt: utcInstant,
    combo: z.string().min(1),
    /** The range the response served, inclusive, as `Content-Range` states it. */
    rangeStart: byteOffset,
    rangeEnd: byteOffset,
    /** What actually left the edge. A dropped connection sends less than the range. */
    bytesSent: byteOffset,
    status: z.number().int().min(100).max(599),
    listenerKey: z.string().min(1),
    uaHash: z.string().min(1),
    uaFamily: z.string().min(1),
  })
  .refine((d) => d.rangeEnd >= d.rangeStart, { message: "a range's end is before its start" });

export type DecisionRecord = z.infer<typeof decisionRecordSchema>;
export type DeliveryRecord = z.infer<typeof deliveryRecordSchema>;

/**
 * The fixed choices of this rule, beyond its thresholds. Bumped when any of them changes, and
 * hashed with the thresholds, so a run counted under different semantics never shares a hash
 * with one counted under these.
 */
export const COVERAGE_RULE_VERSION = 1;

/** The statuses that carry audio. A 304, a redirect or an error covers nothing. */
const AUDIO_STATUSES: readonly number[] = [200, 206];

export const coverageRuleSchema = z.object({
  /** Which rule we MEANT — a name, recorded beside the hash of what was applied. */
  identifier: z.string().min(1),
  botList: z.object({
    identifier: z.string().min(1),
    /** User-agent families whose deliveries are dropped. Compared without regard to case. */
    uaFamilies: z.array(z.string().min(1)),
  }),
  downloadSeconds: z.number().int().positive(),
  impressionPercent: z.number().int().min(1).max(100),
});
export type CoverageRule = z.infer<typeof coverageRuleSchema>;

/** The guideline's numbers, as a default a caller can name rather than retype. */
export const IAB_DEFAULT_THRESHOLDS = { downloadSeconds: 60, impressionPercent: 50 } as const;

export interface Download {
  day: string;
  listenerKey: string;
  episodeId: string;
  /** Present only when the counted decision carried it. */
  showId?: string;
  /** The stitched file whose coverage counted. The first by name when several did. */
  combo: string;
}

export interface Impression extends Download {
  slotId: string;
  /** Present only when the counted placement carried it. */
  campaignId?: string;
  flightId: string;
  creativeId: string;
}

/** What one listener was sent of one stitched file on one day. */
export interface Coverage {
  day: string;
  listenerKey: string;
  combo: string;
  episodeId: string;
  /** The union, inclusive, ascending, disjoint and never adjacent. */
  ranges: [first: number, last: number][];
  coveredBytes: number;
}

/**
 * Deliveries that counted towards nothing, by reason. Each is kept as a number a report can
 * show; none is silently the same as "no traffic".
 */
export interface Findings {
  /** From a user-agent family the bot list names. */
  botDeliveries: number;
  /** A status that carries no audio. */
  nonAudioStatus: number;
  /** No decision for its combo and listener on its UTC day. */
  unmatchedDeliveries: number;
  /** Its decision disagrees with another for the same combo, listener and day on the layout. */
  conflictedDeliveries: number;
  /** Reached past the end of the file; counted up to the last byte, and reported. */
  beyondFile: number;
}

export interface Measurement {
  downloads: Download[];
  impressions: Impression[];
  coverage: Coverage[];
  findings: Findings;
}

const SEP = '\u0000';
const dayOf = (instant: string) => instant.slice(0, 10);
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The parts of a decision that describe the file. Two decisions for one combo must agree on them. */
function layoutOf(d: DecisionRecord): string {
  return JSON.stringify([
    d.episodeId,
    d.fileBytes,
    d.contentStartByte,
    d.bytesPerSecond,
    [...d.creatives]
      .sort((a, b) => byText(a.slotId, b.slotId))
      .map((c) => [c.slotId, c.flightId, c.creativeId, c.firstByte, c.lastByte]),
  ]);
}

/** Half-open spans, unioned: ascending, disjoint, and adjacent spans merged. */
function union(spans: [number, number][]): [number, number][] {
  const sorted = [...spans].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: [number, number][] = [];
  for (const [s, e] of sorted) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

/**
 * Whether `[s, e)` is covered without a gap. The union's spans are disjoint and never
 * adjacent, so a gapless span lies inside exactly one of them or is not covered at all.
 */
const covers = (merged: [number, number][], s: number, e: number) => merged.some(([a, b]) => a <= s && e <= b);

/** Bytes needed of a span of `length` for `percent`, rounded up: 50 % of 3 bytes is 2. */
const thresholdBytes = (length: number, percent: number) => Math.floor((length * percent + 99) / 100);

/**
 * Count downloads and ad impressions. Order-independent: the output is sorted, so the same
 * records in any order give the same answer.
 */
export function measure(input: {
  decisions: readonly DecisionRecord[];
  deliveries: readonly DeliveryRecord[];
  rule: CoverageRule;
}): Measurement {
  const { rule } = input;
  const bots = new Set(rule.botList.uaFamilies.map((f) => f.toLowerCase()));
  const findings: Findings = {
    botDeliveries: 0,
    nonAudioStatus: 0,
    unmatchedDeliveries: 0,
    conflictedDeliveries: 0,
    beyondFile: 0,
  };

  // The earliest decision per join key, and which keys two decisions disagree on.
  const decisions = new Map<string, DecisionRecord>();
  const conflicted = new Set<string>();
  for (const d of input.decisions) {
    const key = [dayOf(d.occurredAt), d.combo, d.listenerKey].join(SEP);
    const seen = decisions.get(key);
    if (!seen) decisions.set(key, d);
    else if (layoutOf(seen) !== layoutOf(d)) conflicted.add(key);
  }

  const spans = new Map<string, [number, number][]>();
  for (const r of input.deliveries) {
    if (bots.has(r.uaFamily.toLowerCase())) {
      findings.botDeliveries++;
      continue;
    }
    if (!AUDIO_STATUSES.includes(r.status)) {
      findings.nonAudioStatus++;
      continue;
    }
    const key = [dayOf(r.occurredAt), r.combo, r.listenerKey].join(SEP);
    const decision = decisions.get(key);
    if (!decision) {
      findings.unmatchedDeliveries++;
      continue;
    }
    if (conflicted.has(key)) {
      findings.conflictedDeliveries++;
      continue;
    }
    // What left the edge: from the range's start, as many bytes as were sent, never past
    // the range's own end — and never past the file, which is a producer's bug worth naming.
    let end = Math.min(r.rangeEnd + 1, r.rangeStart + r.bytesSent);
    if (end > decision.fileBytes) {
      findings.beyondFile++;
      end = decision.fileBytes;
    }
    if (end <= r.rangeStart) continue;
    const list = spans.get(key) ?? [];
    list.push([r.rangeStart, end]);
    spans.set(key, list);
  }

  const coverage: Coverage[] = [];
  const downloads = new Map<string, Download>();
  const impressions = new Map<string, Impression>();
  for (const [key, list] of spans) {
    const d = decisions.get(key)!;
    const day = dayOf(d.occurredAt);
    const merged = union(list);
    coverage.push({
      day,
      listenerKey: d.listenerKey,
      combo: d.combo,
      episodeId: d.episodeId,
      ranges: merged.map(([s, e]) => [s, e - 1]),
      coveredBytes: merged.reduce((n, [s, e]) => n + (e - s), 0),
    });

    // The show and campaign are labels on what counted, not part of the file's layout: two
    // decisions disagreeing on them alone are not a conflict, and the counted one's are kept.
    const counted: Download = {
      day,
      listenerKey: d.listenerKey,
      episodeId: d.episodeId,
      ...(d.showId !== undefined ? { showId: d.showId } : {}),
      combo: d.combo,
    };
    const once = [day, d.listenerKey, d.episodeId].join(SEP);
    const minuteEnd = Math.min(d.fileBytes, d.contentStartByte + rule.downloadSeconds * d.bytesPerSecond);
    if (covers(merged, d.contentStartByte, minuteEnd)) {
      const prior = downloads.get(once);
      if (!prior || d.combo < prior.combo) downloads.set(once, counted);
    }
    for (const c of d.creatives) {
      const need = thresholdBytes(c.lastByte - c.firstByte + 1, rule.impressionPercent);
      if (!covers(merged, c.firstByte, c.firstByte + need)) continue;
      const id = [once, c.slotId, c.flightId, c.creativeId].join(SEP);
      const prior = impressions.get(id);
      if (!prior || d.combo < prior.combo)
        impressions.set(id, {
          ...counted,
          slotId: c.slotId,
          ...(c.campaignId !== undefined ? { campaignId: c.campaignId } : {}),
          flightId: c.flightId,
          creativeId: c.creativeId,
        });
    }
  }

  const order = <T extends Download>(rows: Iterable<T>, ...extra: (keyof T)[]) =>
    [...rows].sort((a, b) => {
      for (const k of ['day', 'listenerKey', 'episodeId', ...extra, 'combo'] as (keyof T)[]) {
        const c = byText(String(a[k]), String(b[k]));
        if (c !== 0) return c;
      }
      return 0;
    });
  return {
    downloads: order(downloads.values()),
    impressions: order(impressions.values(), 'slotId', 'flightId', 'creativeId'),
    coverage: [...coverage].sort(
      (a, b) => byText(a.day, b.day) || byText(a.listenerKey, b.listenerKey) || byText(a.combo, b.combo),
    ),
    findings,
  };
}

/** A rule as `count-run` records it: the `rules` entries its caller declares. */
export interface RuleState {
  kind: (typeof CALLER_RULE_KINDS)[number];
  identifier: string;
  contentHash: string;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The rule as two `tock_rule_state` rows: the bot list as `bot_list`, the thresholds and the
 * fixed semantics as `threshold`. Hashed over a canonical form — families lower-cased, sorted
 * and de-duplicated — so a list reordered upstream keeps its hash, and a list edited without
 * a rename does not.
 *
 * These are the kinds `count-run` already accepts from its caller, so recording the rule needs
 * no new storage. A kind of its own (`coverage`) would mean rebuilding `tock_rule_states` for
 * its CHECK, and is a decision for the slice that counts these records in a run.
 */
export async function ruleStatesOf(rule: CoverageRule): Promise<RuleState[]> {
  const families = [...new Set(rule.botList.uaFamilies.map((f) => f.toLowerCase()))].sort(byText);
  const thresholds = {
    rule: 'ad-insertion-coverage',
    version: COVERAGE_RULE_VERSION,
    downloadSeconds: rule.downloadSeconds,
    impressionPercent: rule.impressionPercent,
    audioStatuses: AUDIO_STATUSES,
    join: ['utcDay', 'combo', 'listenerKey'],
    once: ['listenerKey', 'episodeId', 'utcDay'],
  };
  return [
    { kind: 'bot_list', identifier: rule.botList.identifier, contentHash: await sha256(JSON.stringify(families)) },
    { kind: 'threshold', identifier: rule.identifier, contentHash: await sha256(JSON.stringify(thresholds)) },
  ];
}

/**
 * One name for a whole rule: `sha256:` over its states' kinds and content hashes, sorted by
 * kind. The identifiers are left out on purpose. They say which rule was MEANT, and a rule
 * renamed without changing what it counts is still the same rule; a changed threshold or bot
 * list changes a content hash, and so the name.
 *
 * This is what a final count is unique on beside its day (`tock_final_measurements`), and
 * the host computes the same name to ask which days are already final. Throws on two states
 * of one kind, which would make the name depend on which of them came first.
 */
export async function ruleHashOf(states: readonly Pick<RuleState, 'kind' | 'contentHash'>[]): Promise<string> {
  const sorted = [...states].sort((a, b) => byText(a.kind, b.kind));
  if (new Set(sorted.map((s) => s.kind)).size !== sorted.length) throw new Error('a rule names one kind twice');
  return `sha256:${await sha256(JSON.stringify(sorted.map((s) => [s.kind, s.contentHash])))}`;
}

/** Downloads of one episode, as a final records them. `showId` is null when no record named one. */
export interface DownloadCount {
  showId: string | null;
  episodeId: string;
  count: number;
}

/** Impressions of one creative in one flight of one episode, summed over its slots. */
export interface ImpressionCount extends Omit<DownloadCount, 'count'> {
  campaignId: string | null;
  flightId: string;
  creativeId: string;
  count: number;
}

export interface Breakdown {
  downloads: DownloadCount[];
  impressions: ImpressionCount[];
}

/**
 * A measurement's counts by the dimensions its records carry — what a final keeps beside its
 * totals, so a report can be read by campaign, flight, creative, episode or show without the
 * listener-level rows (concept section 14).
 *
 * No listener key survives this: each entry is a count over listeners. The entries sum to the
 * measurement's totals exactly, which the record operation checks again, and are sorted, so
 * the same measurement always gives the same breakdown.
 */
export function breakdownOf(m: Pick<Measurement, 'downloads' | 'impressions'>): Breakdown {
  // None is '' here, as in `tock_final_measurement_counts`: an id is never empty, and the
  // breakdown sorts the way a report over that table does, none first.
  const idOf = (...parts: (string | null)[]) => parts.map((p) => p ?? '').join(SEP);
  const downloads = new Map<string, DownloadCount>();
  for (const d of m.downloads) {
    const entry: DownloadCount = { showId: d.showId ?? null, episodeId: d.episodeId, count: 0 };
    const id = idOf(entry.showId, entry.episodeId);
    (downloads.get(id) ?? downloads.set(id, entry).get(id)!).count++;
  }
  const impressions = new Map<string, ImpressionCount>();
  for (const i of m.impressions) {
    const entry: ImpressionCount = {
      showId: i.showId ?? null,
      episodeId: i.episodeId,
      campaignId: i.campaignId ?? null,
      flightId: i.flightId,
      creativeId: i.creativeId,
      count: 0,
    };
    const id = idOf(entry.showId, entry.episodeId, entry.campaignId, entry.flightId, entry.creativeId);
    (impressions.get(id) ?? impressions.set(id, entry).get(id)!).count++;
  }
  const sorted = <T>(map: Map<string, T>) => [...map.entries()].sort(([a], [b]) => byText(a, b)).map(([, v]) => v);
  return { downloads: sorted(downloads), impressions: sorted(impressions) };
}
