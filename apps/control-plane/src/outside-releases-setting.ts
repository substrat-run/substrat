/**
 * #2614: releases are not read here although the bucket that keeps them is bound, because
 * `OUTSIDE_CONNECTOR_RELEASES` is not `on`. A connection pinned to an approved release is then neither
 * written (its relay refuses) nor delivered to, and its queued events wait.
 */
export const outsideConnectorReleasesStopped = (env: { OUTSIDE_CONNECTOR_RELEASES?: string; STORE_RELEASES?: unknown }): boolean =>
  env.STORE_RELEASES !== undefined && env.STORE_RELEASES !== null && env.OUTSIDE_CONNECTOR_RELEASES !== 'on';

/** Providers whose waiting events were said once in this isolate. */
const stoppedSaid = new Set<string>();

type Live = readonly { releaseDigest?: string | null }[];

/**
 * The drain's handler for an outside connector's event while releases are stopped. An event waits only where the
 * scope's vertical has a live connection to the provider that runs a release; any other settles as an unknown kind,
 * as before. A lookup that fails throws, which the drain keeps pending: waiting is right when it is not known.
 */
export const stoppedOutsideHandler =
  <T>(kind: string, provider: string, live: (ctx: { tenantId: T; vertical: string }) => Promise<Live>, warn: (line: string) => void = console.warn) =>
  async (ctx: { tenantId: T; vertical: string }): Promise<{ status: 'failed'; error: string } | { status: 'deferred' }> => {
    if (!(await live(ctx)).some((c) => c.releaseDigest)) return { status: 'failed', error: `no handler for platform-request kind '${kind}'` };
    if (!stoppedSaid.has(provider)) {
      stoppedSaid.add(provider);
      warn(JSON.stringify({ event: 'outside-connector.events-waiting', provider, reason: 'releases are not read here (OUTSIDE_CONNECTOR_RELEASES is not on)' }));
    }
    return { status: 'deferred' };
  };
