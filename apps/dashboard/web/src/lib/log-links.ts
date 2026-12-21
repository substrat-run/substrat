import type { ReleaseMarker } from './api';
import { obsPath } from './router';

/**
 * The way from a chart to the logs: one address that names the app, the period and, where a
 * version was marked, the version. All of it is in the URL, so a link can be shared and
 * reloaded.
 *
 * The log reads have no version filter. A version in the address says which release the
 * period was chosen for; the period is what is read.
 */
export function logsPath(app: string, period: { from: string; to: string }, version?: string | null): string {
  return obsPath({ app, view: 'logs', from: period.from, to: period.to, ...(version ? { version } : {}) });
}

/** A stretch of time one version was live for. */
export interface LiveSpan {
  version: string;
  versionId: string;
  from: string;
  to: string;
}

/**
 * The stretches each version was live for inside a window, from that window's go-live
 * markers and the version that was live when it opened. Without the latter, nothing is
 * claimed before the first go-live.
 */
export function liveSpans(
  markers: ReleaseMarker[],
  window: { from: string; to: string },
  liveAtStart?: { version: string; versionId: string },
): LiveSpan[] {
  const live = markers
    .filter((m) => m.kind === 'went-live' && Date.parse(m.at) < Date.parse(window.to))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  // A go-live at the very instant the window opens leaves nothing before it to span.
  if (liveAtStart && (!live[0] || Date.parse(live[0].at) > Date.parse(window.from))) {
    live.unshift({ kind: 'went-live', at: window.from, ...liveAtStart });
  }
  const spans = live.map((m, i) => ({
    version: m.version,
    versionId: m.versionId,
    from: new Date(Math.max(Date.parse(m.at), Date.parse(window.from))).toISOString(),
    to: new Date(Date.parse(live[i + 1]?.at ?? window.to)).toISOString(),
  }));
  // A read may mark go-lives from just before the window (its first bucket starts there):
  // a version replaced before the window opened did not run in it.
  return spans.filter((s) => Date.parse(s.to) > Date.parse(s.from));
}

/** The one version that was live for the whole of `period`, or null when none, or more than one, was. */
export function versionDuring(spans: LiveSpan[], period: { from: string; to: string }): string | null {
  const span = spans.find((s) => Date.parse(s.from) <= Date.parse(period.from) && Date.parse(period.to) <= Date.parse(s.to));
  // '—' is the label of a promotion the registry no longer names.
  return span && span.version !== '—' ? span.version : null;
}
