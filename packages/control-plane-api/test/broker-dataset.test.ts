import { describe, expect, it } from 'vitest';
import { AE_DATASET_NAME, brokerDatasetReadiness, controlPlaneDatasetsTaken } from '../src/broker-dataset.js';

/**
 * #3628: the broker dataset setting is judged once, for the uploader's binding and the trace read
 * alike, so the two halves can only ever both take one name or both take none.
 */
describe('brokerDatasetReadiness (#3628)', () => {
  const taken = controlPlaneDatasetsTaken({
    ROUTER_ANALYTICS_DATASET: 'substrat_router_test',
    CONNECTOR_ANALYTICS_DATASET: 'substrat_connector_calls_test',
    SCOPE_WORK_DATASET: undefined,
  });

  it('is unset when blank, and ready with the trimmed name otherwise', () => {
    expect(brokerDatasetReadiness(undefined, taken)).toEqual({ state: 'unset' });
    expect(brokerDatasetReadiness('  ', taken)).toEqual({ state: 'unset' });
    expect(brokerDatasetReadiness(' substrat_broker_test ', taken)).toEqual({ state: 'ready', dataset: 'substrat_broker_test' });
  });

  it("refuses a name the reader could not splice into SQL, and another writer's dataset in any case", () => {
    for (const bad of ['substrat-broker', 'a b', 'x'.repeat(65), "x'; DROP"]) {
      expect(AE_DATASET_NAME.test(bad)).toBe(false);
      expect(brokerDatasetReadiness(bad, taken)).toEqual({ state: 'refused', reason: expect.stringMatching(/not a bare Analytics Engine dataset name/) });
    }
    expect(brokerDatasetReadiness('SUBSTRAT_ROUTER_TEST', taken)).toEqual({ state: 'refused', reason: 'the dataset is already written by ROUTER_ANALYTICS_DATASET' });
  });
});
