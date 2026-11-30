/**
 * The bike shop's HTTP routes of its own, outside its declared operations: the module
 * `substrat.entry.routes` names in package.json, which the generated worker entry
 * (`src/worker.generated.ts`) mounts behind sign-in and ahead of the declared operations.
 *
 * There is one, `POST /api/invoke`, written once in `routes.ts` so the node server mounts the
 * same route. A route here runs as the person signed in: `stub` is their scope, 401 for nobody.
 * Add a route here only when an operation cannot say what it answers (a file to download, a
 * page, a webhook reading its raw body); anything else is an operation with `http`.
 *
 * Written against the `Env` and `EntryRoutes` the generated entry exports, so this file is
 * compiled with the worker (`tsconfig.worker.json`) and left out of the node program.
 */
import type { Hono } from 'hono';
import type { EntryRoutes, Env } from './worker.generated.js';
import { mountInvoke } from './routes.js';

export function mountRoutes(app: Hono<{ Bindings: Env }>, { stub }: EntryRoutes): void {
  mountInvoke(app, stub);
}
