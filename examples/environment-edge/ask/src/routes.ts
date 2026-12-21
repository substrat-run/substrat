/**
 * edge-ask's one route of its own: `POST /api/ask-now {text}` calls edge-answer directly (#1706) and
 * answers with the scope that asked beside what came back. It is a route because module code has no
 * network. A refusal is answered in the platform's own words.
 *
 * The direct call reads (D-90): it asks `answer/peek`, which keeps nothing. Giving an answer is a
 * write in another app, so it is queued by `ask/queue` (`POST /api/questions`) and never made here.
 *
 * Written against the `Env` and `EntryRoutes` the generated entry exports, so this file is compiled
 * with the entry (`tsconfig.worker.json`).
 */
import type { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { peerClient } from '@substrat-run/vertical-host';
import type { EntryRoutes, Env } from './worker.generated.js';

const answerer = peerClient('edge-answer');

export function mountRoutes(app: Hono<{ Bindings: Env }>, { stub }: EntryRoutes): void {
  app.post('/api/ask-now', async (c) => {
    const scope = await stub(c);
    const { scope_id } = await scope.invoke<{ scope_id: string }>('ask/authorize', {});
    const body = (await c.req.json().catch(() => ({}))) as { text?: unknown };
    if (typeof body.text !== 'string' || body.text === '') throw new HTTPException(400, { message: '`text` is the question' });
    return c.json({ asked_by: scope_id, answer: await answerer.invoke('answer/peek', { text: body.text }) });
  });
}
