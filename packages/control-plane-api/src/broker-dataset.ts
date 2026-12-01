/**
 * #3628: whether the control plane's broker dataset setting (`BROKER_ANALYTICS_DATASET`) is one it
 * can use, judged once for both halves that take it — the uploader binding it on every pushed script
 * as `SUBSTRAT_BROKER_TELEMETRY`, and the trace read taking a trace's deliveries from it.
 *
 * A setting is only ever one of three things, and the halves agree because they read the same
 * answer: unset (neither binds nor reads), ready (both take the same name), or refused (neither,
 * with a reason). Refusing before either half matters for the bind more than the read: the reader
 * already refuses a name that is not an identifier, per query, but the uploader hands the name to
 * Cloudflare with every push, so a typo there would be in every app's metadata — and a name another
 * writer already uses would put broker points among that writer's rows, where each side reads the
 * other's as its own.
 *
 * Dependency-free on purpose: `tools/broker-dataset-preflight.mts` imports this source to hold the
 * committed `wrangler.jsonc` to the same rule before a deploy would.
 */

/**
 * An Analytics Engine dataset name the platform will splice into SQL: a bare identifier. The name is
 * not a bound value and cannot be quoted into place, so this is the only defence (`aeDataset`).
 */
export const AE_DATASET_NAME = /^[A-Za-z0-9_]{1,64}$/;

export type BrokerDatasetReadiness =
  | { state: 'unset' }
  | { state: 'ready'; dataset: string }
  | { state: 'refused'; reason: string };

/**
 * Judge the broker dataset setting. `taken` names the datasets other writers already use, keyed by
 * what writes each (`ROUTER_ANALYTICS_DATASET`, or a binding in another worker's config); an unset
 * entry is skipped. Blank is unset, so a stray space can neither bind a dataset nobody reads nor read
 * one nobody writes. Names are compared without case, so a refusal never rests on a spelling the
 * platform might fold.
 */
export function brokerDatasetReadiness(
  setting: string | undefined,
  taken: Readonly<Record<string, string | undefined>> = {},
): BrokerDatasetReadiness {
  const dataset = setting?.trim();
  if (!dataset) return { state: 'unset' };
  if (!AE_DATASET_NAME.test(dataset)) {
    return { state: 'refused', reason: 'the name is not a bare Analytics Engine dataset name (letters, digits and _, at most 64)' };
  }
  for (const [writer, other] of Object.entries(taken)) {
    if (other?.trim() && other.trim().toLowerCase() === dataset.toLowerCase()) {
      return { state: 'refused', reason: `the dataset is already written by ${writer}` };
    }
  }
  return { state: 'ready', dataset };
}

/** The control plane's own dataset settings another writer fills, which the broker's must not name. */
export function controlPlaneDatasetsTaken(env: {
  ROUTER_ANALYTICS_DATASET?: string;
  CONNECTOR_ANALYTICS_DATASET?: string;
  SCOPE_WORK_DATASET?: string;
}): Record<string, string | undefined> {
  return {
    ROUTER_ANALYTICS_DATASET: env.ROUTER_ANALYTICS_DATASET,
    CONNECTOR_ANALYTICS_DATASET: env.CONNECTOR_ANALYTICS_DATASET,
    SCOPE_WORK_DATASET: env.SCOPE_WORK_DATASET,
  };
}
