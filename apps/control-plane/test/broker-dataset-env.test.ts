import { BROKER_DELIVERY_STREAM_SCHEMA_ID } from '@substrat-run/control-plane-api';
import { describe, expect, it } from 'vitest';
import { brokerDatasetReadinessOf, brokerDeliveryLakeReadinessOf, observabilityOptionsFor, wfpUploaderOptionsFor } from '../src/worker.js';

type WorkerEnv = Parameters<typeof wfpUploaderOptionsFor>[0];

/**
 * #3628: `BROKER_ANALYTICS_DATASET` is one name for two halves — the uploader binds it on every
 * pushed script, and the trace read takes the broker's deliveries from it. Whatever the setting
 * says, both halves are handed the same dataset or neither is handed one.
 */
describe('BROKER_ANALYTICS_DATASET reaches the bind and the read alike (#3628)', () => {
  const base = {
    CF_API_TOKEN: 'token',
    CF_ACCOUNT_ID: 'account',
    DISPATCH_NAMESPACE: 'substrat-verticals-test',
    ROUTER_ANALYTICS_DATASET: 'substrat_router_test',
    CONNECTOR_ANALYTICS_DATASET: 'substrat_connector_calls_test',
    SCOPE_WORK_DATASET: 'substrat_scope_work_test',
  } as unknown as WorkerEnv;
  const halves = (broker: string | undefined) => {
    const env = { ...base, BROKER_ANALYTICS_DATASET: broker } as WorkerEnv;
    return {
      bind: wfpUploaderOptionsFor(env)!.brokerTelemetryDataset,
      read: observabilityOptionsFor(env)!.brokerTelemetryDataset,
      readiness: brokerDatasetReadinessOf(env),
    };
  };

  it('hands both halves the trimmed name when it is usable', () => {
    expect(halves(' substrat_broker_test ')).toEqual({ bind: 'substrat_broker_test', read: 'substrat_broker_test', readiness: { state: 'ready', dataset: 'substrat_broker_test' } });
  });

  it('hands neither half a dataset when unset, blank, malformed or already another writer’s, and says why it refused', () => {
    for (const unset of [undefined, '   ']) expect(halves(unset)).toEqual({ bind: undefined, read: undefined, readiness: { state: 'unset' } });
    expect(halves('substrat-broker')).toMatchObject({ bind: undefined, read: undefined, readiness: { state: 'refused' } });
    expect(halves('substrat_router_test')).toEqual({
      bind: undefined,
      read: undefined,
      readiness: { state: 'refused', reason: 'the dataset is already written by ROUTER_ANALYTICS_DATASET' },
    });
  });
});

/**
 * #3472: `BROKER_DELIVERY_LAKE_STREAM` reaches the uploader as a stream id only when the schema
 * identity it names is the one this build ships; anything else binds nothing.
 */
describe('BROKER_DELIVERY_LAKE_STREAM reaches the bind only when ready (#3472)', () => {
  const stream = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  const env = (setting: string | undefined, apps?: string) => ({
    CF_API_TOKEN: 'token', CF_ACCOUNT_ID: 'account', DISPATCH_NAMESPACE: 'substrat-verticals',
    BROKER_DELIVERY_LAKE_STREAM: setting, BROKER_DELIVERY_LAKE_APPS: apps,
  } as unknown as WorkerEnv);
  const bind = (setting: string | undefined) => {
    const config = env(setting);
    return { bind: wfpUploaderOptionsFor(config)!.brokerDeliveryLakeStream, state: brokerDeliveryLakeReadinessOf(config).state };
  };

  it("binds the id of a stream provisioned from this build's schema, and nothing otherwise", () => {
    expect(bind(` ${stream}@${BROKER_DELIVERY_STREAM_SCHEMA_ID} `)).toEqual({ bind: stream, state: 'ready' });
    for (const unset of [undefined, '  ']) expect(bind(unset)).toEqual({ bind: undefined, state: 'unset' });
    for (const refused of [stream, `${stream}@sha256:0000000000000000`, `\${CF_PIPELINE_BROKER_DELIVERY_STREAM_ID}@${BROKER_DELIVERY_STREAM_SCHEMA_ID}`]) {
      expect(bind(refused)).toEqual({ bind: undefined, state: 'refused' });
    }
  });

  it('passes an exact app list to the uploader and binds nothing for an invalid list', () => {
    const setting = `${stream}@${BROKER_DELIVERY_STREAM_SCHEMA_ID}`;
    expect(wfpUploaderOptionsFor(env(setting, 'acme/todo,meridian'))).toMatchObject({
      brokerDeliveryLakeStream: stream,
      brokerDeliveryLakeApps: new Set(['acme/todo', 'meridian']),
    });
    expect(wfpUploaderOptionsFor(env(setting, 'acme/todo,*'))?.brokerDeliveryLakeStream).toBeUndefined();
  });
});
