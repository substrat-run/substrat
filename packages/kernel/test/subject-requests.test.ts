/**
 * The second guard on a stored request's text in a person's access package (`withholdLinks`): every web
 * address replaced, with a scheme in any letter case or without one when a path or a query follows, in
 * time linear in what is stored.
 */
import { describe, expect, it } from 'vitest';
import { LINK_WITHHELD, withholdLinks } from '../src/subject-requests.js';

describe('withholdLinks', () => {
  it.each([
    ['Sign in at https://app.example.test/s?k=1 today', `Sign in at ${LINK_WITHHELD} today`],
    ['HTTP://APP.EXAMPLE.TEST/x and HtTpS://a.example.test', `${LINK_WITHHELD} and ${LINK_WITHHELD}`],
    ['open www.example.test/x?t=1.', `open ${LINK_WITHHELD}.`],
    ['open app.example.test?token=abc, then', `open ${LINK_WITHHELD}, then`],
    ['(see https://a.example.test/b)', `(see ${LINK_WITHHELD})`],
    ['<a href="https://a.example.test/b">here</a>', `<a href="${LINK_WITHHELD}">here</a>`],
    ['word.https://a.example.test/b', `word.${LINK_WITHHELD}`],
  ])('replaces the address in %j', (input, expected) => {
    expect(withholdLinks(input)).toBe(expected);
  });

  it.each([
    'Your order example.test is ready.',
    'Version 1.2/3 of the plan',
    'Order 1234, total 12.50 / month',
    'mail eve@example.test',
  ])('leaves %j as it is', (input) => {
    expect(withholdLinks(input)).toBe(input);
  });

  it('takes time linear in the text, whatever it repeats', () => {
    // Shapes a backtracking pattern stalls on: long host runs with no path, and many near-schemes.
    for (const unit of ['a.', 'http:/', 'www.x', 'a-']) {
      const text = unit.repeat(200_000);
      const started = performance.now();
      withholdLinks(text);
      expect(performance.now() - started).toBeLessThan(500);
    }
  });
});
