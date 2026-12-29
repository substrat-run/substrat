import { describe, it, expect } from 'vitest';
import { isMaskedImport } from '../src/lib/masked-import.js';

/** What Import refuses at the file pick, before the confirm step. */
describe('isMaskedImport', () => {
  const seats = (...subjects: string[]) => [{ name: '_substrat_tuples', columns: ['subject'], rows: subjects.map((s) => [s]) }];
  const mark = { name: 'substrat_masked_copy', columns: ['masked'], rows: [[1]] };

  it.each([
    ['a file that says it is masked', true, seats('principal:a'), true],
    ['a file with every seat [masked] and no word on it', undefined, seats('[masked]', '[masked]'), true],
    ['one dead seat among live ones, with no word', undefined, seats('[masked]', 'principal:a'), false],
    ['every seat [masked] in a file that says it is full', false, seats('[masked]'), false],
    ['the mark in a file that says it is full', false, [...seats('principal:a'), mark], true],
    ['a full export', false, seats('principal:a'), false],
    ['a file that is not the shape of a dump, which the server names', undefined, [{}], false],
  ])('%s', (_, masked, tables, refused) => {
    expect(isMaskedImport(masked, tables)).toBe(refused);
  });
});
