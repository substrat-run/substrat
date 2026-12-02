const http = require('node:http');
http.createServer(async (req, res) => {
  const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (req.headers['x-service-token'] !== 'fixture-service-token') return send(403, { detail: 'forbidden' });
  if (!req.headers['x-substrat-tenant']) return send(400, { detail: 'tenant context is required' });
  const path = new URL(req.url, 'http://mock.test').pathname;
  if (path === '/internal/projects') return send(200, { tenant: req.headers['x-substrat-tenant'], projects: [] });
  if (path === '/internal/project-repository') {
    const url = new URL(req.url, 'http://mock.test');
    if (req.method === 'GET') {
      return send(200, url.searchParams.get('slug') === 'acme/hosted'
        ? { outcome: 'unchanged', status: { state: 'artifacts', projectId: 'P2', branch: 'main' } }
        : { outcome: 'unchanged', status: { state: 'none' } });
    }
    let body = req.body;
    if (!body) { let raw = ''; for await (const chunk of req) raw += chunk; body = JSON.parse(raw); }
    if (typeof body === 'string') body = JSON.parse(body);
    if (body.slug === 'acme/hosted') {
      return send(200, { outcome: 'refused', status: { state: 'artifacts', projectId: 'P2', branch: 'main' }, reason: 'this vertical already builds from a hosted repository, which a connected GitHub repository does not replace; its project is kept as it is' });
    }
    if (body.association.owner === 'unconnected') return send(409, { detail: 'GitHub repository access refused (404); check the team connection and repository permissions' });
    return send(200, { outcome: 'created', status: { state: 'github', projectId: `project-${req.headers['x-substrat-tenant']}`, ...body.association } });
  }
  if (path === '/internal/builds/01M6R10KTYPSD5MNDWBTFKEBK0') return send(200, { buildId: '01M6R10KTYPSD5MNDWBTFKEBK0', slug: null, outcome: 'interrupted', steps: [], interruption: 'Error: Network connection lost.' });
  if (path.startsWith('/internal/builds/')) return send(404, { detail: 'no such build' });
  if (path !== '/internal/build' || req.method !== 'POST') return send(501, { detail: 'Endpoint not modeled' });
  let input = req.body;
  if (!input) { let body = ''; for await (const chunk of req) body += chunk; input = JSON.parse(body); }
  if (typeof input === 'string') input = JSON.parse(input);
  const version = input.request?.version;
  if (version === 'failed') return send(422, { detail: 'dependency installation failed' });
  if (version === 'unavailable') return send(503, { detail: 'sandbox capacity unavailable' });
  if (version === 'interrupted') return send(502, { detail: 'the build service stopped before it answered', diagnostic: 'Error: Network connection lost.' });
  const form = new FormData();
  if (version !== 'malformed') form.set('buildResult', JSON.stringify({
    projectId: `project-${req.headers['x-substrat-tenant']}`,
    revision: input.request.revision,
    dataLoss: { status: 'passed', authored: 0 },
  }));
  form.set('manifest', JSON.stringify({ version }));
  form.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
  const response = new Response(form);
  res.writeHead(200, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(process.env.PORT);
