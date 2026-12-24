/**
 * K-68 step A1 (c): the stop rule for a directory-split switch, as a function.
 *
 * After each switch is turned on in an environment (`DIRECTORY_MIRROR`, `…_BACKFILL`, `…_VERIFY`,
 * `…_TENANT_SUMMARY`, `…_INSTALL_INDEX`, `…_CONNECTION_LOOKUP`, `LOGIN_TEAMS_FROM_KV`, `…_CUTOVER`,
 * `…_AUTHORITY`), `scripts/directory-switch-watch.mjs` reads the rows each Durable Object namespace read
 * per hour (`durableObjectsPeriodicGroups`) and asks this: did the switch just turned on make the hour
 * dearer than the owner's rule allows. The rule is the owner's (2026-12-21): STOP when an hour reads
 * more than `factor` (10) times the hour before the switch, or more than `ceiling` (50 million) rows.
 * STOP means one thing: turn off the switch just turned on. 2.5 billion rows an hour went unseen for two
 * days in December 2026 (#4927); this is what would have caught it in the first hour.
 *
 * Beside the rule, and judged by nothing: what each hour cost. Rows read are the cheapest thing a
 * Durable Object bills and the only thing the rule holds; a switch that writes (the mirror writes every
 * changed row again in an object) costs a thousand times more per row written, and an hour of either can
 * be read here in US dollars, with the calls that made it, the CPU each call took and the most memory an
 * isolate held. Each is optional in the rows: one Cloudflare did not answer is `null`, never 0.
 *
 * Pure: rows in, verdict out. The script fetches, prints and sets the exit code.
 */

/** The namespaces of the directory split, by the class that backs each. */
export const WATCHED_CLASSES = ['ControlPlaneDO', 'TenantDirectoryDO', 'DirectoryRegistryDO', 'AppInstallIndexDO'];

/**
 * `factor` and `ceiling` are the owner's. `floor` is the one thing added, and `0` gives the rule as the
 * owner wrote it: a namespace's baseline counts as at least `floor` rows an hour. Without it a namespace
 * the switch brings to life (a tenant object reads nothing before its mirror is on) has a baseline near
 * zero, so any hour of work would be "more than 10 times" it; with it, such a namespace is held to the
 * ceiling, which is where a cost leak shows anyway (at 0.001 USD per million rows, 5 million is half a cent).
 *
 * `aboveBaseline` names the namespaces held to the ceiling ABOVE their own hour before (agreed 2026-12-21):
 * the directory itself (`ControlPlaneDO`) reads 15 to 90 million rows an hour with every switch off, so a
 * flat 50 million would STOP every hour; what a switch may add to it is the 50 million.
 */
export const DEFAULT_RULE = { factor: 10, ceiling: 50_000_000, floor: 5_000_000, aboveBaseline: ['ControlPlaneDO'] };

/**
 * The classes that must exist for a verdict to mean anything. A namespace the list leaves out is judged as
 * reading nothing, so missing one of these is an error, never a pass: in December 2026 a paged list that
 * stopped at its first page hid both directory objects, and the watch would have called a STOP "ok".
 * `AppInstallIndexDO` is left out because a deploy binds it before any object of it exists.
 */
export const REQUIRED_CLASSES = ['ControlPlaneDO', 'TenantDirectoryDO', 'DirectoryRegistryDO'];

export const HOUR_MS = 3_600_000;

/**
 * Cloudflare's list prices for a Durable Object past the monthly allowance (Workers Paid,
 * developers.cloudflare.com/durable-objects/platform/pricing, read 2026-12-24): per row read, per row
 * written, per GB-s of duration, per request. The included allowance is not subtracted, so a figure here
 * is what the hour costs at the margin, which is what a switch adds.
 */
export const PRICE_USD = { rowsRead: 0.001 / 1e6, rowsWritten: 1.0 / 1e6, durationGbS: 12.5 / 1e6, requests: 0.15 / 1e6 };

/** An isolate holds 128 MB (Workers limits); the directory backup ran out of it twice (#2868). */
export const ISOLATE_MEMORY_BYTES = 128 * 1024 * 1024;
/** The share of it at which an hour is marked: noted, never a STOP (the rule is the owner's). */
export const MEMORY_MARK = 0.75;

/** The figures an hour may carry beside `rowsRead`: summed over objects, except memory, which is the largest. */
const SUMMED = ['rowsWritten', 'durationGbS', 'requests', 'cpuTimeUs'];
const LARGEST = ['memoryP999'];

