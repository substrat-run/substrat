/** What staff are told of the dashboard's own key (K-74). `cannot-say` is never to be read as `no`. */
const ANSWERS = ['yes', 'no', 'cannot-say'] as const;
export type DashboardKeyAnswer = (typeof ANSWERS)[number];

/** The method of the dashboard's `BillingNotices` entrypoint this asks. */
export interface DashboardKeyBinding {
  holdsDirectoryKey(actor: string): Promise<unknown>;
}

/**
 * Ask the dashboard whether it holds the key its own directory's secrets were sealed under. No dashboard
 * bound, one deployed before the method, a call that fails and any other word are all `cannot-say`.
 */
export async function askDashboardKey(dashboard: DashboardKeyBinding | undefined, actor: string): Promise<DashboardKeyAnswer> {
  try {
    const word = await dashboard?.holdsDirectoryKey(actor);
    return ANSWERS.find((a) => a === word) ?? 'cannot-say';
  } catch (e) {
    console.error(JSON.stringify({ event: 'dashboard-key.unread', detail: e instanceof Error ? e.name : 'error' }));
    return 'cannot-say';
  }
}
