/**
 * `defineAuthRoutes` (#4651): a route that is not an operation, declared so the generated client
 * can type a call to it. What it refuses, it refuses when the module loads.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineAuthRoutes, isAuthRoute } from '../src/index.js';

describe('defineAuthRoutes', () => {
  it('declares each route as an HTTP binding beside its schemas, marked as an auth route', () => {
    const input = z.object({ token: z.string() });
    const output = z.object({ ok: z.literal(true), principal: z.string() });
    const routes = defineAuthRoutes({
      'claim-owner': { method: 'POST', path: '/claim-owner', summary: 'Claim the owner seat', input, output },
      'signup-state': { method: 'GET', path: '/signup/{site}', summary: 'Sign-up', input: z.object({ site: z.string() }), output },
    });
    expect(routes['claim-owner']).toEqual({ kind: 'substrat.auth-route', summary: 'Claim the owner seat', http: { method: 'POST', path: '/claim-owner' }, input, output });
    expect(isAuthRoute(routes['signup-state'])).toBe(true);
    expect(isAuthRoute({ http: { method: 'GET', path: '/x' }, output })).toBe(false);
  });

  it.each([
    ['a name that is not kebab-case', { Signup: { method: 'GET', path: '/signup', summary: 's', output: z.object({}) } }, /'Signup' is not a route name/],
    ['a path outside the API base', { signup: { method: 'GET', path: 'signup', summary: 's', output: z.object({}) } }, /path 'signup'/],
    ['a path parameter no input field names', { signup: { method: 'GET', path: '/signup/{site}', summary: 's', output: z.object({}) } }, /\{site\}, which its input does not declare/],
    ['a method HTTP routing does not take here', { signup: { method: 'HEAD', path: '/signup', summary: 's', output: z.object({}) } }, /method 'HEAD'/],
  ])('refuses %s', (_what, routes, message) => {
    expect(() => defineAuthRoutes(routes as never)).toThrow(message);
  });
});
