import { describe, expect, it } from 'vitest';
import { BROKER_DELIVERY_STREAM_SCHEMA_ID, brokerDeliveryLakeReadiness } from '../src/broker-delivery-lake.js';

const STREAM = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const READY = `${STREAM}@${BROKER_DELIVERY_STREAM_SCHEMA_ID}`;

describe('brokerDeliveryLakeReadiness (#3472)', () => {
  it('binds a stream id whose schema identity is the one this build ships; blank is unset', () => {
    expect(brokerDeliveryLakeReadiness(`  ${READY} `)).toEqual({ state: 'ready', stream: STREAM, schema: BROKER_DELIVERY_STREAM_SCHEMA_ID });
    expect(brokerDeliveryLakeReadiness(undefined)).toEqual({ state: 'unset' });
    expect(brokerDeliveryLakeReadiness('   ')).toEqual({ state: 'unset' });
  });

  it.each([
    ['an id with no identity', STREAM, /names no schema identity/],
    ['an empty identity', `${STREAM}@`, /provisioned for schema \(none\)/],
    ['a stale identity', `${STREAM}@sha256:0000000000000000`, /provisioned for schema sha256:0{16}, and this build ships sha256:/],
    ['a stream name', `substrat_broker_delivery_stream@${BROKER_DELIVERY_STREAM_SCHEMA_ID}`, /not a Pipelines stream id/],
    ['an upper-case id', `${STREAM.toUpperCase()}@${BROKER_DELIVERY_STREAM_SCHEMA_ID}`, /not a Pipelines stream id/],
    ['the placeholder id', `${'0'.repeat(32)}@${BROKER_DELIVERY_STREAM_SCHEMA_ID}`, /placeholder/],
    ['an unresolved splice', `\${CF_PIPELINE_BROKER_DELIVERY_STREAM_ID}@${BROKER_DELIVERY_STREAM_SCHEMA_ID}`, /not a Pipelines stream id/],
  ])('refuses %s, binding nothing', (_, setting, reason) => {
    const r = brokerDeliveryLakeReadiness(setting);
    expect(r.state).toBe('refused');
    expect(r.state === 'refused' && r.reason).toMatch(reason);
  });

  it('judges against the identity it is given, so a schema change refuses the stream made before it', () => {
    expect(brokerDeliveryLakeReadiness(READY, 'sha256:1111111111111111').state).toBe('refused');
    expect(brokerDeliveryLakeReadiness(`${STREAM}@sha256:1111111111111111`, 'sha256:1111111111111111').state).toBe('ready');
  });
});
