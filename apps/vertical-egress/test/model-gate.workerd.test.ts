import { MODEL_GATE_CALLS_ENTRYPOINT, MODEL_GATE_ENTRYPOINT } from '@substrat-run/contracts';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * The model gate on workerd (D-101): the exit's `ModelGate` entrypoint reached the way a store script
 * reaches it, over a service binding whose props name the app and the driver, with its real
 * `ModelBudget` object. Workers AI and the control plane's `ModelGateCalls` are stand-in entrypoints.
 * What it holds: the vectors cross the RPC as one `Float32Array`, the props are the binding's,
 * parallel calls against one budget never pass the last byte, and each answered call's line reaches
 * the control plane's stand-in once, over the binding's real stub, with nothing logged as failed.
 */

const compatibilityDate = '2025-01-01';
const APP = 'todo';
const SCOPE = '01J00000000000000000000S01';
/** Each case its own tenant, so each has its own budget object. */
const tenant = (n: number) => `01JTESTGATETENANT0000000${String(n).padStart(2, '0')}`;

const CALLER = `export default {
  async fetch(request, env) {
    const { claim, ask } = await request.json();
    const answer = await env.GATE.embed(claim, ask);
    if (!answer.ok) return Response.json(answer);
    const v = answer.vectors;
    return Response.json({
      ok: true, model: answer.model, dimensions: answer.dimensions, usage: answer.usage,
      float32: v instanceof Float32Array, length: v.length, byteLength: v.byteLength,
      probe: [v[0], v[1], v[answer.dimensions], v[v.length - 1]],
    });
  },
};`;

/**
 * The control plane's stand-in keeps each line it is given; `GET /lines?tenant=&count=` answers once it
 * holds that many, or after ten seconds. Its first record for `FLAKY` fails, as a plane that blips.
 */
const PLANE = `import { WorkerEntrypoint } from 'cloudflare:workers';
const lines = [];
const waiting = [];
let blipped = false;
export class ${MODEL_GATE_CALLS_ENTRYPOINT} extends WorkerEntrypoint {
  async scope() { return { ok: true, jurisdiction: 'global', heldUntil: null }; }
  async budget() { return { standingBytes: null, raise: null }; }
  async record(line, requestId) {
    if (line.attribution.tenant === '${tenant(4)}' && !blipped) {
      blipped = true;
      throw new Error('control plane down');
    }
    const recorded = !lines.some((l) => l.requestId === requestId);
    if (recorded) lines.push({ requestId, tenant: line.attribution.tenant, quantity: line.quantity });
    for (const wake of waiting.splice(0)) wake();
    return { ok: true, recorded };
  }
}
export default {
  async fetch(request) {
    const url = new URL(request.url);
    const tenant = url.searchParams.get('tenant');
    const count = Number(url.searchParams.get('count'));
    const mine = () => lines.filter((l) => l.tenant === tenant);
    const deadline = Date.now() + 10000;
    while (mine().length < count && Date.now() < deadline) {
      await Promise.race([new Promise((wake) => waiting.push(wake)), new Promise((wake) => setTimeout(wake, 50))]);
    }
    return Response.json(mine());
  },
};`;

const AI = `import { WorkerEntrypoint } from 'cloudflare:workers';
export class FakeAi extends WorkerEntrypoint {
  async run(model, inputs) {
    if (model !== '@cf/baai/bge-m3' || inputs.truncate_inputs !== false) throw new Error('unexpected call');
    return { data: inputs.text.map((_, i) => Array.from({ length: 1024 }, (_, j) => i + j / 1024)), shape: [inputs.text.length, 1024], pooling: 'cls' };
  }
}
export default { fetch: () => new Response('Workers AI stand-in') };`;

let mf: Miniflare;
/** What the workers wrote to stdout and stderr. */
let printed = '';

/** The lines the control plane's stand-in holds for `tenantId`, once it holds `count` of them (or after ten seconds). */
const linesOf = async (tenantId: string, count: number) =>
  (await (await (await mf.getWorker('plane')).fetch(`http://plane/lines?tenant=${tenantId}&count=${count}`)).json()) as { requestId: string; quantity: number }[];

const embed = async (claim: unknown, ask: unknown) =>
  (await (await mf.dispatchFetch('http://caller/', { method: 'POST', body: JSON.stringify({ claim, ask }) })).json()) as Record<string, unknown>;

