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

/** The UTC hour a time falls in, as the ISO string Cloudflare's `datetimeHour` spells it. */
export function hourOf(time) {
  const ms = typeof time === 'number' ? time : Date.parse(time);
  if (!Number.isFinite(ms)) throw new Error(`not a time: ${time}`);
  return new Date(Math.floor(ms / HOUR_MS) * HOUR_MS).toISOString();
}

const sameHour = (a, b) => Date.parse(a) === Date.parse(b);

/**
 * @param {{ rows: { namespace: string, hour: string, rowsRead: number }[], switchedAt: string, now?: string, rule?: Partial<typeof DEFAULT_RULE> }} input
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
  for (const r of rows) {
    const key = `${r.namespace}\u0000${hourOf(r.hour)}`;
    readBy.set(key, (readBy.get(key) ?? 0) + Number(r.rowsRead));
  }
  const read = (namespace, hour) => readBy.get(`${namespace}\u0000${hour}`) ?? 0;
  const namespaces = [...new Set(rows.map((r) => r.namespace))].sort();
  const out = {};
  let stop = false;
  for (const namespace of namespaces) {
    const baseline = read(namespace, baselineHour);
    const against = Math.max(baseline, rule.floor);
    const ceiling = rule.aboveBaseline.includes(namespace) ? baseline + rule.ceiling : rule.ceiling;
    const hours = [];
    for (let t = Date.parse(firstHour); t <= Date.parse(lastHour); t += HOUR_MS) {
      const hour = new Date(t).toISOString();
      const rowsRead = read(namespace, hour);
      const reasons = [];
      if (rowsRead > ceiling) reasons.push(`over ${ceiling.toLocaleString('en-US')} rows an hour${ceiling > rule.ceiling ? ' (the hour before plus the ceiling)' : ''}`);
      if (rowsRead > rule.factor * against) reasons.push(`over ${rule.factor}× the hour before the switch (${baseline.toLocaleString('en-US')}${against > baseline ? `, counted as ${against.toLocaleString('en-US')}` : ''})`);
      hours.push({ hour, rowsRead, partial: sameHour(hour, lastHour), ratio: baseline > 0 ? rowsRead / baseline : null, verdict: reasons.length > 0 ? 'stop' : 'ok', reasons });
      if (reasons.length > 0) stop = true;
    }
    out[namespace] = { baseline, hours };
  }
  return { rule, switchedAt, baselineHour, stop, namespaces: out };
}

/** A verdict as the lines the script prints. */
export function report(verdict) {
  const lines = [`switched at ${verdict.switchedAt}; baseline hour ${verdict.baselineHour}; rule: ${verdict.rule.factor}× baseline (at least ${verdict.rule.floor.toLocaleString('en-US')}) or ${verdict.rule.ceiling.toLocaleString('en-US')} rows an hour`];
  for (const [namespace, { baseline, hours }] of Object.entries(verdict.namespaces)) {
    lines.push('', `${namespace}  (hour before the switch: ${baseline.toLocaleString('en-US')} rows read)`);
    for (const h of hours) {
      const ratio = h.ratio === null ? '' : `  ${h.ratio.toFixed(1)}×`;
      lines.push(`  ${h.hour}${h.partial ? ' (so far)' : ''}  ${h.rowsRead.toLocaleString('en-US').padStart(15)}${ratio}  ${h.verdict === 'stop' ? `STOP — ${h.reasons.join('; ')}` : 'ok'}`);
    }
  }
  lines.push('', verdict.stop ? 'STOP: turn off the switch you just turned on.' : 'Within the rule.');
  return lines;
}
