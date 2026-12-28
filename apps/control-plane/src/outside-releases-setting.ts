/**
 * #2614: releases are not read here although the bucket that keeps them is bound, because
 * `OUTSIDE_CONNECTOR_RELEASES` is not `on`. A connection pinned to an approved release is then neither
 * written (its relay refuses) nor delivered to, and its queued events wait.
 */
export const outsideConnectorReleasesStopped = (env: { OUTSIDE_CONNECTOR_RELEASES?: string; STORE_RELEASES?: unknown }): boolean =>
  env.STORE_RELEASES !== undefined && env.STORE_RELEASES !== null && env.OUTSIDE_CONNECTOR_RELEASES !== 'on';
