import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { MailQuotaBody, mailQuotaSummary } from '../src/views/MailQuotaCard';

const reading = (used: number) => ({ kind: 'ready' as const, reading: { quota: 1000, used, appLine: 800, alertAt: 800 } });

describe('the platform mail card (#4374)', () => {
  it.each([
    [100, 'Under the alert line.'],
    [850, "App line reached: apps' mail waits for tomorrow; sign-in mail still goes."],
    [1000, 'Quota reached: every mail waits for tomorrow.'],
  ])('says where %i of 1000 stands', (used, state) => {
    expect(mailQuotaSummary(reading(used))).toBe(`${used} of 1000 sent over the last 24 hours (${Math.round(used / 10)}%). ${state}`);
  });

  it('says no quota is set, and draws no figures', () => {
    expect(mailQuotaSummary({ kind: 'unset' })).toMatch(/No daily mail quota is set/);
    expect(renderToString(<MailQuotaBody view={{ kind: 'unset' }} />)).toBe('');
  });

  it('draws the four figures of a reading', () => {
    const html = renderToString(<MailQuotaBody view={reading(850)} />);
    for (const s of ['Sent, 24 h', '850', 'Daily quota', '1000', 'App line', 'Alert line', '85% of the quota']) expect(html).toContain(s);
  });
});
