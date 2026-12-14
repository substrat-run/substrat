import { SHARED_ISSUER_CONFIG_KEY } from '@substrat-run/contracts';

export function signInEntries(issuer, client) {
  return [
    { key: 'substrat:auth', value: JSON.stringify({ mode: 'oidc', issuer, ...client }) },
    { key: SHARED_ISSUER_CONFIG_KEY, value: 'true' },
  ];
}
