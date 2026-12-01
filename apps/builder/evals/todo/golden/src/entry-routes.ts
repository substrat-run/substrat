/**
 * This app's HTTP routes of its own, outside its declared operations: the module
 * `substrat.entry.routes` names in package.json, which the generated worker entry
 * (`src/worker.generated.ts`) mounts behind sign-in and ahead of the declared operations.
 * A route here runs as the person signed in: `stub` is their scope, 401 for nobody.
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
