/**
 * Pages that stay current (#4454): a view names the reads it shows with `useLive`, and they are asked
 * for again while the tab is visible, when it is looked at again, and after every write made in `act`.
 * A write outside `act` refreshes nothing by itself; `refreshLive` says that something has changed.
 *
 * Do not name a read here that the control plane answers by calling the app itself (bookmarks,
 * migrations): asking on a clock would keep that app's scope awake for as long as the page is open.
 */
import { connect, start, type Connection, type LiveState, type ReadOf, type Store } from '@substrat-run/app-client';
import { queryStore, type QueryStoreOptions } from '@substrat-run/app-client/query';
import { requestFailed, requestLoading, requestOk, type RequestState } from '@substrat-run/ui';
import type { DashboardClient, reads } from './api.generated';

export { act, useLive } from '@substrat-run/app-client/react';
export { reads } from './api.generated';

/** The clock of a read this file names no other clock for. */
const POLL_EVERY_MS = 30_000;
/**
 * The clock of a read is what asking costs, not how much the page wants it fresh (#4454). Every ask is a
 * request to the control plane, and most write a row in its access log, so a read that reaches the
 * telemetry backend or hundreds of rows is asked for seldom, and one that only reads a short list often.
 * Opening a page, coming back to the tab and a write made in `act` ask for everything at once, whatever
 * the clock. Nothing is asked for while the tab is hidden: the library holds that for every clock.
 *
 * - Telemetry (traffic, health, metrics): two minutes. The worker answers these from a one-minute cache,
 *   so asking more often than that would not be fresher, only louder.
 * - The failure record and the findings inbox: five minutes. Hundreds of rows, and nobody waits for them by the second.
 * - A window that has ended (`until` named): an hour. Its answer cannot change, so the clock only keeps a
 *   long-open tab from showing a window the control plane has since dropped.
 * - Usage and billing (`readMeteredUsage`, `readPlatformUsage`): ten minutes. They are figures per closed day,
 *   rolled up once a day, and reading them sums rows in the control plane's store.
 * - Everything else: half a minute.
 */
const TELEMETRY_EVERY_MS = 120_000;
const SELDOM_EVERY_MS = 300_000;
const ENDED_EVERY_MS = 3_600_000;
const USAGE_EVERY_MS = 600_000;
const EVERY_MS: Partial<Record<keyof typeof reads, number>> = {
  fleetHealth: TELEMETRY_EVERY_MS,
  appMetrics: TELEMETRY_EVERY_MS,
  teamTraffic: TELEMETRY_EVERY_MS,
  connectorCalls: TELEMETRY_EVERY_MS,
  businessVolumes: TELEMETRY_EVERY_MS,
  publicReads: TELEMETRY_EVERY_MS,
  getAppTraffic: TELEMETRY_EVERY_MS,
  getAppOverlays: TELEMETRY_EVERY_MS,
  readMeteredUsage: USAGE_EVERY_MS,
  readPlatformUsage: USAGE_EVERY_MS,
  listDeploymentIssues: SELDOM_EVERY_MS,
  listDeploymentFailures: SELDOM_EVERY_MS,
  listFindings: SELDOM_EVERY_MS,
  listFindingRules: SELDOM_EVERY_MS,
};

const everyOf = (read: ReadOf<unknown>): number => {
  const every = EVERY_MS[read.method as keyof typeof reads];
  return every !== undefined && read.input?.until !== undefined ? ENDED_EVERY_MS : (every ?? POLL_EVERY_MS);
};

let connection: Connection | undefined;
let store: Store | undefined;

/**
 * Reads are this team's from here on. Called before a view is drawn, and once per page load: a tab
 * moves to another team by loading its page.
 */
export function goLive(team: Partial<DashboardClient>, options?: QueryStoreOptions): void {
  connection?.close();
  // The control plane answers these reads, so there is no scope to read them from together, and no
  // socket to hear from. Said here, since the library would otherwise find out by a refused request in
  // every tab.
  const client = Object.assign(Object.create(team) as object, { askReads: async () => new Response(null, { status: 404 }) });
  // A connection has one clock, so each clock a read can have gets a connection of its own, made when a
  // read first asks for it.
  const byClock = new Map<number, Connection>();
  const on = (every: number) => byClock.get(every) ?? byClock.set(every, connect(client, { pollEveryMs: every, signals: false })).get(every)!;
  const all = (what: 'stale' | 'close') => () => [...byClock.values()].forEach((c) => c[what]());
  connection = { live: (read) => on(everyOf(read)).live(read), stale: all('stale'), close: all('close') };
  store = queryStore(connection, options);
  start(store);
}

/** Something a live read shows may have changed: a write made outside `act`, or a person asking again. */
export const refreshLive = (): void => connection?.stale();

/**
 * Waits after a write for what the page shows of one read. `act` ends with the write itself, so a button
 * the new list takes away is held until this ends. It ends on an answer that could not be had, too.
 */
export async function answered(read: ReadOf<unknown>): Promise<void> {
  const shown = store!.watch(read);
  let look = (): void => {};
  const end = shown.subscribe(() => look());
  await new Promise<void>((done) => {
    look = () => {
      const state = shown.state();
      if (state.status === 'ready' ? !state.refreshing : state.status !== 'loading') done();
    };
    look();
  });
  end();
}

/** A live read as the state the views take. An answer that could not be refreshed stays an answer. */
export const requestOf = <T>(live: LiveState<T>): RequestState<T> =>
  live.status === 'ready' ? requestOk(live.data) : live.status === 'refused' || live.status === 'failed' ? requestFailed(live.error) : requestLoading();

/**
 * A live read as the views that came before `useLive` hold it: `undefined` while it is being read, `null`
 * when it could not be, the answer otherwise. A refresh that failed leaves the answer there was.
 */
export const settledOf = <T>(live: LiveState<T>): T | null | undefined =>
  live.status === 'ready' ? live.data : live.status === 'refused' || live.status === 'failed' ? null : live.status === 'loading' ? undefined : undefined;
