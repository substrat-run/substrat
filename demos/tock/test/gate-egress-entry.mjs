/** The egress worker as deployed, its dispatch parameter read from the suite's header: what Cloudflare sets on `env`. */
import deployed from '../../../apps/vertical-egress/src/index.ts';

export * from '../../../apps/vertical-egress/src/index.ts';

export default {
  fetch(request, env, ctx) {
    const headers = new Headers(request.headers);
    const policy = JSON.parse(headers.get('x-suite-policy'));
    headers.delete('x-suite-policy');
    return deployed.fetch(new Request(request, { headers }), { ...env, OUTBOUND_POLICY: policy }, ctx);
  },
};
