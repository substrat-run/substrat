import { DurableObject, env as ambient } from 'cloudflare:workers';
import {
  STORE_SESSION_OTHER_ACTOR_CODE,
  STORE_SESSION_OTHER_ACTOR_STATUS,
  storeSessionActorVerdict,
} from '@substrat-run/contracts/store-actor';
import { STORE_NAME_KEY } from './names.js';

/**
 * The test driver. Its counter moves only when the entry constructed it and handed it a call.
 * `env` answers the binding names the driver was constructed with, `ambient` the ones its module
 * reads from `cloudflare:workers`, `exports` what `ctx.exports` reaches, `echo` the exact body it
 * received and `inspect` its UTF-8 byte count and SHA-256 (for a body too big to echo), `arm` sets an alarm and `alarmed` counts the alarms the entry forwarded, `seen`
 * counts the calls this instance has had (in memory, so a driver built per call answers 1), `actor`
 * the actor header the entry handed it, or null (K-67). `session` opens or resumes the session its
 * input names, tied to the actor on first use, and refuses another actor on it (K-67): what a driver
 * that keeps sessions does, by contracts' `storeSessionActorVerdict`. `substrat.erase` drops the
 * sessions bound to the actors it is handed, and counts them.
 * `refuse` answers a 404 refusal in the envelope, `fail` a 500 one carrying a traceback, and
 * `garble` a 500 that is not the envelope. The reserved operations a suite calls answer the way a
 * driver's must, from the counter. It takes no settings namespace (D-100): both settings operations
 * answer 404 `settings_unknown` whatever they name.
 *
 * D-99: `embed` calls the `EMBED` capability with its input's texts and answers what came back
 * (`absent` when its env has none). `arm-embed` sets an alarm `after` ms on that calls `EMBED`, first
 * rewriting the entry's stored name to `name` when the input gives one, as a driver must not;
 * `alarm-embed` answers what that alarm got, and how many calls its instance had served before it.
 */
/** What a driver reads of an `EMBED` answer: enough to see the vectors crossed as one Float32Array. */
type EmbedSeen = { ok: boolean; status?: number; code?: string; model?: string; dimensions?: number; vectors?: unknown };
const seenOf = (answer: EmbedSeen) =>
  answer.ok
    ? { ok: true, model: answer.model, dimensions: answer.dimensions, float32: answer.vectors instanceof Float32Array, values: Array.from(answer.vectors as Float32Array) }
    : { ok: false, status: answer.status, code: answer.code };

export class CounterStore extends DurableObject<Record<string, unknown>> {
  #seen = 0;

