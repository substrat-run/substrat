import { describe, expect, it } from 'vitest';
import { COST_DIMENSION_BILLED, MARKUP_SEED, containerPassCostOf, unbilledListCostOf, containerPassPriceOf, listCostOf, listRatesOn, mulDivDecimal, platformQuantityOf, type MarkupRow } from '../src/index.js';

describe('mulDivDecimal (#3316)', () => {
  it('rounds once, at the end, half-up', () => {
    // 485 rows read at $0.001 per million: dividing first would give 0.
    expect(mulDivDecimal('485000', '0.001', 1_000_000)).toBe('0.000485');
    expect(mulDivDecimal('1', '0.5', 1_000_000)).toBe('0.000001');
    expect(mulDivDecimal('1', '0.49', 1_000_000)).toBe('0');
    expect(() => mulDivDecimal('1', '1', 0)).toThrow(RangeError);
  });
});

describe('list cost (#3316)', () => {
  it('prices each dimension at its list rate', () => {
    expect(listCostOf('rows-written', '2500000', '2026-11-10')).toBe('2.5');
    expect(listCostOf('rows-read', '1000000', '2026-11-10')).toBe('0.001');
    expect(listCostOf('do-requests', '2000000', '2026-11-10')).toBe('0.3');
    expect(listCostOf('duration', '400000', '2026-11-10')).toBe('5');
    expect(listCostOf('requests', '1000000', '2026-11-10')).toBe('0.3');
    // CPU is stored in µs and billed per million ms.
    expect(listCostOf('cpu', platformQuantityOf('worker_cpu_us', '3000000000'), '2026-11-10')).toBe('0.06');
  });

  it("charges a day's storage at its month's share of the GB-month", () => {
    // 3 GB for one day of a 30-day month is 0.1 GB-month: $0.02.
    expect(listCostOf('storage', '3000000000', '2026-11-10')).toBe('0.02');
    // 31 GB for one day of a 31-day month is 1 GB-month.
    expect(listCostOf('storage', '31000000000', '2026-12-10')).toBe('0.2');
  });

  it('costs R2 at list price, Standard storage at $0.015 a GB-month until 2027-03-14 and $0.0185 from 2027-03-15, and bills no tenant for it', () => {
    // 30 GB for one day of a 30-day month is 1 GB-month; of a 31-day month, 30/31 of one.
    expect(unbilledListCostOf('r2_storage_bytes', '30000000000', '2026-11-10')).toBe('0.015');
    expect(unbilledListCostOf('r2_storage_bytes', '31000000000', '2027-03-14')).toBe('0.015');
    expect(unbilledListCostOf('r2_storage_bytes', '31000000000', '2027-03-15')).toBe('0.0185');
    // Operations are per million, not per month.
    expect(unbilledListCostOf('r2_class_a_ops', '2000000', '2027-03-15')).toBe('9');
    expect(unbilledListCostOf('r2_class_b_ops', '1000000', '2026-11-10')).toBe('0.36');
    // Measured only: no tenant price, allowance or gate reads it.
    expect([COST_DIMENSION_BILLED.r2_storage_bytes, COST_DIMENSION_BILLED.r2_class_a_ops, COST_DIMENSION_BILLED.r2_class_b_ops]).toEqual([null, null, null]);
  });

  it('knows no rate before the first entry', () => {
    expect(listRatesOn('1999-12-31')).toEqual([]);
    expect(listCostOf('rows-written', '1', '1999-12-31')).toBeNull();
  });

  it('costs a container pass at list price for what its instance provisions, and nothing it cannot name (D-85)', () => {
    // standard-2 for an hour: 3600 vCPU-s, 21600 GiB-s, 43200 GB-s.
    expect(containerPassCostOf('standard-2', 3_600_000, '2026-12-08')).toEqual([
      { dimension: 'container-cpu', quantity: '3600', costUsd: '0.072' },
      { dimension: 'container-memory', quantity: '21600', costUsd: '0.054' },
      { dimension: 'container-disk', quantity: '43200', costUsd: '0.003024' },
    ]);
    expect(containerPassCostOf('huge', 1_000, '2026-12-08')).toBeNull();
    expect(containerPassCostOf('lite', 1_000, '1999-12-31')).toBeNull();
    expect(() => containerPassCostOf('lite', 1.5, '2026-12-08')).toThrow(RangeError);
  });

  it('prices a pass at the markup in force: the default 100 %, a preview at cost, a tenant row over both (owner decision 2026-12-08)', () => {
    const tenantId = '01KTENANT0000000000000000A';
    expect(containerPassPriceOf('standard-2', 3_600_000, '2026-12-08', { schedule: MARKUP_SEED, tenantId, kind: 'live' })).toMatchObject({
      costUsd: '0.129024',
      priceUsd: '0.258048',
    });
    expect(containerPassPriceOf('standard-2', 3_600_000, '2026-12-08', { schedule: MARKUP_SEED, tenantId, kind: 'preview' })).toMatchObject({
      costUsd: '0.129024',
      priceUsd: '0.129024',
    });
    const own: MarkupRow = {
      ...MARKUP_SEED[0]!, id: 'own-cpu', tenantId: tenantId as MarkupRow['tenantId'], dimension: 'container-cpu', effectiveFrom: '2026-12-08', percent: 50,
    };
    const priced = containerPassPriceOf('standard-2', 3_600_000, '2026-12-08', { schedule: [...MARKUP_SEED, own], tenantId, kind: 'live' });
    expect(priced!.lines.map((l) => [l.dimension, l.markupPercent, l.priceUsd])).toEqual([
      ['container-cpu', 50, '0.108'],
      ['container-memory', 100, '0.108'],
      ['container-disk', 100, '0.006048'],
    ]);
    // No row in force: the price is unknown, never guessed.
    expect(containerPassPriceOf('lite', 60_000, '2026-12-08', { schedule: [], tenantId, kind: 'live' })).toMatchObject({ priceUsd: null });
  });
});
