import { describe, expect, it } from 'vitest';
import { PlanimaApi } from '../src/api.js';
import { PlanimaMock } from '../src/mock.js';
import { actionFactIn, decimalOf } from '../src/plan.js';

/** One action read through the client and mapped, with `fields` as the provider sent them. */
async function factOf(fields: Record<string, unknown>) {
  const mock = new PlanimaMock({
    token: 't',
    facilities: [],
    buildings: [],
    components: [],
    actions: [{ id: 1, name: 'a', facility_id: 10, year: 2027, status: 'planned', ...fields }],
  });
  const api = new PlanimaApi({ secret: { token: 't' }, fetch: mock.fetch });
  const [row] = await api.actions(10, { fromYear: 2026, toYear: 2030 });
  return actionFactIn(row!, 10, 'SEK');
}

/**
 * Planima documents numbers and sends some of them as strings. The fact is the same
 * decimal string either way, and a string that is not a plain decimal is refused.
 */
describe('planima numeric fields', () => {
  it.each([
    ['a number', 12.34, '12.34'],
    ['a decimal string', '12.34', '12.34'],
    ['trailing zeros', '12.500', '12.5'],
    ['negative zero', '-0.0', '0'],
    ['more digits than a double holds', '123456789012345.123456', '123456789012345.123456'],
    ['rounding at the sixth place', '-0.3333335', '-0.333334'],
    ['a tie a double holds just under, as a string', '12.3456785', '12.345679'],
    ['the same tie as a number', 12.3456785, '12.345679'],
    ['a number written with an exponent', 1e-7, '0'],
    ['an empty string', '', null],
    ['null', null, null],
  ])('reads %s', async (_name, sent, fact) => {
    expect((await factOf({ co2_equivalent: sent })).co2EquivalentKg).toBe(fact);
  });

  it.each(['12,5', '1 200', '1e3', ' 12', 'n/a', '12.', true])('refuses %j, naming the field', async (sent) => {
    await expect(factOf({ co2_equivalent: sent })).rejects.toThrow(/co2_equivalent/);
    await expect(factOf({ co2_equivalent: sent })).rejects.toThrow(/expected a number or a decimal string/);
  });

  it('reads strings in the money, rate and whole-number fields too', async () => {
    const fact = await factOf({ total_price: '1250000.50', vat_rate: '0.25', year: '2027', building_id: '101.0' });
    expect(fact).toMatchObject({
      totalPrice: { amount: '1250000.5', currency: 'SEK' },
      vatRate: '0.25',
      year: 2027,
      buildingId: 101,
    });
    for (const sent of ['101.5', 101.5]) {
      await expect(factOf({ building_id: sent })).rejects.toThrow(/expected a whole number/);
    }
  });

  it('refuses a non-numeric string handed straight to the conversion', () => {
    expect(() => decimalOf('12,5', 'x')).toThrow(/non-numeric string for x/);
  });
});