  /** The `EMBED` capability, called as a driver calls it: never inside a storage transaction (K-62). */
  async #embed(texts: unknown): Promise<unknown> {
    const capability = this.env.EMBED as { embed(texts: unknown, model?: string | null): Promise<EmbedSeen> } | undefined;
    return capability ? seenOf(await capability.embed(texts, null)) : 'absent';
  }

  override async fetch(request: Request): Promise<Response> {
    this.#seen += 1;
    const raw = await request.text();
    const body = JSON.parse(raw) as {
      operation?: string;
      input?: { by?: number; abort?: boolean; session?: string; actors?: string[]; texts?: string[]; name?: string; after?: number };
    };
    const current = (await this.ctx.storage.get<number>('n')) ?? 0;
    switch (body.operation) {
      case 'read':
        return Response.json({ result: current });
      case 'env':
        return Response.json({ result: Object.keys(this.env).sort() });
      case 'ambient':
        return Response.json({ result: Object.keys((ambient ?? {}) as object).sort() });
      case 'exports': {
        // Looked up by name: a loopback export need not be enumerable.
        const exports: unknown = Reflect.get(this.ctx, 'exports');
        const reached = ['SubstratStoreObject', 'default'].filter(
          (name) => exports !== null && typeof exports === 'object' && Reflect.get(exports, name) !== undefined,
        );
        return Response.json({ result: reached });
      }
      case 'echo':
        return Response.json({ result: raw });
      case 'inspect': {
        const bytes = new TextEncoder().encode(raw);
        const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
        return Response.json({ result: { bytes: bytes.length, sha256: [...hash].map((b) => b.toString(16).padStart(2, '0')).join('') } });
      }
      case 'seen':
        return Response.json({ result: this.#seen });
      case 'actor':
        return Response.json({ result: request.headers.get('x-substrat-store-actor') });
      case 'session': {
        const key = `session:${body.input?.session ?? ''}`;
        const actor = request.headers.get('x-substrat-store-actor');
        const verdict = storeSessionActorVerdict(await this.ctx.storage.get<string>(key), actor);
        if (verdict === 'refuse') {
          const status = STORE_SESSION_OTHER_ACTOR_STATUS;
          return Response.json({ error: { code: STORE_SESSION_OTHER_ACTOR_CODE, status } }, { status });
        }
        if (verdict === 'bind') await this.ctx.storage.put(key, actor);
        return Response.json({ result: verdict });
      }
      case 'arm':
        await this.ctx.storage.setAlarm(Date.now());
        return Response.json({ result: null });
      case 'alarmed':
        return Response.json({ result: (await this.ctx.storage.get<number>('alarms')) ?? 0 });
      case 'embed':
        return Response.json({ result: await this.#embed(body.input?.texts ?? ['alpha', 'beta']) });
      case 'arm-embed':
        if (body.input?.name !== undefined) this.ctx.storage.kv.put(STORE_NAME_KEY, body.input.name);
        this.ctx.storage.kv.put('embed-on-alarm', true);
        await this.ctx.storage.setAlarm(Date.now() + (body.input?.after ?? 0));
        // For a test: lose this instance once the rewrite is stored, so no later call writes the name back.
        if (body.input?.abort) {
          await this.ctx.storage.sync();
          this.ctx.abort('the test asked');
        }
        return Response.json({ result: null });
      case 'alarm-embed':
        return Response.json({ result: this.ctx.storage.kv.get('alarm-embed') ?? null });
      case 'refuse':
        return Response.json({ error: { code: 'session.unknown', status: 404, body: { message: 'no session s1' } } }, { status: 404 });
      case 'fail':
        return Response.json({ error: { code: 'host_failed', status: 500, body: 'Traceback: storage path /data/s1' } }, { status: 500 });
      case 'garble':
        return new Response('Traceback: storage path /data/s1', { status: 500 });
      case 'substrat.size':
        return Response.json({ result: { bytes: current } });
      case 'substrat.wipe':
        // As a driver may: everything goes, the entry's tombstone with it, and the entry writes it back.
        await this.ctx.storage.deleteAll();
        return Response.json({ result: {} });
      case 'substrat.selfcheck':
        // For a test: lose this instance, and what it held in memory, as an eviction does.
        if (body.input?.abort) this.ctx.abort('the test asked');
        return Response.json({ result: {} });
      case 'substrat.stage-page':
        return Response.json({ result: { staged: true } });
      case 'substrat.read-settings':
      case 'substrat.write-settings':
        return Response.json({ error: { code: 'settings_unknown', status: 404 } }, { status: 404 });
      case 'substrat.erase': {
        // K-67: a session bound to one of the erased person's actors goes, and is counted.
        const actors = new Set(body.input?.actors ?? []);
        const bound = await this.ctx.storage.list<string>({ prefix: 'session:' });
        const gone = [...bound].filter(([, actor]) => actors.has(actor)).map(([key]) => key);
        await this.ctx.storage.delete(gone);
        return Response.json({ result: { erased: gone.length } });
      }
      default: {
        const next = current + (body.input?.by ?? 1);
        await this.ctx.storage.put('n', next);
        return Response.json({ result: next });
      }
    }
  }

  override async alarm(): Promise<void> {
    await this.ctx.storage.put('alarms', ((await this.ctx.storage.get<number>('alarms')) ?? 0) + 1);
    if (this.ctx.storage.kv.get('embed-on-alarm') === undefined) return;
    this.ctx.storage.kv.delete('embed-on-alarm');
    const fetchesBefore = this.#seen;
    this.ctx.storage.kv.put('alarm-embed', { answer: await this.#embed(['alarm']), fetchesBefore });
  }
}
