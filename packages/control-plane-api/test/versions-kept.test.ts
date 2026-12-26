import { expect, it } from 'vitest';
import { KEPT_VERSIONS_MAX, versionsKeptIn, type VerticalConnectorReads } from '../src/index.js';

/** The registry reads a resolve keeps for its isolate (`versionsKeptIn`): a version row once, by app and id. */
function counted(rows: Record<string, { deploymentRef: string | null; outbound: string[] | null } | undefined>) {
  const asked: string[] = [];
  const reads = {
    version: async (vertical: string, versionId: string) => {
      asked.push(`${vertical}/${versionId}`);
      return rows[`${vertical}/${versionId}`];
    },
  } as unknown as VerticalConnectorReads;
  return { asked, reads };
}

it('reads a found version once, by app and id, and asks again for one it did not find', async () => {
  const { asked, reads } = counted({ 'a/v1': { deploymentRef: 'dep', outbound: ['api.example'] } });
  const kept = versionsKeptIn(reads, new Map());
  expect(await kept.version('a', 'v1')).toEqual({ deploymentRef: 'dep', outbound: ['api.example'] });
  expect(await kept.version('a', 'v1')).toEqual({ deploymentRef: 'dep', outbound: ['api.example'] });
  expect(await kept.version('b', 'v1')).toBeUndefined();
  expect(await kept.version('b', 'v1')).toBeUndefined();
  expect(asked).toEqual(['a/v1', 'b/v1', 'b/v1']);
});

it(`keeps at most ${KEPT_VERSIONS_MAX} versions, letting the first kept go`, async () => {
  const rows = Object.fromEntries(Array.from({ length: KEPT_VERSIONS_MAX + 1 }, (_, i) => [`a/v${i}`, { deploymentRef: `d${i}`, outbound: null }]));
  const { asked, reads } = counted(rows);
  const map = new Map();
  const kept = versionsKeptIn(reads, map);
  for (let i = 0; i <= KEPT_VERSIONS_MAX; i++) await kept.version('a', `v${i}`);
  expect(map.size).toBe(KEPT_VERSIONS_MAX);
  asked.length = 0;
  await kept.version('a', 'v0');
  await kept.version('a', `v${KEPT_VERSIONS_MAX}`);
  expect(asked).toEqual(['a/v0']);
});
