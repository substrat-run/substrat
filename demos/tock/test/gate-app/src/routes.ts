/** The app's own route, in the routes facet: makes the calls it is handed by its own `fetch`, and says what each got. */
import { attempt } from './try.js';

interface Ask {
  url: string;
  init?: RequestInit;
}

export function mountRoutes(app: { post(path: string, handler: (c: { req: { json(): Promise<unknown> }; json(v: unknown): Response }) => Promise<Response>): unknown }): void {
  app.post('/api/tries', async (c) => {
    const got: string[] = [];
    for (const { url, init } of (await c.req.json()) as Ask[]) got.push(await attempt(url, init));
    return c.json({ got });
  });
}
