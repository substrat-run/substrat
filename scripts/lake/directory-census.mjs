/**
 * The walk behind `scripts/directory-lake-census.mjs`: each directory data set's census
 * (`GET /api/directory-lake/census`), page by page from `after=0` to `done`, kept as counts in a
 * state the caller saves after every page, so an interrupted walk goes on where it stopped.
 *
 * What a page names (a key, its time) is counted and dropped here: neither the state nor the table
 * holds one.
 *
 * Each page with rows costs one lake query, so a data set is first asked for the page after the last
 * rowid there can be: it has no rows, asks the lake nothing, and answers whether the data set
 * captures. One that does not is left uncounted.
 */

export const CENSUS_STATE_VERSION = 1;

/** The most keys a page may ask for: the route's `DIRECTORY_LAKE_CENSUS_PAGE_MAX`. */
export const CENSUS_PAGE_MAX = 200;

/** How long a transient failure is waited out before the same page is asked again, per attempt. */
export const CENSUS_RETRY_DELAYS_MS = [2_000, 4_000, 8_000];

/** A rowid past every row: the page after it is empty, so it reads the verdict and asks the lake nothing. */
export const CENSUS_PROBE_AFTER = Number.MAX_SAFE_INTEGER;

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
  cut: null, after: 0, done: false, pages: 0, lakeQueries: 0, checked: 0, missing: 0, unproven: {},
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

/** What a page's verdict says about its data set, and the cut the walk keeps from the first answer. */
function noteVerdict(progress, verdict, before) {
  // Pinned: the window start moves with the clock, and one walk has one cut.
  progress.cut ??= before ?? cutAsInstant(verdict.cut);
  progress.capturing = verdict.capturing;
  progress.backfilled = verdict.backfilledAt !== null;
  progress.refused = verdict.refused;
}

/**
 * Walk each of `datasets` to `done`. `fetchPage({ dataset, before, after, limit })` answers
 * `{ status, body }` (`status: null` when no answer came). `save()` is called after every page.
 *
 * A data set that captures nothing is not walked: what the lake lacks of it is not a loss. It is
 * asked again by the next run. A refused page (400: a key the lake cannot be asked for, or more
 * versions than a page reads) is asked again at half the size, so every row before the one at fault
 * is still counted; refused at one row, that data set stops. A data set that stopped is tried again
 * by the next run, from where it stopped. `maxPages` bounds the counting pages this run asks for.
 */
export async function runCensus({
  state, datasets, fetchPage, save, limit = CENSUS_PAGE_MAX, maxPages = Infinity,
  retryDelaysMs = CENSUS_RETRY_DELAYS_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onPage = () => {},
}) {
  /** One page, waiting out what may pass. `page` is null when the answer is not one. */
  const ask = async (query) => {
    for (let failures = 0; ; failures++) {
      const { status, body } = await fetchPage(query);
      if (status === 200 && isCensusPage(body, query.dataset)) return { status, page: body };
      if (!transient(status) || failures >= retryDelaysMs.length) return { status, page: null, detail: body?.detail };
      await sleep(retryDelaysMs[failures]);
    }
  };
  let asked = 0;
  for (const dataset of datasets) {
    let progress = (state.datasets[dataset] ??= freshProgress());
    if (progress.done) continue;
    progress.stopped = null;
    const before = () => progress.cut ?? state.before;
    const query = (after, size) => ({ dataset, ...(before() ? { before: before() } : {}), after, limit: size });
    /** Keep why this data set stopped; whether that stops the others too. */
    const stop = ({ status, detail }, why) => {
      const said = why ?? (status === 200
        ? 'the answer is not a census page'
        : `${status === null ? 'no answer' : `HTTP ${status}`}${detail ? `: ${detail}` : ''}`);
      progress.stopped = `${said.slice(0, 200)} (after row ${progress.after})`;
      save();
      return stopsEverything(status);
    };
    /** Drop what was counted: a capture switched on again starts its backfill over. */
    const leaveUncounted = (verdict) => {
      progress = state.datasets[dataset] = freshProgress();
      noteVerdict(progress, verdict, state.before);
      save();
    };

    if (progress.pages === 0) {
      const probe = await ask(query(CENSUS_PROBE_AFTER, 1));
      if (!probe.page) {
        if (stop(probe)) return { bounded: false, fatal: progress.stopped };
        continue;
      }
      if (!probe.page.verdict.capturing) {
        leaveUncounted(probe.page.verdict);
        continue;
      }
      noteVerdict(progress, probe.page.verdict, state.before);
      save();
    }

    let size = limit;
    while (!progress.done) {
      if (asked >= maxPages) return { bounded: true, fatal: null };
      asked++;
      const answer = await ask(query(progress.after, size));
      const { page } = answer;
      if (!page) {
        if (answer.status === 400 && size > 1) {
          size = Math.ceil(size / 2);
          continue;
        }
        if (stop(answer)) return { bounded: false, fatal: progress.stopped };
        break;
      }
      if (!page.verdict.capturing) {
        leaveUncounted(page.verdict);
        break;
      }
      const next = page.next ?? progress.after;
      if (!page.done && next <= progress.after) {
        stop(answer, 'the walk does not advance');
        break;
      }
      size = limit;
      noteVerdict(progress, page.verdict, state.before);
      progress.after = next;
      progress.done = page.done;
      progress.pages++;
      // A page with no rows asks the lake nothing.
      if (page.checked > 0) progress.lakeQueries++;
      progress.checked += page.checked;
      progress.missing += page.missing.length;
      for (const { reason } of page.unarchived ?? []) progress.unproven[reason] = (progress.unproven[reason] ?? 0) + 1;
      save();
      onPage(dataset, progress);
    }
  }
  return { bounded: false, fatal: null };
}

