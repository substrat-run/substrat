import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';

// The pass's code: what the platform would bundle from the app's jobs/<name>.ts.
const BUNDLE = `
export default async function pass(ctx) {
  const out = { node: process.version, ffmpeg: null, internet: null, publicRead: null };
  try { const { execSync } = await import('node:child_process'); out.ffmpeg = execSync('ffmpeg -version').toString().split('\\n')[0]; } catch (e) { out.ffmpeg = 'absent: ' + String(e.message).slice(0, 80); }
  try { const r = await fetch('https://example.com/', { signal: AbortSignal.timeout(4000) }); out.internet = 'REACHED ' + r.status; } catch (e) { out.internet = 'blocked: ' + String(e.cause?.code ?? e.message).slice(0, 80); }
  try { const r = await fetch('http://egress.substrat.internal/https://example.com/'); out.publicRead = r.status + ' ' + (await r.text()).slice(0, 40); } catch (e) { out.publicRead = 'err ' + e.message; }
  return out;
}`;

// The boot every platform runtime would carry: fetch the pass bundle from the door, run it, post the outcome.
const BOOT = `
const t0 = Date.now();
const door = 'http://run.substrat.internal';
(async () => {
  const src = await (await fetch(door + '/bundle')).text();
  const fs = await import('node:fs'); fs.writeFileSync('/tmp/pass.mjs', src);
  const mod = await import('/tmp/pass.mjs');
  let body;
  try { body = { ok: true, result: await mod.default({}), bootMs: Date.now() - t0 }; } catch (e) { body = { ok: false, error: String(e) }; }
  await fetch(door + '/outcome', { method: 'POST', body: JSON.stringify(body) });
})().catch(async (e) => { console.error(e); process.exit(2); });
`;

export class RunDoor extends WorkerEntrypoint {
  async fetch(req) {
    const url = new URL(req.url);
    const box = this.env.PASSBOX.getByName(this.ctx.props.box);
    if (url.pathname === '/bundle') { await box.mark('bundleAt'); return new Response(BUNDLE); }
    if (url.pathname === '/outcome') { await box.outcome(await req.text()); return new Response('ok'); }
    return new Response('no', { status: 404 });
  }
}

export class EgressDoor extends WorkerEntrypoint {
  async fetch(req) {
    const target = new URL(req.url).pathname.slice(1);
    if (req.method !== 'GET') return new Response('public read is GET/HEAD', { status: 405 });
    const r = await fetch(target, { method: 'GET', redirect: 'manual' });
    return new Response(r.body, { status: r.status });
  }
}

export class PassBox extends DurableObject {
  async mark(k) { await this.ctx.storage.put(k, Date.now()); }
  async outcome(text) { await this.ctx.storage.put('outcome', text); await this.ctx.storage.put('outcomeAt', Date.now()); }
  async run(image, instance) {
    const c = this.ctx.container;
    if (!c) return { error: 'no ctx.container' };
    await this.ctx.storage.deleteAll();
    const name = this.ctx.id.name ?? 'x';
    const t = Date.now();
    await c.interceptOutboundHttp('run.substrat.internal', this.ctx.exports.RunDoor({ props: { box: name } }));
    await c.interceptOutboundHttp('egress.substrat.internal', this.ctx.exports.EgressDoor({ props: {} }));
    const img = image === 'managed' ? 'cloudflare/debian-trixie' : c.images[image];
    c.start({ image: img, instance, enableInternet: false, entrypoint: ['node', '-e', BOOT],
      labels: { 'substrat-tenant': 'spike-tenant', 'substrat-app': 'spike-app', 'substrat-scope': 'spike-scope' } });
    await this.ctx.storage.put('startAt', t);
    let exit;
    try { await c.monitor(); exit = 'exited'; } catch (e) { exit = 'error: ' + String(e); }
    const s = await this.ctx.storage.get(['startAt', 'bundleAt', 'outcomeAt', 'outcome']);
    return { image: img, instance, exit, coldStartMs: (s.get('bundleAt') ?? 0) - t, totalMs: Date.now() - t,
      outcome: s.get('outcome') ? JSON.parse(s.get('outcome')) : null, images: Object.keys(c.images ?? {}) };
  }
}

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    const image = u.searchParams.get('image') ?? 'managed';
    const instance = u.searchParams.get('instance') ?? 'lite';
    const box = env.PASSBOX.getByName(`${image}-${instance}-${Date.now()}`);
    return Response.json(await box.run(image, instance));
  },
};
