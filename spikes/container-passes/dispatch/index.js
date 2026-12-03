export default { async fetch(req, env) {
  if (req.headers.get('x-spike') !== env.SPIKE_KEY) return new Response('no', { status: 403 });
  return env.NS.get(req.headers.get('x-script') ?? 'spike-container-passes').fetch(req);
} };
