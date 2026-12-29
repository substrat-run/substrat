/**
 * The second guard on a stored request's text in a person's access package (`withholdLinks`): every web
 * address replaced, with any scheme in any letter case, or without one when a path, a query or a fragment
 * follows its host (with or without a port), in time linear in what is stored.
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
    // A scheme may hold dots, so the word before it goes with it.
    ['word.https://a.example.test/b', LINK_WITHHELD],
    // A host with a port and no scheme, a fragment, and an app's own scheme.
    ['go to app.example.test:8443/x?t=1 now', `go to ${LINK_WITHHELD} now`],
    ['open app.example.test#token=abc', `open ${LINK_WITHHELD}`],
    ['tap myapp://login?t=1 to continue', `tap ${LINK_WITHHELD} to continue`],
    ['tap My-App+2.x://login?t=1', `tap ${LINK_WITHHELD}`],
    ['open intent://login?token=abc#Intent;end', `open ${LINK_WITHHELD}`],
    ['get ftp://files.example.test/x', `get ${LINK_WITHHELD}`],
    ['write to mailto:a@example.test?subject=x now', `write to ${LINK_WITHHELD} now`],
    ['MAILTO:a@example.test', LINK_WITHHELD],
    // An IPv4 host, and a single-label host with a port.
    ['go to 192.0.2.10/login?t=abc', `go to ${LINK_WITHHELD}`],
    ['go to localhost:3000/login?t=abc', `go to ${LINK_WITHHELD}`],
    ['app.example.test:8443/magic?token=abc', LINK_WITHHELD],
    // A quote or a backtick inside an address does not end it; one closing it at its very end is given back.
    ["https://x.test/a?n='abc&t=SECRET", LINK_WITHHELD],
    ['https://x.test/a?n=`abc&t=SECRET`', `${LINK_WITHHELD}\``],
    ["see 'https://x.test/a?t=1'.", `see '${LINK_WITHHELD}'.`],
  ])('replaces the address in %j', (input, expected) => {
    expect(withholdLinks(input)).toBe(expected);
  });

  it.each([
    'Your order example.test is ready.',
    'Is it example.test? Yes.',
    'Version 1.2/3 of the plan',
    'Order 1234, total 12.50 / month',
    'mail eve@example.test',
    'at 10:30 on a.b:1',
    'see 10:30/11:00 or localhost now',
    'the mailto: field',
  ])('leaves %j as it is', (input) => {
    expect(withholdLinks(input)).toBe(input);
  });

  it('takes time linear in the text, whatever it repeats', () => {
    // Shapes a backtracking pattern, or a scan that is thrown away, stalls on. Four times the text must
    // take about four times as long: a quadratic scan takes sixteen. Each length is timed in the CPU time
    // the process spent, which a descheduled stretch on a loaded runner does not add to, five times with
    // the fastest run kept, and the bound sits between the two growths, not at a number of milliseconds.
    const fastest = (text: string): number => {
      let best = Infinity;
      for (let run = 0; run < 5; run += 1) {
        const started = process.cpuUsage();
        withholdLinks(text);
        const spent = process.cpuUsage(started);
        best = Math.min(best, (spent.user + spent.system) / 1000);
      }
      return best;
    };
    for (const unit of ['a.', 'http:/', 'www.x', 'a-', 'http://)', 'a://', 'a.b:1', '1/', 'a.bc? ', "x.test/'", 'mailto:', 'x:1/', '1.1.1.1:']) {
      const n = 20_000;
      withholdLinks(unit.repeat(n)); // warm
      const once = Math.max(fastest(unit.repeat(n)), 0.05);
      const four = fastest(unit.repeat(4 * n));
      expect(four / once, unit).toBeLessThan(10);
    }
  });
});
