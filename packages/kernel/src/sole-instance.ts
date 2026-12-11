/**
 * Apart from `peer.ts` so the sweep's edges and the replay lever in `vertical-events.ts` share it
 * without `vertical-events.ts` reaching `peer.ts` (#1978): it needs nothing but the contract type.
 */
import type { VerticalResolution } from '@substrat-run/contracts';

/**
 * #1706's rule as an EDGE reads it (#3625): exactly one live install, or none chosen. A peer call
 * reaches the app's home scope among several; an edge's ends and its replay lever do not by default,
 * since a grant naming a slug cannot tell installs apart and moving delivery onto a home scope moves
 * which events deliver. A resolution that chose the home scope among several (`among`) is ambiguous
 * here, unless `homeScope` is on (the control plane's `EVENT_EDGE_HOME_SCOPE`, off by default): then
 * an edge's end is the app's home scope among several installs, as a peer call's is.
 * One function, so the sweep, the health read and the lever that moves its watermark cannot disagree.
 */
export function soleInstance(resolution: VerticalResolution, opts?: { homeScope?: boolean }): VerticalResolution {
  if (resolution.outcome !== 'resolved' || resolution.among === undefined || opts?.homeScope === true) return resolution;
  const { tenantId, vertical } = resolution.instance;
  return { outcome: 'ambiguous', tenantId, vertical, count: resolution.among };
}
