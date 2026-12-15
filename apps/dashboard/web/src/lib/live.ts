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

/** As often as `useAutoRefresh` asks for the lists that are not read this way yet. */
const POLL_EVERY_MS = 30_000;
/**
 * The failure record: each of these asks the control plane for hundreds of rows, and nobody waits for
 * them by the second. Opening the panel, coming back to the tab and a write here ask for them at once.
 */
const SELDOM = new Set<string>(['listDeploymentIssues', 'listDeploymentFailures'] satisfies (keyof typeof reads)[]);
const SELDOM_EVERY_MS = 300_000;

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
  // A connection has one clock, so the reads that are asked for seldom have a connection of their own.
  const usual = connect(client, { pollEveryMs: POLL_EVERY_MS, signals: false });
  const seldom = connect(client, { pollEveryMs: SELDOM_EVERY_MS, signals: false });
  const both = (what: 'stale' | 'close') => () => [usual, seldom].forEach((c) => c[what]());
  connection = { live: (read) => (SELDOM.has(read.method) ? seldom : usual).live(read), stale: both('stale'), close: both('close') };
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
