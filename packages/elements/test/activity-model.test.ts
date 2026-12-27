import { describe, expect, it } from 'vitest';
import { ActivityModel, type ActivityActor, type ActivityEntry, type ActivityPage, type ActivitySource } from '../src/activity-model.js';

const entry = (id: string, extra: Partial<ActivityEntry> = {}): ActivityEntry => ({ id, type: 'x.did', occurredAt: '2026-12-01T10:00:00.000Z', ...extra });

class Refusal extends Error {
  constructor(readonly status: number) {
    super('x');
  }
}

const model = (source: ActivitySource) => new ActivityModel(source, () => undefined);

describe('who an entry is drawn as having done it', () => {
  it('names a principal, a system and a connection only when resolveActor has a word for it', async () => {
    const asked: ActivityActor[] = [];
    const m = model({
      load: async () => ({ entries: [entry('1', { actor: 'p1' }), entry('2', { actor: { system: 'sweeper' } }), entry('3', { actor: { connection: 'c1' } }), entry('4', { actor: 'p2' })], nextCursor: null }),
      resolveActor: (a) => (asked.push(a), typeof a === 'string' ? (a === 'p1' ? 'Ada' : undefined) : 'system' in a ? 'The scheduler' : null),
    });
    await m.load();
    expect(m.state.rows.map((r) => r.who)).toEqual(['Ada', 'The scheduler', null, null]);
  });

  it('draws a missing actor, an unnamed one and a failing resolver the same, with no actor in the state', async () => {
    const m = model({
      load: async () => ({ entries: [entry('1'), entry('2', { actor: null }), entry('3', { actor: 'p-secret' }), entry('4', { actor: 'p-boom' })], nextCursor: null }),
      resolveActor: (a) => (a === 'p-boom' ? Promise.reject(new Error('x')) : ' '),
    });
    await m.load();
    expect(m.state.rows.map((r) => r.who)).toEqual([null, null, null, null]);
    expect(JSON.stringify(m.state)).not.toMatch(/p-secret|p-boom/);
  });

  it('asks once per actor, and with no resolveActor names nobody', async () => {
    let calls = 0;
    const m = model({ load: async () => ({ entries: [entry('1', { actor: 'p1' }), entry('2', { actor: 'p1' })], nextCursor: null }), resolveActor: () => (calls++, 'Ada') });
    await m.load();
    expect(calls).toBe(1);
    const bare = model({ load: async () => ({ entries: [entry('1', { actor: 'p1' })], nextCursor: null }) });
    await bare.load();
    expect(bare.state.rows[0]!.who).toBeNull();
  });

  it('tells an erased entry and an unreadable one as such, and names no actor for either', async () => {
    const m = model({
      load: async () => ({ entries: [entry('1', { erased: true, actor: 'p1' }), entry('2', { decodeError: 'bad json', actor: { system: 'undecodable' } })], nextCursor: null }),
      resolveActor: () => 'Ada',
    });
    await m.load();
    expect(m.state.rows).toMatchObject([{ kind: 'erased', who: null }, { kind: 'unreadable', who: null }]);
    expect(JSON.stringify(m.state)).not.toContain('bad json');
  });
});

describe('reading', () => {
  it('tells a 403 wall, a failed read and a failed later read that keeps the rows', async () => {
    const wall = model({ load: () => Promise.reject(new Refusal(403)) });
    await wall.load();
    expect(wall.state.phase).toBe('forbidden');
    const broken = model({ load: () => Promise.reject(new Refusal(500)) });
    await broken.load();
    expect(broken.state.phase).toBe('error');
    let fail = false;
    const kept = model({ load: async () => (fail ? Promise.reject(new Refusal(500)) : { entries: [entry('1')], nextCursor: null }) });
    await kept.load();
    fail = true;
    await kept.load();
    expect(kept.state).toMatchObject({ phase: 'ready', problem: true, rows: [{ id: '1' }] });
  });

  it('pages by the cursor, adds older entries below and drops one it has', async () => {
    const asked: Array<string | undefined> = [];
    const m = model({
      load: async ({ cursor }) => (asked.push(cursor), cursor ? { entries: [entry('2'), entry('1')], nextCursor: null } : { entries: [entry('1')], nextCursor: 'c1' }),
    });
    await m.load();
    expect(m.state.more).toBe(true);
    await m.more();
    expect(asked).toEqual([undefined, 'c1']);
    expect(m.state.rows.map((r) => r.id)).toEqual(['1', '2']);
    expect(m.state.more).toBe(false);
  });

  it('never lets an older answer overwrite a newer one, a page of an old read included', async () => {
    const answers: Array<(page: ActivityPage) => void> = [];
    const m = model({ load: () => new Promise((resolve) => answers.push(resolve)) });
    const first = m.load();
    const second = m.load();
    answers[1]!({ entries: [entry('new')], nextCursor: 'c' });
    await second;
    answers[0]!({ entries: [entry('old')], nextCursor: null });
    await first;
    expect(m.state.rows.map((r) => r.id)).toEqual(['new']);
    const more = m.more();
    const reload = m.load();
    answers[3]!({ entries: [entry('fresh')], nextCursor: null });
    await reload;
    answers[2]!({ entries: [entry('stale-page')], nextCursor: null });
    await more;
    expect(m.state.rows.map((r) => r.id)).toEqual(['fresh']);
  });
});
