import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { subjectShredStillOwed } from '@substrat-run/contracts';

/**
 * #5537: every place in this package that answers an erasure `done` decides it through contracts' `stillOwedIsClear`,
 * which judges every field of `stillOwed`, so a field added there (`notReached`, `stranded`, the next one) is never
 * left out of one decision. Read off the source: an answer of `state: 'done'` with no `stillOwedIsClear(` in the
 * lines before it, or a field of `stillOwed` judged by hand, is a place that forgets.
 */
const SRC = join(import.meta.dirname, '../src');
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []);
/** How many lines before a `done` answer the decision may sit: the `if` and its comment. */
const DECIDED_WITHIN = 4;

describe("an erasure's `done` is decided in one place (#5537)", () => {
  const sources = files(SRC).map((f) => ({ f: f.slice(SRC.length + 1), lines: readFileSync(f, 'utf8').split('\n') }));

  it('answers `done` only after asking stillOwedIsClear', () => {
    const answers: string[] = [];
    const undecided: string[] = [];
    for (const { f, lines } of sources) {
      lines.forEach((line, i) => {
        // An erasure's `done` carries its receipt (the schema requires one), which tells it from another `done`.
        if (!/state:\s*'done'\s*,.*\breceipt\b/.test(line)) return;
        answers.push(`${f}:${i + 1}`);
        if (!lines.slice(Math.max(0, i - DECIDED_WITHIN), i).some((l) => l.includes('stillOwedIsClear('))) undecided.push(`${f}:${i + 1}`);
      });
    }
    // The test reads something: the status route's answer is one of them.
    expect(answers.length).toBeGreaterThan(0);
    expect(undecided, 'answers `done` without stillOwedIsClear').toEqual([]);
  });

  it('judges no field of stillOwed by hand', () => {
    const fields = Object.keys(subjectShredStillOwed.shape).join('|');
    const byHand = new RegExp(`stillOwed\\??\\.(?:${fields})\\b\\s*(?:\\?\\?|\\?\\.|\\.length|[!=]==?|\\))`);
    const offences = sources.flatMap(({ f, lines }) => lines.flatMap((l, i) => (byHand.test(l) ? [`${f}:${i + 1}: ${l.trim()}`] : [])));
    expect(offences).toEqual([]);
  });
});
