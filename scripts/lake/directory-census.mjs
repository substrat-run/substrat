/**
 * The walk behind `scripts/directory-lake-census.mjs`: each directory data set's census
 * (`GET /api/directory-lake/census`), page by page from `after=0` to `done`, kept as counts in a
 * state the caller saves after every page, so an interrupted walk goes on where it stopped.
 *
 * What a page names (a key, its time) is counted and dropped here: neither the state nor the table
 * holds one.
 */

export const CENSUS_STATE_VERSION = 1;

/** The most keys a page may ask for: the route's `DIRECTORY_LAKE_CENSUS_PAGE_MAX`. */
export const CENSUS_PAGE_MAX = 200;

/** How long a transient failure is waited out before the same page is asked again, per attempt. */
export const CENSUS_RETRY_DELAYS_MS = [2_000, 4_000, 8_000];

/** A state for a walk of `cp` at `before` (null: each data set's own window start). */
export function newCensusState(cp, before, now = new Date()) {
  return { version: CENSUS_STATE_VERSION, cp, before, startedAt: now.toISOString(), datasets: {} };
}

/** Why `state` is not this walk's, or null. A walk is never resumed against another plane or cut. */
export function censusStateMismatch(state, cp, before) {
  if (state.version !== CENSUS_STATE_VERSION) return `it was written by another version of this script (${state.version})`;
  if (state.cp !== cp) return `it is a walk of ${state.cp}, not ${cp}`;
  if (state.before !== before) return `it cuts at ${state.before ?? 'each window start'}, not ${before ?? 'each window start'}`;
  return null;
}

const freshProgress = () => ({
  cut: null, after: 0, done: false, pages: 0, checked: 0, missing: 0, unproven: {},
  capturing: null, backfilled: null, refused: null, stopped: null,
});

/** The verdict's cut as `before` takes it: a day-keyed data set answers a bare day. */
const cutAsInstant = (cut) => (cut.length === 10 ? `${cut}T00:00:00.000Z` : cut);

/** Whether `body` is a census page of `dataset`. A proxy's page or another route's answer is not. */
function isCensusPage(body, dataset) {
  return body?.dataset === dataset
    && Number.isInteger(body.checked) && Array.isArray(body.missing) && typeof body.done === 'boolean'
    && typeof body.verdict?.cut === 'string'
    && (dataset !== 'admin_log' || Array.isArray(body.unarchived));
}

/** A failure that would fail every other data set too: the credential, or a plane with no lake to ask. */
const stopsEverything = (status) => status === 401 || status === 403 || status === 501;
const transient = (status) => status === null || status === 408 || status === 429 || (status >= 500 && status !== 501);

/**
 * Walk each of `datasets` to `done`. `fetchPage({ dataset, before, after, limit })` answers
 * `{ status, body }` (`status: null` when no answer came). `save()` is called after every page.
 *
 * A refused page (400: a key the lake cannot be asked for, or more versions than a page reads) is
 * asked again at half the size, so every row before the one at fault is still counted; refused at
 * one row, that data set stops. A data set that stopped is tried again by the next run, from where
 * it stopped. `maxPages` bounds the pages this run asks for.
 */
export async function runCensus({
  state, datasets, fetchPage, save, limit = CENSUS_PAGE_MAX, maxPages = Infinity,
  retryDelaysMs = CENSUS_RETRY_DELAYS_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onPage = () => {},
}) {
  let asked = 0;
  for (const dataset of datasets) {
    const progress = (state.datasets[dataset] ??= freshProgress());
    if (progress.done) continue;
    progress.stopped = null;
    let size = limit;
    let failures = 0;
    while (!progress.done) {
      if (asked >= maxPages) return { bounded: true, fatal: null };
      asked++;
      const before = progress.cut ?? state.before;
      const { status, body } = await fetchPage({ dataset, ...(before ? { before } : {}), after: progress.after, limit: size });
      if (status !== 200 || !isCensusPage(body, dataset)) {
        if (transient(status) && failures < retryDelaysMs.length) {
          await sleep(retryDelaysMs[failures++]);
          continue;
        }
        if (status === 400 && size > 1) {
          size = Math.ceil(size / 2);
          continue;
        }
        const why = status === 200
          ? 'the answer is not a census page'
          : `${status === null ? 'no answer' : `HTTP ${status}`}${body?.detail ? `: ${body.detail}` : ''}`;
        progress.stopped = `${why.slice(0, 200)} (after row ${progress.after})`;
        save();
        if (stopsEverything(status)) return { bounded: false, fatal: progress.stopped };
        break;
      }
      const next = body.next ?? progress.after;
      if (!body.done && next <= progress.after) {
        progress.stopped = `the walk does not advance (after row ${progress.after})`;
        save();
        break;
      }
      failures = 0;
      size = limit;
      // Pinned from the first answer: the window start moves with the clock, and one walk has one cut.
      progress.cut ??= state.before ?? cutAsInstant(body.verdict.cut);
      progress.after = next;
      progress.done = body.done;
      progress.pages++;
      progress.checked += body.checked;
      progress.missing += body.missing.length;
      for (const { reason } of body.unarchived ?? []) progress.unproven[reason] = (progress.unproven[reason] ?? 0) + 1;
      progress.capturing = body.verdict.capturing;
      progress.backfilled = body.verdict.backfilledAt !== null;
      progress.refused = body.verdict.refused;
      save();
      onPage(dataset, progress);
    }
  }
  return { bounded: false, fatal: null };
}

const walkState = (p) => {
  if (p === undefined) return 'not started';
  if (p.stopped) return 'STOPPED';
  if (!p.done) return 'partial';
  return p.checked === 0 ? 'done, no rows' : 'done';
};

const unprovenCount = (p) => Object.values(p.unproven).reduce((a, b) => a + b, 0);

/** The table of counts, then one line per data set that has something to say beside its numbers. */
export function censusReport(state, datasets) {
  const header = ['data set', 'walk', 'captures', 'backfilled', 'prune verdict', 'rows checked', 'lake lacks', 'unproven'];
  const yesNo = (v) => (v === null ? '-' : v ? 'yes' : 'NO');
  const rows = datasets.map((dataset) => {
    const p = state.datasets[dataset];
    if (!p || p.pages === 0) return [dataset, walkState(p), '-', '-', '-', '-', '-', '-'];
    return [
      dataset, walkState(p), yesNo(p.capturing), yesNo(p.backfilled), p.refused ?? 'allows',
      String(p.checked), String(p.missing), dataset === 'admin_log' ? String(unprovenCount(p)) : '-',
    ];
  });
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (cells) => cells.map((c, i) => (i < 5 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('  ').trimEnd();
  const notes = [];
  for (const dataset of datasets) {
    const p = state.datasets[dataset];
    if (!p) continue;
    if (p.cut) notes.push(`${dataset}: rows before ${p.cut}`);
    if (unprovenCount(p) > 0) notes.push(`${dataset}: unproven ${Object.entries(p.unproven).map(([r, n]) => `${r} ${n}`).join(', ')}`);
    if (p.stopped) notes.push(`${dataset}: STOPPED, ${p.stopped}`);
  }
  // A walk already at its end is answered from what was kept, so say how old the counts may be.
  const since = `counted since ${state.startedAt}`;
  return [line(header), ...rows.map(line), '', since, ...notes].join('\n').trimEnd();
}

/** Whether every one of `datasets` was walked to its end. Says nothing about what was counted. */
export const censusComplete = (state, datasets) => datasets.every((d) => state.datasets[d]?.done === true);
