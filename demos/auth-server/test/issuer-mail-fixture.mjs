import { WorkerEntrypoint } from 'cloudflare:workers';

const scopes = new Map();

/** A counting platform sender reached through the same kind of service binding as production. */
export class IssuerMailBrokerCalls extends WorkerEntrypoint {
  configure(scope, mode) {
    const state = scopes.get(scope) ?? { kicks: 0, sent: [] };
    scopes.set(scope, { ...state, mode });
  }

  status(scope) {
    const { held: _held, release: _release, ...state } = scopes.get(scope) ?? {};
    return state;
  }

  async drain(tenant, scope, path) {
    const state = scopes.get(scope);
    const base = 'https://auth-server.test/internal/platform-requests';
    const headers = { 'content-type': 'application/json', 'x-substrat-platform': 'test-platform-secret' };
    const q = new URLSearchParams({ tenantId: tenant, scopeId: scope, broker: path === 'broker-kick' ? 'live' : 'shadow' });
    if (path === 'broker-kick') q.set('issuerMailBroker', 'true');
    const response = await this.env.ISSUER.fetch(base + '?' + q, { headers });
    if (!response.ok) throw new Error(`test fixture could not read the issuer journal (${response.status}): ${await response.text()}`);
    for (const row of await response.json()) {
      if (row.kind !== 'send-email') continue;
      state.sent.push(row.id);
      const settled = await this.env.ISSUER.fetch(base + '/settle', {
        method: 'POST',
        headers,
        body: JSON.stringify({ tenantId: tenant, scopeId: scope, id: row.id, status: 'done', result: { deliveryPath: path } }),
      });
      if (!settled.ok) throw new Error('test fixture could not settle the issuer mail');
    }
  }

  /** Every later kick waits inside the receiver until `release`; `status(scope).waiting` counts them. */
  hold(scope) {
    const state = scopes.get(scope);
    let release;
    const held = new Promise((r) => (release = r));
    scopes.set(scope, { ...state, held, release, waiting: 0 });
  }

  release(scope) {
    const state = scopes.get(scope);
    state.release?.();
    scopes.set(scope, { ...state, held: undefined, release: undefined });
  }

  async kick(tenant, scope) {
    const state = scopes.get(scope);
    if (state?.held) {
      state.waiting++;
      await state.held;
    }
    if (!state || state.mode === 'off') return 'not-live';
    state.kicks++;
    if (state.kicks === 1) throw new Error('test fixture lost the kick before execution');
    await this.drain(tenant, scope, 'broker-kick');
    if (state.kicks === 2) throw new Error('test fixture lost the acknowledgement after execution');
    return 'driven';
  }
}
