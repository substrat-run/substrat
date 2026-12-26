import { describe, expect, it } from 'vitest';
import { refuseMalformedCounts } from '../src/model-setting.js';

describe('a count setting is refused where it is written (#2773)', () => {
  const keys = new Set(['SIGN_UPS_PER_MINUTE']);
  const put = (value: string, secret?: boolean) => () => refuseMalformedCounts([{ key: 'SIGN_UPS_PER_MINUTE', value, ...(secret ? { secret } : {}) }], keys);

  it.each(['0', '5', ' 12 ', '', '999999999'])('takes %j', (value) => expect(put(value)).not.toThrow());

  it.each(['many', '-1', '2.5', '1e3', '   ', '0x10', '1000000000', '٣'])('refuses %j as no number, and names the setting', (value) => {
    expect(put(value)).toThrow(/SIGN_UPS_PER_MINUTE must be a whole number from 0/);
  });

  it('refuses a count delivered as a secret, and leaves every other key alone', () => {
    expect(put('5', true)).toThrow(/whole number/);
    expect(() => refuseMalformedCounts([{ key: 'OTHER', value: 'many' }], keys)).not.toThrow();
  });
});
