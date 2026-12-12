/**
 * How the `GET /api/reads` route hands a signal socket to a runtime that upgrades the connection
 * itself (#4591). On Cloudflare a host answers the upgrade with a 101 `Response` and this is never
 * read. On node a `Response` cannot carry a socket, so the host answers `AcceptedReadSignals` and the
 * server (`serveNode`, from `@substrat-run/vertical-host/node`) passes this hook in the request's env.
 *
 * No node import here: the route that reads it is in every worker.
 */
import type { AcceptedReadSignals } from '@substrat-run/kernel';

/** The env key `serveNode` puts the hook under. */
export const READ_SIGNALS_UPGRADE = 'substratReadSignalsUpgrade';

/** Complete the upgrade with the socket the host accepted. Answers what the route returns meanwhile. */
export type ReadSignalsUpgrade = (accepted: AcceptedReadSignals) => Response;

/** The hook in a request's env, or undefined where nothing completes the upgrade. */
export function readSignalsUpgradeOf(env: unknown): ReadSignalsUpgrade | undefined {
  if (env === null || typeof env !== 'object') return undefined;
  const hook = (env as Record<string, unknown>)[READ_SIGNALS_UPGRADE];
  return typeof hook === 'function' ? (hook as ReadSignalsUpgrade) : undefined;
}
