/** Three credentials of one provider, one per way the gate puts a secret in a request (D-91). */
import { defineConnectors } from '@substrat-run/vertical-host/connectors';

const sentTo = { hosts: ['api.declared.example'] };

export const connectors = defineConnectors({
  'gate.crm': {
    label: 'CRM',
    description: 'A provider only this suite answers for.',
    fields: [
      { key: 'apiKey', label: 'API key', secret: true, sentTo, injectAs: { as: 'bearer' } },
      { key: 'login', label: 'Login', secret: false },
      { key: 'pairSecret', label: 'Secret', secret: true, sentTo, injectAs: { as: 'pair', name: 'x-auth', login: 'login', encoding: 'plain' } },
      { key: 'password', label: 'Password', secret: true, sentTo, injectAs: { as: 'json', member: ['password'], encodings: ['plain'] } },
    ],
    grants: [],
    probeCandidate: async () => ({ ok: true, accountRef: 'a', accountLabel: 'A' }),
    probe: async () => ({ ok: true, accountRef: 'a', accountLabel: 'A' }),
  },
});
