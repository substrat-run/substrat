import { describe, expect, it } from 'vitest';
import { EntityDetailModel, detailPairs, groupPairs, relatedFor, safeHref, type DetailField, type DetailState, type RelatedSpec } from '../src/entity-detail-model.js';
import { cellText, type RowAction } from '../src/entity-table-model.js';

interface Order {
  id: string;
  status: string;
  total: string;
  paid: number;
  placed: string | null;
  site: string;
}

const order: Order = { id: 'o1', status: 'open', total: '1234.50', paid: 1, placed: '2026-03-04T10:00:00Z', site: 'javascript:alert(1)' };

const fields: DetailField<Order>[] = [
  { key: 'status', label: 'Status', kind: 'badge', tones: { open: 'success' } },
  { key: 'total', label: 'Total', kind: 'money', currency: 'SEK', group: 'Money' },
  { key: 'paid', label: 'Paid', kind: 'boolean', group: 'Money' },
  { key: 'placed', label: 'Placed', kind: 'date' },
  { key: 'site', label: 'Site', href: (o) => o.site },
];

class Refusal extends Error {
  constructor(
    readonly status: number,
    message = 'refused',
  ) {
    super(message);
  }
}

function modelOf(read: () => Promise<Order>) {
  const seen: DetailState<Order>[] = [];
  const model = new EntityDetailModel(read, (state) => seen.push(state));
  return { model, seen };
}

const act = (run: RowAction<Order>['run']): RowAction<Order> => ({ id: 'close', label: 'Close', run });

describe('a detail’s pairs', () => {
  const now = new Date('2026-03-05T00:00:00Z');

  it('are the table’s cells: the same text, tone and blankness for the same value', () => {
    const pairs = detailPairs(fields, { ...order, placed: null }, now, 'en');
    expect(pairs.map((p) => p.cell)).toEqual(
      fields.map((f) => cellText({ key: f.key, label: f.label, ...(f.kind ? { kind: f.kind } : {}), ...(f.tones ? { tones: f.tones } : {}), ...(f.currency ? { currency: f.currency } : {}) }, { ...order, placed: null }, now, 'en')),
    );
    expect(pairs[0]!.cell).toEqual({ text: 'open', tone: 'success' });
    expect(pairs[3]!.cell.blank).toBe(true);
  });

  it('link only where the one safe-href rule allows, and not from a blank value', () => {
    const link = (site: string, record: Partial<Order> = {}) => detailPairs(fields, { ...order, ...record, site }, now)[4]!.href;
    expect([link('#/sites/1'), link('/sites/1'), link('https://example.com/x'), link('mailto:a@b.c'), link('tel:+4612345')]).toEqual(['#/sites/1', '/sites/1', 'https://example.com/x', 'mailto:a@b.c', 'tel:+4612345']);
    expect([link('javascript:alert(1)'), link(' JavaScript:alert(1)'), link('data:text/html,x'), link('vbscript:x')]).toEqual([null, null, null, null]);
    expect(safeHref('javascript:alert(1)')).toBeUndefined();
    expect(detailPairs([{ key: 'x', label: 'X', href: () => '/x' }], { x: '' }, now)[0]!.href).toBeNull();
  });

  it('group in the order groups first appear, ungrouped fields together', () => {
    const grouped = groupPairs(fields, detailPairs(fields, order, now));
    expect(grouped.map((g) => [g.group, g.pairs.map((p) => p.key)])).toEqual([
      [undefined, ['status', 'placed', 'site']],
      ['Money', ['total', 'paid']],
    ]);
  });

  it('keep only the related lists that apply to the record', () => {
    const list = (id: string, when?: (o: Order) => boolean): RelatedSpec<Order> => ({ id, label: id, source: () => ({ read: async () => ({ entries: [], next: null, total: 0 }), follow: async () => ({ entries: [], next: null, total: 0 }) }), ...(when ? { when } : {}) });
    expect(relatedFor([list('lines'), list('refunds', (o) => o.status === 'closed')], order).map((r) => r.id)).toEqual(['lines']);
  });
});

