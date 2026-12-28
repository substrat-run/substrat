import { expect, it } from 'vitest';
import { outsideConnectorReleasesStopped } from '../src/outside-releases-setting.js';

it('stops releases only where the bucket is bound and the setting is not on', () => {
  const bucket = {};
  expect([
    outsideConnectorReleasesStopped({ STORE_RELEASES: bucket, OUTSIDE_CONNECTOR_RELEASES: 'on' }),
    outsideConnectorReleasesStopped({ STORE_RELEASES: bucket }),
    outsideConnectorReleasesStopped({ STORE_RELEASES: bucket, OUTSIDE_CONNECTOR_RELEASES: 'off' }),
    outsideConnectorReleasesStopped({ OUTSIDE_CONNECTOR_RELEASES: 'off' }),
  ]).toEqual([false, true, true, false]);
});
