/**
 * Routes an app serves that are not operations, declared so its generated client can type a call to
 * them (#4651). An operation runs as a principal in a scope; some routes cannot: signing up binds an
 * account that holds no principal anywhere yet, and the owner claim binds the person who redeems the
 * link. The app still writes the handler (or mounts the platform's); this declares only its method,
 * path, input and output, which is everything a client needs and nothing a server runs.
 *
 * ```ts
 * export const deskAuthRoutes = defineAuthRoutes({
 *   'claim-owner': {
 *     method: 'POST',
 *     path: '/claim-owner',
 *     summary: 'Claim the owner seat with the token from a claim link',
 *     input: z.object({ token: z.string().min(1) }),
 *     output: z.object({ ok: z.literal(true), principal: z.string() }),
 *   },
 * });
 * ```
 *
 * `substrat.client.authRoutes` names the export, and the client gets `claimOwner({ token })`. A path is
 * relative to the API base, as an operation's `http.path` is, and every `{param}` in it is a field of
 * the input. What this refuses, it refuses when the module loads.
 */
import type { z } from 'zod';

/** The methods an auth route may answer. */
export type AuthRouteMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const METHODS: ReadonlySet<string> = new Set<AuthRouteMethod>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

/** One route as an app declares it. */
export interface AuthRouteSpec {
  readonly method: AuthRouteMethod;
  /** Relative to the API base (`/claim-owner` is served at `/api/claim-owner`). */
  readonly path: string;
  readonly summary: string;
  /** The body (a write) or the query and path parameters (a read). Absent: the route takes none. */
  readonly input?: z.ZodType;
  readonly output: z.ZodType;
}

/** What marks a declared auth route, as `isAuthRoute` reads it. */
export const AUTH_ROUTE_KIND = 'substrat.auth-route';

/** A declared auth route: the shape an operation's HTTP binding has, so the client emits one call for either. */
export interface AuthRoute<S extends AuthRouteSpec = AuthRouteSpec> {
  readonly kind: typeof AUTH_ROUTE_KIND;
  readonly summary: string;
  readonly http: { readonly method: S['method']; readonly path: S['path'] };
  readonly input: S['input'];
  readonly output: S['output'];
}

/** Whether a value is a route `defineAuthRoutes` declared. */
export function isAuthRoute(value: unknown): value is AuthRoute {
  return typeof value === 'object' && value !== null && (value as { kind?: unknown }).kind === AUTH_ROUTE_KIND;
}

const NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const PATH = /^\/(?:[A-Za-z0-9_.-]+|\{[A-Za-z_]\w*\})(?:\/(?:[A-Za-z0-9_.-]+|\{[A-Za-z_]\w*\}))*$/;

/** Declare an app's auth-shaped routes for its generated client. */
export function defineAuthRoutes<const R extends Readonly<Record<string, AuthRouteSpec>>>(routes: R): { readonly [K in keyof R]: AuthRoute<R[K]> } {
  const out: Record<string, AuthRoute> = {};
  for (const [name, spec] of Object.entries(routes)) {
    const fail = (why: string): never => {
      throw new Error(`defineAuthRoutes: ${why}`);
    };
    if (!NAME.test(name)) fail(`'${name}' is not a route name; use kebab-case, as an operation's name is`);
    if (!METHODS.has(spec.method)) fail(`'${name}' has method '${String(spec.method)}'; it takes ${[...METHODS].join(', ')}`);
    if (!PATH.test(spec.path)) fail(`'${name}' has path '${spec.path}'; it is a path under the API base, starting with one '/'`);
    const shape = (spec.input as { shape?: Record<string, unknown> } | undefined)?.shape ?? {};
    for (const [, param] of spec.path.matchAll(/\{(\w+)\}/g)) {
      if (!(param! in shape)) fail(`'${name}' has {${param}}, which its input does not declare`);
    }
    out[name] = { kind: AUTH_ROUTE_KIND, summary: spec.summary, http: { method: spec.method, path: spec.path }, input: spec.input, output: spec.output };
  }
  return out as { readonly [K in keyof R]: AuthRoute<R[K]> };
}