describe('a detail’s read', () => {
  it('shows the record, loading first', async () => {
    const { model, seen } = modelOf(async () => order);
    await model.load();
    expect(seen.map((s) => s.phase)).toEqual(['loading', 'ready']);
    expect(model.state.record).toBe(order);
  });

  it.each([
    [404, 'not-found'],
    [403, 'forbidden'],
    [500, 'error'],
  ] as const)('tells a %s from the other ways a read ends: %s', async (status, phase) => {
    const { model } = modelOf(async () => Promise.reject(new Refusal(status, 'down')));
    await model.load();
    expect(model.state.phase).toBe(phase);
    expect(model.state.record).toBeNull();
    expect(model.state.problem?.message ?? null).toBe(phase === 'error' ? 'down' : null);
  });

  it('keeps the record on screen when a re-read fails, and says so', async () => {
    let fail = false;
    const { model } = modelOf(async () => (fail ? Promise.reject(new Refusal(500, 'down')) : order));
    await model.load();
    fail = true;
    await model.load();
    expect(model.state).toMatchObject({ phase: 'ready', record: order, refreshing: false, problem: { kind: 'failed', message: 'down' } });
  });

  it('drops an answer to an older read', async () => {
    const answers: Array<(o: Order) => void> = [];
    const { model } = modelOf(() => new Promise<Order>((resolve) => answers.push(resolve)));
    const first = model.load();
    const second = model.load();
    answers[1]!({ ...order, status: 'new' });
    await second;
    answers[0]!({ ...order, status: 'old' });
    await first;
    expect(model.state.record?.status).toBe('new');
  });
});

describe('an action on the record', () => {
  it('runs, reads again and reports it done', async () => {
    let ran = 0;
    const { model } = modelOf(async () => order);
    await model.load();
    expect(await model.run(act(async () => void ran++))).toBe(true);
    expect([ran, model.state.busy, model.state.problem]).toEqual([1, null, null]);
  });

  it('says a 403 is about this record, and keeps it', async () => {
    const { model } = modelOf(async () => order);
    await model.load();
    expect(await model.run(act(async () => Promise.reject(new Refusal(403))))).toBe(false);
    expect(model.state).toMatchObject({ phase: 'ready', problem: { kind: 'refused' } });
  });

  it('reads again before telling a person it went stale, and shows not-found when the record is gone', async () => {
    let reads = 0;
    const { model } = modelOf(async () => (++reads === 1 ? order : Promise.reject(new Refusal(404))));
    await model.load();
    expect(await model.run(act(async () => Promise.reject(new Refusal(409))))).toBe(false);
    expect(reads).toBe(2);
    expect(model.state.phase).toBe('not-found');
  });

  it('keeps a stale problem over the fresh record', async () => {
    const { model } = modelOf(async () => order);
    await model.load();
    await model.run(act(async () => Promise.reject(new Refusal(409))));
    expect(model.state.problem).toMatchObject({ kind: 'stale', said: { kind: 'changed' } });
  });

  it('treats a deleted record as done: the action ran, and the read after it is a 404', async () => {
    let gone = false;
    const { model } = modelOf(async () => (gone ? Promise.reject(new Refusal(404)) : order));
    await model.load();
    expect(await model.run(act(async () => void (gone = true)))).toBe(true);
    expect(model.state.phase).toBe('not-found');
  });

  it('runs one at a time', async () => {
    const { model } = modelOf(async () => order);
    await model.load();
    let release: () => void = () => undefined;
    const slow = model.run(act(() => new Promise<void>((resolve) => (release = resolve))));
    expect(await model.run(act(async () => undefined))).toBe(false);
    release();
    expect(await slow).toBe(true);
  });
});