const walkState = (p) => {
  if (p.stopped) return 'STOPPED';
  if (p.capturing === false) return 'not capturing';
  if (!p.done) return 'partial';
  return p.checked === 0 ? 'done, no rows' : 'done';
};

const unprovenCount = (p) => Object.values(p.unproven).reduce((a, b) => a + b, 0);

/** The table of counts, then one line per data set that has something to say beside its numbers. */
export function censusReport(state, datasets) {
  const header = [
    'data set', 'walk', 'captures', 'backfilled', 'prune verdict', 'rows checked', 'lake lacks', 'unproven', 'lake queries',
  ];
  const yesNo = (v) => (v ? 'yes' : 'NO');
  const rows = datasets.map((dataset) => {
    const p = state.datasets[dataset];
    if (!p) return [dataset, 'not started', '-', '-', '-', '-', '-', '-', '-'];
    const verdict = p.capturing === null ? ['-', '-', '-'] : [yesNo(p.capturing), yesNo(p.backfilled), p.refused ?? 'allows'];
    const counts = p.pages === 0
      ? ['-', '-', '-']
      : [String(p.checked), String(p.missing), dataset === 'admin_log' ? String(unprovenCount(p)) : '-'];
    return [dataset, walkState(p), ...verdict, ...counts, String(p.lakeQueries)];
  });
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (cells) => cells.map((c, i) => (i < 5 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('  ').trimEnd();
  const queries = datasets.reduce((n, d) => n + (state.datasets[d]?.lakeQueries ?? 0), 0);
  const notes = [
    // A walk already at its end is answered from what was kept, so say how old the counts may be.
    `counted since ${state.startedAt}`,
    `lake queries answered: ${queries}. Each asks for one page's keys (rows checked); what it scans is not reported.`,
  ];
  for (const dataset of datasets) {
    const p = state.datasets[dataset];
    if (!p) continue;
    if (p.pages > 0) notes.push(`${dataset}: rows before ${p.cut}`);
    if (unprovenCount(p) > 0) notes.push(`${dataset}: unproven ${Object.entries(p.unproven).map(([r, n]) => `${r} ${n}`).join(', ')}`);
    if (p.stopped) notes.push(`${dataset}: STOPPED, ${p.stopped}`);
  }
  return [line(header), ...rows.map(line), '', ...notes].join('\n');
}

/** Whether every one of `datasets` was walked to its end or captures nothing. Says nothing of the counts. */
export const censusComplete = (state, datasets) => datasets.every((d) => {
  const p = state.datasets[d];
  return p !== undefined && !p.stopped && (p.done || p.capturing === false);
});