beforeAll(async () => {
  const egress = (
    await build({
      entryPoints: [fileURLToPath(new URL('../src/index.ts', import.meta.url).href)],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      conditions: ['workerd', 'worker', 'import'],
      mainFields: ['module', 'main'],
      external: ['cloudflare:workers'],
      write: false,
    })
  ).outputFiles[0]!.text;
  mf = new Miniflare({
    workers: [
      {
        name: 'caller',
        modules: true,
        script: CALLER,
        compatibilityDate,
        serviceBindings: { GATE: { name: 'egress', entrypoint: MODEL_GATE_ENTRYPOINT, props: { app: APP, driver: 'graph' } } },
      },
      {
        name: 'egress',
        modules: true,
        script: egress,
        compatibilityDate,
        bindings: { MODEL_GATE: 'on', MODEL_GATE_DAILY_BYTES: '10' },
        durableObjects: { MODEL_BUDGET: 'ModelBudget' },
        serviceBindings: {
          MODEL_GATE_CALLS: { name: 'plane', entrypoint: MODEL_GATE_CALLS_ENTRYPOINT },
          AI: { name: 'ai', entrypoint: 'FakeAi' },
        },
      },
      { name: 'plane', modules: true, script: PLANE, compatibilityDate },
      { name: 'ai', modules: true, script: AI, compatibilityDate },
    ],
    handleRuntimeStdio: (stdout: Readable, stderr: Readable) => {
      for (const stream of [stdout, stderr]) stream.on('data', (chunk: Buffer) => (printed += chunk.toString()));
    },
  });
  await mf.ready;
});

afterAll(async () => {
  await mf?.dispose();
});

describe('the model gate over a service binding (D-101)', () => {
  it('answers the vectors as one Float32Array across the RPC, intact', async () => {
    const answer = await embed({ tenantId: tenant(1), scopeId: SCOPE, app: APP }, { texts: ['ab', 'cd'] });
    expect(answer).toEqual({
      ok: true,
      model: 'cloudflare:@cf/baai/bge-m3',
      dimensions: 1024,
      usage: { texts: 2, bytes: 4, inputTokens: null },
      float32: true,
      length: 2048,
      byteLength: 8192,
      probe: [0, 1 / 1024, 1, 1 + 1023 / 1024],
    });
    expect(await linesOf(tenant(1), 1)).toEqual([{ requestId: expect.any(String), tenant: tenant(1), quantity: 4 }]);
    expect(printed).not.toMatch(/model-gate\.record-/);
  });

  it("takes the app from the binding's props, so a claim for another app is refused", async () => {
    expect(await embed({ tenantId: tenant(2), scopeId: SCOPE, app: 'notes' }, { texts: ['ab'] })).toMatchObject({ ok: false, status: 403, code: 'not-on-record' });
  });

  it('never lets parallel calls pass the last byte: of five 3-byte calls against 10 bytes, three pass', async () => {
    const claim = { tenantId: tenant(3), scopeId: SCOPE, app: APP };
    const answers = await Promise.all(Array.from({ length: 5 }, () => embed(claim, { texts: ['abc'] })));
    expect(answers.filter((a) => a.ok)).toHaveLength(3);
    expect(answers.filter((a) => a.code === 'budget')).toHaveLength(2);
    // One line per answered call, each under its own request id, and none for the refused ones.
    const lines = await linesOf(tenant(3), 3);
    expect(lines).toHaveLength(3);
    expect(new Set(lines.map((l) => l.requestId)).size).toBe(3);
    expect(printed).not.toMatch(/model-gate\.record-|model-budget\./);
  });

  it('keeps a line the control plane failed to take, and the next admit records it through the real stub', async () => {
    const claim = { tenantId: tenant(4), scopeId: SCOPE, app: APP };
    expect(await embed(claim, { texts: ['ab'] })).toMatchObject({ ok: true });
    // The line rides in the settle right after this log; the next admit then finds it kept.
    for (let i = 0; i < 1000 && !printed.includes('model-gate.record-deferred'); i++) await new Promise((wake) => setTimeout(wake, 10));
    expect(await embed(claim, { texts: ['cd'] })).toMatchObject({ ok: true });
    const lines = await linesOf(tenant(4), 2);
    expect(lines).toHaveLength(2);
    expect(new Set(lines.map((l) => l.requestId)).size).toBe(2);
    expect(printed).toMatch(/model-gate\.record-deferred/);
    expect(printed).not.toMatch(/model-gate\.record-failed|model-budget\./);
  });
});
