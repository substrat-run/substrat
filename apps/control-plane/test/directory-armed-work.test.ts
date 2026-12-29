import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ControlPlaneDO } from '@substrat-run/adapter-cloudflare';
import { warmControlPlane } from './do-warmup.js';

const directory = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));

describe('the staff read of the directory object\'s alarm and what it waits on', () => {
  beforeAll(async () => { await warmControlPlane(env.CONTROL_PLANE); });

  it('answers per kind, says `no due time kept` where none is, and sets, moves and deletes no alarm, also when the alarm stands at or before the present', async () => {
    await runInDurableObject(directory(), async (object, state) => {
      const instance = object as unknown as ControlPlaneDO;
      const earlier = await state.storage.getAlarm();
      try {
        await state.storage.setAlarm(Date.now() - 10 * 60_000);
        const stored = await state.storage.getAlarm();
        expect(stored).not.toBeNull();
        expect(stored!).toBeLessThanOrEqual(Date.now());

        const read = await instance.armedWork();
        expect(read.alarmAt).toBe(stored);
        expect(read.startedAt).toBeLessThanOrEqual(read.readAt);
        expect(await state.storage.getAlarm()).toBe(stored);
        expect(Object.keys(read.kinds).sort()).toEqual(['cutover', 'mirror-backfill', 'mirror-outbox', 'route-read-model', 'version-migrations-backfill']);
        for (const [kind, k] of Object.entries(read.kinds)) {
          expect(typeof k.waiting, kind).toBe('boolean');
          // A kind the directory keeps no time for says so; it is never a zero, and never a verdict on lateness.
          if (k.dueAt === 'no due time kept') expect(k.pastDue, kind).toBe('no due time kept');
        }
        expect(read.kinds['mirror-backfill']).toMatchObject({ count: 'not counted', dueAt: 'no due time kept' });

        // A retry time held in memory is read as a time, and past when it is.
        Reflect.set(instance, 'routeRetryAfter', Date.now() - 1_000);
        const retry = (await instance.armedWork()).kinds['route-read-model'];
        expect(retry).toMatchObject({ waiting: true, pastDue: true });
        expect(typeof retry!.dueAt).toBe('number');
        Reflect.set(instance, 'routeRetryAfter', 0);
        expect(await state.storage.getAlarm()).toBe(stored);
      } finally {
        if (earlier === null) await state.storage.deleteAlarm();
        else await state.storage.setAlarm(earlier);
      }
    });
  });

  it('does not start the flush whose backlog it reads: queued route rows are still queued after the read returns', async () => {
    await runInDurableObject(directory(), async (object, state) => {
      const instance = object as unknown as ControlPlaneDO;
      const sql = state.storage.sql;
      const count = () => Number((sql.exec('SELECT COUNT(*) AS n FROM route_read_model_outbox').one() as { n: number }).n);
      const earlier = await state.storage.getAlarm();
      try {
        sql.exec(`DELETE FROM route_read_model_outbox`);
        sql.exec(`INSERT INTO route_read_model_outbox (key) VALUES ('probe-a'), ('probe-b')`);
        const read = await instance.armedWork();
        expect(read.kinds['route-read-model']).toMatchObject({ waiting: true, count: 2 });
        // A method that is not exempt starts the flush when it returns; this one must not.
        await new Promise((resolve) => setTimeout(resolve, 600));
        expect(count()).toBe(2);
      } finally {
        sql.exec(`DELETE FROM route_read_model_outbox`);
        if (earlier === null) await state.storage.deleteAlarm();
        else await state.storage.setAlarm(earlier);
      }
    });
  });
});