/** The UTC hour a time falls in, as the ISO string Cloudflare's `datetimeHour` spells it. */
export function hourOf(time) {
  const ms = typeof time === 'number' ? time : Date.parse(time);
  if (!Number.isFinite(ms)) throw new Error(`not a time: ${time}`);
  return new Date(Math.floor(ms / HOUR_MS) * HOUR_MS).toISOString();
}

const sameHour = (a, b) => Date.parse(a) === Date.parse(b);

/**
 * @param {{ rows: { namespace: string, hour: string, rowsRead: number, rowsWritten?: number, durationGbS?: number, requests?: number, cpuTimeUs?: number, memoryP999?: number }[], switchedAt: string, now?: string, rule?: Partial<typeof DEFAULT_RULE> }} input
 *   `rows`: one per namespace and hour, or several (per object) that are summed. A namespace and hour with
 *   no row read nothing: Cloudflare returns no group for it.
 * @returns the baseline hour, and per namespace each hour from the switch's own hour to now with its verdict.
 */
export function judge({ rows, switchedAt, now = new Date().toISOString(), rule: given = {} }) {
  const rule = { ...DEFAULT_RULE, ...given };
  const firstHour = hourOf(switchedAt);
  const baselineHour = new Date(Date.parse(firstHour) - HOUR_MS).toISOString();
  const lastHour = hourOf(now);
  if (Date.parse(lastHour) < Date.parse(firstHour)) throw new Error('the switch is dated after now');
  const readBy = new Map();
  const extraBy = new Map();
  // A figure no row carries was not read at all (null); one some row carries is 0 where an hour has none.
  const answered = new Set([...SUMMED, ...LARGEST].filter((f) => rows.some((r) => r[f] !== undefined && r[f] !== null)));
  for (const r of rows) {
    const key = `${r.namespace}\u0000${hourOf(r.hour)}`;
    readBy.set(key, (readBy.get(key) ?? 0) + Number(r.rowsRead ?? 0));
    const extra = extraBy.get(key) ?? {};
    for (const f of SUMMED) if (r[f] !== undefined && r[f] !== null) extra[f] = (extra[f] ?? 0) + Number(r[f]);
    for (const f of LARGEST) if (r[f] !== undefined && r[f] !== null) extra[f] = Math.max(extra[f] ?? 0, Number(r[f]));
    extraBy.set(key, extra);
  }
  const read = (namespace, hour) => readBy.get(`${namespace}\u0000${hour}`) ?? 0;
  const figures = (namespace, hour) => {
    const extra = extraBy.get(`${namespace}\u0000${hour}`) ?? {};
    const out = {};
    for (const f of [...SUMMED, ...LARGEST]) out[f] = answered.has(f) ? (extra[f] ?? 0) : null;
    return out;
  };
  const usdOf = (rowsRead, f) =>
    rowsRead * PRICE_USD.rowsRead + (f.rowsWritten ?? 0) * PRICE_USD.rowsWritten + (f.durationGbS ?? 0) * PRICE_USD.durationGbS + (f.requests ?? 0) * PRICE_USD.requests;
  const costed = ['rowsRead', ...['rowsWritten', 'durationGbS', 'requests'].filter((f) => answered.has(f))];
  const namespaces = [...new Set(rows.map((r) => r.namespace))].sort();
  const out = {};
  let stop = false;
  for (const namespace of namespaces) {
    const baseline = read(namespace, baselineHour);
    const baselineUsd = usdOf(baseline, figures(namespace, baselineHour));
    const against = Math.max(baseline, rule.floor);
    const ceiling = rule.aboveBaseline.includes(namespace) ? baseline + rule.ceiling : rule.ceiling;
    const hours = [];
    for (let t = Date.parse(firstHour); t <= Date.parse(lastHour); t += HOUR_MS) {
      const hour = new Date(t).toISOString();
      const rowsRead = read(namespace, hour);
      const reasons = [];
      if (rowsRead > ceiling) reasons.push(`over ${ceiling.toLocaleString('en-US')} rows an hour${ceiling > rule.ceiling ? ' (the hour before plus the ceiling)' : ''}`);
      if (rowsRead > rule.factor * against) reasons.push(`over ${rule.factor}× the hour before the switch (${baseline.toLocaleString('en-US')}${against > baseline ? `, counted as ${against.toLocaleString('en-US')}` : ''})`);
      const f = figures(namespace, hour);
      const perCall = (v) => (v === null || !f.requests ? null : v / f.requests);
      const notes = [];
      if (f.memoryP999 !== null && f.memoryP999 > MEMORY_MARK * ISOLATE_MEMORY_BYTES) {
        notes.push(`memory p99.9 ${mb(f.memoryP999)} MB, over ${Math.round(MEMORY_MARK * 100)} % of the ${mb(ISOLATE_MEMORY_BYTES)} MB isolate`);
      }
      hours.push({
        hour, rowsRead, ...f, partial: sameHour(hour, lastHour), ratio: baseline > 0 ? rowsRead / baseline : null,
        rowsReadPerCall: perCall(rowsRead), cpuMsPerCall: f.cpuTimeUs === null ? null : perCall(f.cpuTimeUs / 1000),
        usd: usdOf(rowsRead, f), verdict: reasons.length > 0 ? 'stop' : 'ok', reasons, notes,
      });
      if (reasons.length > 0) stop = true;
    }
    out[namespace] = { baseline, baselineUsd, hours };
  }
  return { rule, switchedAt, baselineHour, stop, namespaces: out, cost: costOf(out, costed) };
}

