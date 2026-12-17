import { expect, it } from 'vitest';
import { contractChoiceComplete } from '../src/components/ContractPicker';

// D-89 (owner decision 2026-12-17): an optional use left unchosen is left unbound, so it never holds the form.
it('owes no choice for an optional use with several candidates, and one for a required use', () => {
  const two = [{ scopeId: 's-a', name: 'A' }, { scopeId: 's-b', name: 'B' }];
  const choices = (optional: boolean) => ({
    plugin: false,
    hosts: [],
    uses: [{ contract: '@acme/lists@1', ...(optional ? { optional: true as const } : {}), candidates: two }],
    refusal: null,
  });
  expect(contractChoiceComplete(choices(true), {})).toBe(true);
  expect(contractChoiceComplete(choices(false), {})).toBe(false);
  expect(contractChoiceComplete(choices(false), { uses: { '@acme/lists@1': 's-b' } })).toBe(true);
});
