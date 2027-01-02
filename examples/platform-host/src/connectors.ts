/**
 * One connector, declared and never run: an app on the platform's host mounts no connector code yet, so a
 * connection to it is stored unchecked. It is here so a route can name a credential the app never holds.
 * Connect it with any made-up key, never a real one: GitHub answering 401 is what shows the key was sent.
 */
import { defineConnectors } from '@substrat-run/vertical-host/connectors';

export const connectors = defineConnectors({
  'fixture.github': {
    label: 'GitHub (fixture)',
    description: 'Shows that the platform puts a credential in a request. Type a made-up key.',
    fields: [{ key: 'token', label: 'A made-up key', secret: true, sentTo: { hosts: ['api.github.com'] }, injectAs: { as: 'bearer' } }],
    grants: [],
    probeCandidate: async () => ({ ok: false, error: 'this fixture checks no key' }),
    probe: async () => ({ ok: false, error: 'this fixture checks no key' }),
  },
});