const mb = (bytes) => Math.round(bytes / (1024 * 1024));

/**
 * What the switch adds a day, from the last complete hour of each namespace against its hour before the
 * switch, times 24. Null until an hour after the switch's own has ended: the switch's hour is part
 * before and part after, and the current hour is partial.
 */
function costOf(namespaces, counted) {
  let hourUsd = 0;
  let addedUsd = 0;
  let hour = null;
  for (const { baselineUsd, hours } of Object.values(namespaces)) {
    const last = hours.filter((h) => !h.partial).slice(1).at(-1);
    if (!last) return { hour: null, usdPerDay: null, addedUsdPerDay: null, counted };
    hour = last.hour;
    hourUsd += last.usd;
    addedUsd += last.usd - baselineUsd;
  }
  return { hour, usdPerDay: hourUsd * 24, addedUsdPerDay: addedUsd * 24, counted };
}

const usd = (v) => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)} USD`;

/** A verdict as the lines the script prints. */
export function report(verdict) {
  const lines = [`switched at ${verdict.switchedAt}; baseline hour ${verdict.baselineHour}; rule: ${verdict.rule.factor}× baseline (at least ${verdict.rule.floor.toLocaleString('en-US')}) or ${verdict.rule.ceiling.toLocaleString('en-US')} rows an hour`];
  for (const [namespace, { baseline, baselineUsd, hours }] of Object.entries(verdict.namespaces)) {
    lines.push('', `${namespace}  (hour before the switch: ${baseline.toLocaleString('en-US')} rows read, ${usd(baselineUsd)})`);
    for (const h of hours) {
      const ratio = h.ratio === null ? '' : `  ${h.ratio.toFixed(1)}×`;
      lines.push(`  ${h.hour}${h.partial ? ' (so far)' : ''}  ${h.rowsRead.toLocaleString('en-US').padStart(15)}${ratio}  ${h.verdict === 'stop' ? `STOP — ${h.reasons.join('; ')}` : 'ok'}`);
      const more = [
        h.rowsWritten === null ? null : `written ${h.rowsWritten.toLocaleString('en-US')}`,
        h.requests === null ? null : `calls ${h.requests.toLocaleString('en-US')}`,
        h.rowsReadPerCall === null ? null : `read/call ${Math.round(h.rowsReadPerCall).toLocaleString('en-US')}`,
        h.cpuMsPerCall === null ? null : `cpu/call ${h.cpuMsPerCall.toFixed(1)} ms`,
        h.memoryP999 === null ? null : `memory p99.9 ${mb(h.memoryP999)} MB`,
        usd(h.usd),
      ].filter((x) => x !== null);
      lines.push(`      ${more.join(' · ')}`);
      for (const n of h.notes ?? []) lines.push(`      NOTE — ${n}`);
    }
  }
  const c = verdict.cost;
  if (c) {
    lines.push(
      '',
      c.hour === null
        ? 'Cost a day: not yet (wait for an hour after the switch\'s own to end).'
        : `Cost a day, from ${c.hour} × 24 (${c.counted.join(', ')}): ${usd(c.usdPerDay)}, of which the switch adds ${usd(c.addedUsdPerDay)}.`,
    );
  }
  lines.push('', verdict.stop ? 'STOP: turn off the switch you just turned on.' : 'Within the rule.');
  return lines;
}
