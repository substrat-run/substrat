/**
 * #3472: whether the control plane's delivery-events stream setting (`BROKER_DELIVERY_LAKE_STREAM`)
 * is one the uploader may bind on every pushed script as `SUBSTRAT_BROKER_DELIVERY_LAKE`, the
 * Pipelines stream each app's delivery broker ships its own delivery events through
 * (`packages/kernel/src/broker-delivery-events.ts`).
 *
 * The setting is `<stream id>@<schema identity>`: the stream's 32-hex id, as `lake-provision --lake
 * delivery` prints it, and the identity of the schema that stream was created from
 * (`scripts/lake/schema-identity.mjs`), which the same run prints beside it once it has checked the
 * live stream against the generated file. The build carries the identity of the schema it ships
 * (`BROKER_DELIVERY_STREAM_SCHEMA_ID`, emitted by `tools/lake-schema-emit.mjs`), and the two must be
 * equal. A Pipelines stream keeps the schema it was created with and reshapes nothing it is sent, and
 * the broker deletes a row once the stream's `send` resolves, so a row shaped for another schema is
 * not one the broker would send again. A stream made before the broker's table last changed is
 * refused here, before any row reaches it, and the refusal says to provision it again.
 *
 * One of three answers, as the dataset setting's (`broker-dataset.ts`): unset (bind nothing, every
 * broker records none of its delivery events, which is #3777's design), ready (bind the id), or
 * refused (bind nothing, with the reason). Never a partial bind: an id with no identity is refused,
 * not bound on trust.
 *
 * Dependency-free on purpose: `tools/broker-delivery-lake-preflight.mts` imports this source to hold
 * the committed `wrangler.jsonc` to the same rule before a deploy would.
 */
import { BROKER_DELIVERY_STREAM_SCHEMA_ID } from './broker-delivery-stream.generated.js';

export { BROKER_DELIVERY_STREAM_SCHEMA_ID };

export const BROKER_DELIVERY_LAKE_APPS_SETTING = 'BROKER_DELIVERY_LAKE_APPS';

// Registry IDs include an optional owner slug. The preflight imports this module before build.
export const REGISTRY_APP = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\/)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** A blank selector preserves the stream setting's existing fleet-wide behavior. */
export function brokerDeliveryLakeApps(setting: unknown):
  | { state: 'all' }
  | { state: 'selected'; apps: ReadonlySet<string> }
  | { state: 'refused'; reason: string } {
  if (setting === undefined || (typeof setting === 'string' && !setting.trim())) return { state: 'all' };
  if (typeof setting !== 'string') return { state: 'refused', reason: 'expected a comma-separated list of registry app IDs' };
  const apps = new Set(setting.split(',').map((app) => app.trim()));
  if (apps.has('all') || apps.has('off') || [...apps].some((app) => !REGISTRY_APP.test(app))) {
    return { state: 'refused', reason: 'expected exact registry app IDs, such as acme/todo' };
  }
  return { state: 'selected', apps };
}

/** A Pipelines stream id: 32 lowercase hex, the form the API returns and a binding takes. */
export const PIPELINE_STREAM_ID = /^[0-9a-f]{32}$/;

/** The id `env-provision` writes for an environment that has no stream: a stand-in, never a stream. */
const PLACEHOLDER_STREAM_ID = '0'.repeat(32);

export type BrokerDeliveryLakeReadiness =
  | { state: 'unset' }
  | { state: 'ready'; stream: string; schema: string }
  | { state: 'refused'; reason: string };

/**
 * Judge the setting against the schema identity this build ships (`expected`, defaulted to the
 * generated one; a parameter so a test can hold the rule without editing a generated file). Blank is
 * unset, so a stray space binds nothing.
 */
export function brokerDeliveryLakeReadiness(
  setting: string | undefined,
  expected: string = BROKER_DELIVERY_STREAM_SCHEMA_ID,
): BrokerDeliveryLakeReadiness {
  const value = setting?.trim();
  if (!value) return { state: 'unset' };
  const at = value.indexOf('@');
  if (at < 0) {
    return {
      state: 'refused',
      reason: 'it names no schema identity: write `<stream id>@<identity>`, both as `lake-provision --lake delivery` prints them',
    };
  }
  const stream = value.slice(0, at);
  const schema = value.slice(at + 1);
  if (!PIPELINE_STREAM_ID.test(stream)) {
    return { state: 'refused', reason: 'the stream id is not a Pipelines stream id (32 lowercase hex)' };
  }
  if (stream === PLACEHOLDER_STREAM_ID) {
    return { state: 'refused', reason: 'the stream id is the placeholder an environment without a stream is given' };
  }
  if (schema !== expected) {
    return {
      state: 'refused',
      reason:
        `the stream was provisioned for schema ${schema || '(none)'}, and this build ships ${expected}: ` +
        'provision the delivery lake again (`lake-provision --lake delivery`) and set the id and identity it prints',
    };
  }
  return { state: 'ready', stream, schema };
}
