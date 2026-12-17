import { expect, it } from 'vitest';
import { contractChoiceComplete, contractChoiceSent, hostUseText } from '../src/components/ContractPicker';

// D-89 (owner decision 2026-12-17): an optional use left unchosen is left unbound, so it never holds the form.
it('owes no choice for an optional use with several candidates, and one for a required use', () => {
  const two = [{ scopeId: 's-a', name: 'A' }, { scopeId: 's-b', name: 'B' }];
  const choices = (optional: boolean) => ({
    plugin: false,
    hosts: [],
    uses: [{ contract: '@acme/lists@1', ...(optional ? { optional: true as const } : {}), candidates: two }],
    refusal: null,
    hostUses: [],
  });
  expect(contractChoiceComplete(choices(true), {})).toBe(true);
  expect(contractChoiceComplete(choices(false), {})).toBe(false);
  expect(contractChoiceComplete(choices(false), { uses: { '@acme/lists@1': 's-b' } })).toBe(true);
});

// D-89 (owner decision 2026-12-17): another install's optional use this install alone fits is shown, with how it
// calls, and installing on the form sends it, whether or not the install owes a choice of its own.
it('sends the other installs\' optional uses the form showed, saying when one calls as the person', () => {
  const line = { scopeId: 's-todo', name: 'Todo', contract: '@acme/notes@1' };
  const choices = { plugin: false, hosts: [], uses: [], refusal: null, hostUses: [{ ...line, as: 'person', personalData: true }] };
  expect(contractChoiceSent(choices, {})).toEqual({ hostUses: [{ scopeId: 's-todo', contract: '@acme/notes@1' }] });
  expect(contractChoiceSent({ ...choices, refusal: 'no install offers it' }, {})).toBeUndefined();
  expect(hostUseText(choices.hostUses[0]!)).toBe(
    'Todo uses @acme/notes@1 when an install offers it, and calls as the signed-in person and receives personal data: this install is bound for it.',
  );
  expect(hostUseText(line)).toBe('Todo uses @acme/notes@1 when an install offers it: this install is bound for it.');
});
