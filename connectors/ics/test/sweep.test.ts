import { calendarEventChange } from '@substrat-run/contracts';
import { describe, expect, it } from 'vitest';
import { ICS_SYNC_STATE, sweepIcsScope, type IcsSync } from '../src/index.js';
import { ADDRESS, appRefusal, feedServer, fixture, NOW, scopeWorld } from './world.js';

const TOKEN = 'private-0f1e2d3c4b5a69788796a5b4c3d2e1f0';
const options = { now: () => NOW };
const GOOGLE = fixture('google.ics');
/** The Google fixture with one VEVENT (the one carrying `uid`) taken out. */
const without = (text: string, uid: string): string => text.replace(new RegExp(`BEGIN:VEVENT\\n(?:(?!END:VEVENT)[\\s\\S])*UID:${uid}\\n[\\s\\S]*?END:VEVENT\\n`), '');

describe('sweepIcsScope', () => {
  it('lands every event once, then costs one 304 while the calendar is unchanged', async () => {
    const server = feedServer(GOOGLE);
    const w = scopeWorld(server.raw);
    expect(await sweepIcsScope(w.ctx, options)).toEqual({ ok: true, scopeId: '01JDV6QZ1H9F8X3K2M4N5P6R71', changed: true, upserts: 6, removed: 0, caughtUp: true, skipped: 0, unreadable: 1, unreadZones: [] });
    for (const change of w.landed) expect(calendarEventChange.parse(change)).toEqual(change);
    expect(w.landed[0]).toMatchObject({ calendarId: 'team@example.com', calendarName: 'Team calendar' });

    expect(await sweepIcsScope(w.ctx, options)).toMatchObject({ ok: true, changed: false, upserts: 0 });
    expect(server.calls[1]!.headers['if-none-match']).toBe('"v1"');
    expect(w.landed).toHaveLength(6);
  });

  it('lands only what changed, and a delivered event gone from the feed as removed', async () => {
    const server = feedServer(GOOGLE);
    const w = scopeWorld(server.raw);
    await sweepIcsScope(w.ctx, options);
    server.set(without(GOOGLE.replace('SUMMARY:Summer planning', 'SUMMARY:Summer planning (draft)'), 'holiday-1@google.com'));

    expect(await sweepIcsScope(w.ctx, options)).toMatchObject({ ok: true, upserts: 1, removed: 1 });
    expect(w.landed.slice(6)).toEqual([
      expect.objectContaining({ change: 'upsert', eventId: 'summer-1@google.com', title: 'Summer planning (draft)' }),
      { change: 'removed', connectionId: w.ctx.connection.id, calendarId: 'team@example.com', eventId: 'holiday-1@google.com', observedAt: new Date(NOW).toISOString() },
    ]);
  });

  it('spreads a long first pass over several, reading the whole feed until it has caught up', async () => {
    const server = feedServer(GOOGLE);
    const w = scopeWorld(server.raw);
    expect(await sweepIcsScope(w.ctx, { ...options, landingsPerPass: 4 })).toMatchObject({ upserts: 4, caughtUp: false });
    expect(await sweepIcsScope(w.ctx, { ...options, landingsPerPass: 4 })).toMatchObject({ upserts: 2, caughtUp: true });
    expect(server.calls[1]!.headers['if-none-match']).toBeUndefined();
    expect(new Set(w.landed.map((c) => c.eventId)).size).toBe(6);
  });

  it('keeps every failing event of a placed pass, so the events behind more refused ones than any list holds are reached and none is tried past its attempts', async () => {
    const event = (uid: string) => ['BEGIN:VEVENT', `UID:${uid}@example.com`, 'DTSTART:20261201T090000Z', `SUMMARY:${uid}`, 'END:VEVENT'];
    const refused = Array.from({ length: 360 }, (_, i) => `r${String(i).padStart(3, '0')}`);
    const good = Array.from({ length: 10 }, (_, i) => `g${i}`);
    const feed = ['BEGIN:VCALENDAR', 'VERSION:2.0', ...[...refused, ...good].flatMap(event), 'END:VCALENDAR', ''].join('\r\n');
    const tries: Record<string, number> = {};
    const w = scopeWorld(feedServer(feed).raw, {
      refuse: (input) => {
        const uid = String((input as { eventId: string }).eventId).split('@')[0]!;
        tries[uid] = (tries[uid] ?? 0) + 1;
        return uid.startsWith('r') ? appRefusal('no room') : null;
      },
    });
    // A pass as the platform makes it: calls of 50 tries under one pass id, up to ten, while the connector says more.
    const pass = async (passId: string) => {
      for (let call = 0; call < 10; call++) {
        const outcome = await sweepIcsScope(w.ctx, { ...options, landingsPerPass: 50, passId });
        if (outcome.ok && outcome.caughtUp) break;
      }
    };
    await pass('pass-one-aaaaaaaaaaaa');
    expect(w.landed.map((c) => c.eventId)).toEqual(good.map((uid) => `${uid}@example.com`));
    expect(((await w.state.get(ICS_SYNC_STATE)) as IcsSync).failing).toHaveLength(360);
    for (const id of ['pass-two-bbbbbbbbbbbbb', 'pass-three-cccccccccccc', 'pass-four-dddddddddddd']) await pass(id);
    expect(Math.max(...Object.values(tries))).toBe(3);
    expect(Object.keys(tries)).toHaveLength(370);
  });

  it('deletes nothing on a cut-off feed or a reset address, and never repeats the address', async () => {
    const server = feedServer(GOOGLE);
    const w = scopeWorld(server.raw);
    await sweepIcsScope(w.ctx, options);
    const sync = w.state.get(ICS_SYNC_STATE) as IcsSync;

    server.set(GOOGLE.slice(0, GOOGLE.indexOf('UID:summer-1')));
    expect(await sweepIcsScope(w.ctx, options)).toMatchObject({ ok: false, error: expect.stringMatching(/cut off/) });
    server.answer(404);
    const reset = await sweepIcsScope(w.ctx, options);
    expect(reset).toMatchObject({ ok: false, said: expect.stringMatching(/reset/) });
    server.answer(null);
    server.fail(new TypeError(`fetch failed for ${ADDRESS}`));
    const down = await sweepIcsScope(w.ctx, options);

    expect(w.landed).toHaveLength(6);
    expect(w.state.get(ICS_SYNC_STATE)).toEqual(sync);
    for (const outcome of [reset, down]) expect(JSON.stringify(outcome)).not.toContain(TOKEN);
    expect(down).toMatchObject({ ok: false, error: 'fetch failed for [the calendar address]' });
  });

  it('skips an event the app refuses after three passes without holding back the rest, and tries it again once it changes', async () => {
    const server = feedServer(GOOGLE);
    let refusing = true;
    const w = scopeWorld(server.raw, { refuse: (input) => (refusing && (input as { eventId?: string }).eventId === 'review-1@google.com' ? appRefusal('no room called that') : null) });

    expect(await sweepIcsScope(w.ctx, options)).toMatchObject({ ok: true, upserts: 5, skipped: 0 });
    await sweepIcsScope(w.ctx, options);
    expect(await sweepIcsScope(w.ctx, options)).toMatchObject({ upserts: 0, skipped: 1 });
    expect((w.state.get(ICS_SYNC_STATE) as IcsSync).failing).toEqual([
      expect.objectContaining({ eventId: 'review-1@google.com', attempts: 3, error: expect.stringMatching(/calendar\/land.*no room called that/) }),
    ]);
    expect(await sweepIcsScope(w.ctx, options)).toMatchObject({ changed: false, skipped: 1 });
    expect(server.calls.map((c) => c.headers['if-none-match'] !== undefined)).toEqual([false, false, false, true]);

    refusing = false;
    server.set(GOOGLE.replace('SUMMARY:Quarterly review', 'SUMMARY:Quarterly review (Q4)'));
    expect(await sweepIcsScope(w.ctx, options)).toMatchObject({ ok: true, upserts: 1, skipped: 0 });
    expect((w.state.get(ICS_SYNC_STATE) as IcsSync).failing).toEqual([]);
  });
});
