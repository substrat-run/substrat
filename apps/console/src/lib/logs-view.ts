import type { Api, LogsEmptyReason, RecentLogEvent, RecentLogsRead } from './api';

/**
 * What the Observability view's recent-logs card holds, and what it says about it (#2520).
 *
 * Pure, so the decisions the view makes — when the notice shows, which empty-state sentence a
 * page gets — are tested rather than read: the console has no DOM tooling, and `renderToString`
 * does not run the effects that fill the card.
 */
export interface LogsView {
  state: 'idle' | 'loading' | 'ready' | 'error';
  events: RecentLogEvent[];
  /** The plane said the page may be incomplete or missing newer lines. Only meaningful when `ready`. */
  incomplete: boolean;
  /** Why the plane says the page is empty, when it says. Only meaningful when `ready` and empty. */
  emptyReason?: LogsEmptyReason;
  error: string;
}

export const LOGS_IDLE: LogsView = { state: 'idle', events: [], incomplete: false, error: '' };

/** A read began. The lines on screen stay until it answers, as they always have. */
export const logsLoading = (prev: LogsView): LogsView => ({ ...prev, state: 'loading', incomplete: false, emptyReason: undefined });

/** A read answered: its lines, and whether the plane said they may be incomplete. */
export const logsLoaded = (read: RecentLogsRead): LogsView => ({
  state: 'ready',
  events: read.events,
  incomplete: read.incomplete,
  emptyReason: read.emptyReason,
  error: '',
});

/** A read failed. */
export const logsFailed = (prev: LogsView, error: string): LogsView => ({ ...prev, state: 'error', incomplete: false, error });

export const LOGS_INCOMPLETE_NOTICE = 'This page may be incomplete or missing newer lines.';
export const LOGS_EMPTY_COMPLETE = 'No log events in this window.';
/** An empty page that may be incomplete does not claim the window held nothing. */
export const LOGS_EMPTY_INCOMPLETE = 'No log events were found in the part of the window that could be read.';
/** An empty page the plane gave a reason for says it, and says when the reason is not known. */
export const LOGS_EMPTY_BECAUSE: Record<LogsEmptyReason, string> = {
  'not-mounted': 'No log events: this script was uploaded without the request log line.',
  'no-calls': 'No log events: no invocations of this script were counted in this window, which does not say the app had no traffic.',
  'mounted-with-calls': 'No log events, and why is not known: the script has the request log line and invocations were counted.',
  unknown: 'No log events, and why is not known.',
};

export interface LogsPanel {
  /** Show the incomplete-page notice above the table. */
  notice: boolean;
  /** The sentence of the empty row, or `null` when the page has no empty row. */
  emptyRow: string | null;
  /** Show the table's loading row. */
  loading: boolean;
  /** The failure sentence that replaces the table, or `null` when the read did not fail. */
  failure: string | null;
}

/**
 * What the card shows for a view: the notice only on an answered, incomplete page; an empty row
 * only on an answered, empty one; the loading row while a read is in flight; the failure sentence
 * (in place of the table) after a failed one. Every branch of the card is one of these.
 */
export function logsPanelOf(view: LogsView): LogsPanel {
  const ready = view.state === 'ready';
  return {
    notice: ready && view.incomplete,
    emptyRow:
      ready && view.events.length === 0
        ? view.incomplete
          ? LOGS_EMPTY_INCOMPLETE
          : view.emptyReason
            ? LOGS_EMPTY_BECAUSE[view.emptyReason]
            : LOGS_EMPTY_COMPLETE
        : null,
    loading: view.state === 'loading',
    failure: view.state === 'error' ? `Log query failed: ${view.error}` : null,
  };
}

/**
 * The transition a read ends in: the answered view, or the failed one. The read itself is the
 * caller's (`recentLogsRead` of one service); what an answer or a failure turns into is here, so
 * it is tested with a stub client rather than by mounting the view.
 */
export async function loadLogs(
  api: Pick<Api, 'recentLogsRead'>,
  query: Parameters<Api['recentLogsRead']>[0],
): Promise<(prev: LogsView) => LogsView> {
  try {
    const read = await api.recentLogsRead(query);
    return () => logsLoaded(read);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return (prev) => logsFailed(prev, message);
  }
}
