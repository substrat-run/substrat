import { readFileSync } from 'node:fs';
const tok = process.env.CLOUDFLARE_API_TOKEN;
const A = '<account>', NS = 'substrat-spike-container-passes', S = 'spike-raw-upload';
const DIGEST = 'registry.cloudflare.com/<account>/spike-container-passes-passbox-ffmpeg@sha256:<digest>';
const api = (p, init = {}) => fetch(`https://api.cloudflare.com/client/v4/accounts/${A}${p}`, { ...init, headers: { authorization: `Bearer ${tok}`, ...(init.headers ?? {}) } }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
const step = process.argv[2];
if (step === 'upload') {
  const code = readFileSync('/tmp/spike-cp/user/index.js', 'utf8');
  const metadata = { main_module: 'index.js', compatibility_date: '2026-11-01',
    bindings: [{ type: 'durable_object_namespace', name: 'PASSBOX', class_name: 'PassBox' }],
    containers: [{ class_name: 'PassBox', images: { ffmpeg: DIGEST } }],
    migrations: { new_tag: 'v1', new_sqlite_classes: ['PassBox'] } };
  const form = new FormData();
  form.set('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }), 'metadata.json');
  form.set('index.js', new Blob([code], { type: 'application/javascript+module' }), 'index.js');
  const t = Date.now();
  const r = await api(`/workers/dispatch/namespaces/${NS}/scripts/${S}`, { method: 'PUT', body: form });
  console.log('upload', r.status, Date.now() - t, 'ms', JSON.stringify(r.body?.errors ?? r.body?.result?.id));
}
if (step === 'bindings') {
  const r = await api(`/workers/dispatch/namespaces/${NS}/scripts/${S}/bindings`);
  console.log(r.status, JSON.stringify(r.body?.result ?? r.body?.errors));
  const s = await api(`/workers/dispatch/namespaces/${NS}/scripts/${S}/settings`);
  console.log('settings', s.status, JSON.stringify(s.body?.result?.bindings ?? s.body?.errors));
}
if (step === 'app') {
  const r = await api(`/containers/applications`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: `${S}-passbox`, scheduling_policy: 'durable_object', durable_objects: { namespace_id: process.argv[3] } }) });
  console.log('app', r.status, JSON.stringify(r.body).slice(0, 400));
}
if (step === 'apps') { const r = await api('/containers/applications'); console.log(JSON.stringify((r.body?.result ?? r.body).map?.((a) => [a.id, a.name]) ?? r.body).slice(0, 800)); }
if (step === 'del-app') { const r = await api(`/containers/applications/${process.argv[3]}`, { method: 'DELETE' }); console.log('del', r.status, JSON.stringify(r.body).slice(0, 200)); }
