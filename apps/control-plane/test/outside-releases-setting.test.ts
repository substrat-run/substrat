import { expect, it } from 'vitest';
import { outsideConnectorReleasesStopped, stoppedOutsideHandler } from '../src/outside-releases-setting.js';

it('stops releases only where the bucket is bound and the setting is not on', () => {
  const bucket = {};
  expect([
    outsideConnectorReleasesStopped({ STORE_RELEASES: bucket, OUTSIDE_CONNECTOR_RELEASES: 'on' }),
    outsideConnectorReleasesStopped({ STORE_RELEASES: bucket }),
    outsideConnectorReleasesStopped({ STORE_RELEASES: bucket, OUTSIDE_CONNECTOR_RELEASES: 'off' }),
    outsideConnectorReleasesStopped({ OUTSIDE_CONNECTOR_RELEASES: 'off' }),
  ]).toEqual([false, true, true, false]);
});

it('defers an event only where a live connection runs a release, and settles any other as an unknown kind', async () => {
  const ctx = { tenantId: 't' as never, vertical: 'v' };
  const said: string[] = [];
  const handler = (live: { releaseDigest?: string | null }[]) => stoppedOutsideHandler('connector:box', 'box', async () => live, (l) => said.push(l));
  expect(await handler([{ releaseDigest: 'sha256:abc' }])(ctx)).toEqual({ status: 'deferred' });
  expect(said).toHaveLength(1);
  expect(await handler([{ releaseDigest: null }])(ctx)).toEqual({ status: 'failed', error: expect.stringContaining('no handler') });
  expect(await handler([])(ctx)).toMatchObject({ status: 'failed' });
  await expect(stoppedOutsideHandler('k', 'box', async () => { throw new Error('read failed'); })(ctx)).rejects.toThrow('read failed');
});
