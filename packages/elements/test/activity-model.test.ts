import { describe, expect, it } from 'vitest';
import { ActivityModel, type ActivityEntry, type ActivityPage, type ActivitySource } from '../src/activity-model.js';

const entry = (id: string, extra: Partial<ActivityEntry> = {}): ActivityEntry => ({ id, type: 'x.did', occurredAt: '2026-12-01T10:00:00.000Z', ...extra });

class Refusal extends Error {
  constructor(readonly status: number) {
    super('x');
  }
}

const model = (source: ActivitySource) => new ActivityModel(source, () => undefined);

describe('who an entry is drawn as having done it', () => {
  it('draws the words the app sent, and nobody when it sent none or only blanks', async () => {
    const m = model({ load: async () => ({ entries: [entry('1', { who: 'Ada' }), entry('2'), entry('3', { who: null }), entry('4', { who: '  ' }), entry('5', { who: ' Bo ' })], nextCursor: null }) });
    await m.load();
    expect(m.state.rows.map((r) => r.who)).toEqual(['Ada', null, null, null, 'Bo']);
  });

  it('copies only the fields it draws: an actor or anything else an entry carries goes no further', async () => {
    const extra = { actor: 'principal-ulid-1', authorization: [{ key: 'k' }], payload: { secret: 1 } };
    const m = model({ load: async () => ({ entries: [{ ...entry('1', { who: 'Ada' }), ...extra } as ActivityEntry], nextCursor: null }) });
    await m.load();
    expect(Object.keys(m.state.rows[0]!).sort()).toEqual(['id', 'kind', 'occurredAt', 'type', 'who']);
    expect(JSON.stringify(m.state)).not.toMatch(/principal-ulid|secret|authorization/);
  });

  it('tells an erased entry and an unreadable one as such, with no name', async () => {
    const m = model({ load: async () => ({ entries: [entry('1', { erased: true, who: 'Ada' }), entry('2', { unreadable: true, who: 'Ada' })], nextCursor: null }) });
    await m.load();
    expect(m.state.rows).toMatchObject([{ kind: 'erased', who: null }, { kind: 'unreadable', who: null }]);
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

describe('comments', () => {
  const said = (id: string, comment: string) => entry(id, { type: 'comment', who: 'Ada', comment });

  it('puts a saved comment on top, keeping the older pages already read', async () => {
    const sent: string[] = [];
    const m = model({
      load: async ({ cursor }) => (cursor ? { entries: [entry('1')], nextCursor: null } : { entries: [entry('2')], nextCursor: 'c' }),
      comment: async (text) => (sent.push(text), said('3', text)),
    });
    await m.load();
    await m.more();
    expect(await m.comment('  ')).toBe(false);
    expect(await m.comment('  Looks right.  ')).toBe(true);
    expect(sent).toEqual(['Looks right.']);
    expect(m.state.rows.map((r) => r.id)).toEqual(['3', '2', '1']);
    expect(m.state.rows[0]).toMatchObject({ kind: 'comment', who: 'Ada', comment: 'Looks right.' });
  });

  it.each([
    { answer: undefined, named: 'nothing' },
    { answer: { ok: true }, named: 'something that is no entry' },
  ])('counts a write that resolves to $named as saved, and reads again', async ({ answer }) => {
    let entries = [entry('1')];
    const m = model({
      load: async () => ({ entries, nextCursor: null }),
      comment: async (text) => {
        entries = [said('2', text), ...entries];
        return answer as unknown as ActivityEntry;
      },
    });
    await m.load();
    expect(await m.comment('saved')).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(m.state).toMatchObject({ sending: false, refused: null, rows: [{ id: '2', comment: 'saved' }, { id: '1' }] });
  });

  it('keeps the timeline when a comment is refused or fails, and says which', async () => {
    let status = 403;
    const m = model({ load: async () => ({ entries: [entry('1')], nextCursor: null }), comment: () => Promise.reject(new Refusal(status)) });
    await m.load();
    expect(await m.comment('a')).toBe(false);
    expect(m.state).toMatchObject({ phase: 'ready', refused: 'forbidden', sending: false, rows: [{ id: '1' }] });
    status = 500;
    await m.comment('a');
    expect(m.state.refused).toBe('failed');
  });

  it('reads again when a refresh under way could answer without the new comment', async () => {
    const answers: Array<(page: ActivityPage) => void> = [];
    const m = model({ load: () => new Promise((resolve) => answers.push(resolve)), comment: async (text) => said('2', text) });
    const first = m.load();
    answers[0]!({ entries: [entry('1')], nextCursor: null });
    await first;
    void m.load();
    await m.comment('late');
    expect(answers).toHaveLength(3);
    // The read begun before the save answers last-but-one, without it: it is not drawn.
    answers[1]!({ entries: [entry('1')], nextCursor: null });
    await Promise.resolve();
    expect(m.state.rows.map((r) => r.id)).toEqual(['2', '1']);
  });
});
