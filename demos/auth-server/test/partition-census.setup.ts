import { afterAll, vi } from 'vitest';
import { routeQuery, type Query, type QueryMethod } from '../src/partition-route.js';

/**
 * K-71's census, held on every node suite (`vitest.config.ts`): each query Better Auth and its
 * plugins make through the issuer's database is routed by `routeQuery`, and a file whose flows
 * made one the table cannot place fails, naming the query and where it came from.
 *
 * The suites drive the issuer's real flows (sign-up, sign-in by every method, the OIDC code and
 * refresh grants, introspection, revocation, linking, logout, the admin plugin, SCIM, the
 * Management API), so a Better Auth upgrade or a new plugin that looks a person up by something
 * a partition cannot be chosen from is red here, in the PR that brings it, rather than at run time
 * on a partitioned issuer.
 *
 * It observes only: the query runs on the suite's own database exactly as before.
 */

const METHODS: ReadonlySet<string> = new Set<QueryMethod>([
  'create',
  'findOne',
  'findMany',
  'count',
  'update',
  'updateMany',
  'delete',
  'deleteMany',
  'consumeOne',
  'incrementOne',
]);

const unroutable = new Map<string, string>();

function census(method: string, arg: Record<string, unknown> | undefined): void {
  if (!arg || typeof arg.model !== 'string') return;
  const query: Query = {
    method: method as QueryMethod,
    model: arg.model,
    where: Array.isArray(arg.where) ? arg.where : undefined,
    data: method === 'create' ? (arg.data as Record<string, unknown> | undefined) : undefined,
    join: arg.join && typeof arg.join === 'object' ? Object.keys(arg.join) : undefined,
  };
  const route = routeQuery(query);
  if (route.to !== 'unroutable' || unroutable.has(route.reason)) return;
  const from = new Error().stack?.split('\n').slice(3, 8).join('\n') ?? '';
  unroutable.set(route.reason, from);
}

function observed<T extends object>(adapter: T): T {
  return new Proxy(adapter, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function' || typeof prop !== 'string') return value;
      if (METHODS.has(prop)) {
        return (arg: Record<string, unknown> | undefined) => {
          census(prop, arg);
          return value.call(target, arg);
        };
      }
      if (prop === 'transaction') {
        return (run: (trx: object) => unknown) => value.call(target, (trx: object) => run(observed(trx)));
      }
      return value;
    },
  });
}

vi.mock('better-auth/adapters/drizzle', async (importOriginal) => {
  const original = await importOriginal<typeof import('better-auth/adapters/drizzle')>();
  const drizzleAdapter = ((...args: Parameters<typeof original.drizzleAdapter>) => {
    const factory = original.drizzleAdapter(...args);
    return (options: Parameters<typeof factory>[0]) => observed(factory(options));
  }) as typeof original.drizzleAdapter;
  return { ...original, drizzleAdapter };
});

afterAll(() => {
  if (unroutable.size === 0) return;
  const lines = [...unroutable].map(([reason, from]) => `- ${reason}\n${from}`);
  throw new Error(
    `K-71 census: ${unroutable.size} quer${unroutable.size === 1 ? 'y' : 'ies'} a partitioned issuer could not place ` +
      `(src/partition-route.ts):\n${lines.join('\n')}`,
  );
});
