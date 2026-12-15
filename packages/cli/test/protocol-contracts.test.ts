/**
 * D-89 (row 14 step 4): `substrat.offers`/`substrat.uses` name the platform's member-less protocol
 * contracts in package.json, and a push folds them into the `provides`/`requires` that run today.
 */
import { expect, it, vi } from 'vitest';
import { checkedProtocolContracts } from '../src/push.js';

it.each([
  ['an issuer that offers the contract', { offers: ['@substrat/oidc-issuer@1'] }, { provides: ['oidc-issuer'], requires: undefined }, null],
  ['an app that uses it beside a connector', { uses: ['@substrat/oidc-issuer@1'], requires: ['scrive'] }, { provides: undefined, requires: ['scrive', 'oidc-issuer'] }, null],
  [
    'an app still writing the capability',
    { requires: ['oidc-issuer', 'scrive'] },
    { provides: undefined, requires: ['oidc-issuer', 'scrive'] },
    `Write instead: "uses": ["@substrat/oidc-issuer@1"], and drop 'oidc-issuer' from \`substrat.requires\`.`,
  ],
])('substrat push carries %s as the capability it stands for', (_, declared, carried, warns) => {
  const warn = vi.fn();
  expect(checkedProtocolContracts(declared, warn)).toEqual(carried);
  if (warns === null) expect(warn).not.toHaveBeenCalled();
  else expect(String(warn.mock.calls[0]?.[0])).toContain(warns);
});

it('substrat push refuses a contract with members in substrat.uses before uploading anything', () => {
  expect(() => checkedProtocolContracts({ uses: ['@todo/identity.person@1'] }, () => {})).toThrow(
    /is not a platform protocol contract .* used in spec\/model\.ts/,
  );
});

it.each([
  { uses: ['@substrat/oidc-issuer@1'], requires: 'scrive' },
  { uses: ['@substrat/oidc-issuer@1'], requires: ['scrive', 42] },
  { offers: ['@substrat/oidc-issuer@1'], provides: 'scrive' },
  { offers: ['@substrat/oidc-issuer@1'], provides: ['scrive', null] },
])('refuses malformed legacy capabilities alongside a protocol contract: %j', (declaration) => {
  expect(() => checkedProtocolContracts(declaration, () => {})).toThrow(/substrat\.(requires|provides): expected a list/);
});
