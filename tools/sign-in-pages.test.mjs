/**
 * Fixtures for `sign-in-pages.mjs`: a page with a sign-in link must read the session and tell
 * "signed in without access" from signed out, judged across one app's sources, with an allowlist
 * that only shrinks.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appOf, check, judge } from './sign-in-pages.mjs';

/** The example pages' script before this gate: a session read that only knew signed in or not. */
const OLD_EXAMPLE = `
  const r = await fetch('/api/me');
  const body = await r.json().catch(() => ({}));
  if (r.ok && body.principal) { a.textContent = 'Sign out'; }
  else { a.textContent = 'Sign in'; a.href = '/api/auth/login'; }`;

test('a static sign-in link with no session read is refused', () => {
  assert.equal(judge(['<a href="/api/auth/login">Sign in</a>']), 'session');
});

test('a session read that cannot tell no access from signed out is refused', () => {
  assert.equal(judge([OLD_EXAMPLE]), 'no-access');
});

test('handling no-access, or an element that reads the session, passes', () => {
  assert.equal(judge([`${OLD_EXAMPLE}\n else if (body.status === 'no-access') {}`]), null);
  assert.equal(judge(['<sub-auth-gate></sub-auth-gate>', "location.assign('/api/auth/login')"]), null);
  assert.equal(judge(["const s = sessionAt('/api/me');", "href='/api/auth/login'"]), null);
});

test('one app is judged as a whole, and an app with no sign-in link is not judged', () => {
  assert.equal(judge(["login: () => location.assign('/api/auth/login')", "const me = await api.me(); if (me.status === 'no-access') {}"]), null);
  assert.equal(judge(['<p>nothing to sign in to</p>']), null);
});

test('only page sources are in scope', () => {
  assert.equal(appOf('examples/environment-effects/public/index.html'), 'examples/environment-effects/public');
  assert.equal(appOf('examples/environment-edge/ask/public/index.html'), 'examples/environment-edge/ask/public');
  assert.equal(appOf('demos/todo/app/src/elements.tsx'), 'demos/todo/app');
  assert.equal(appOf('demos/start/site/assets/start.js'), 'demos/start/site');
  assert.equal(appOf('packages/portal-starter/src/main.ts'), 'packages/portal-starter');
  for (const f of ['demos/start/src/entry-routes.ts', 'demos/todo/app/src/api.generated.ts', 'demos/todo/app/test/a.test.tsx', 'examples/x/src/routes.ts']) {
    assert.equal(appOf(f), null, f);
  }
});

test('the allowlist excuses its rule only, and a stale or empty entry is refused', () => {
  const files = { 'demos/a/app/main.ts': OLD_EXAMPLE, 'demos/b/app/main.ts': '<sub-auth-gate>' };
  const read = (f) => files[f];
  const list = Object.keys(files);
  assert.deepEqual(check(list, read, { 'demos/a/app': { rule: 'no-access', reason: 'r' } }), []);
  assert.match(check(list, read, { 'demos/a/app': { rule: 'session', reason: 'r' } }).join('\n'), /demos\/a\/app: links to/);
  assert.match(check(list, read, { 'demos/a/app': { rule: 'no-access', reason: 'r' }, 'demos/b/app': { rule: 'session', reason: 'r' } }).join('\n'), /demos\/b\/app: is in ALLOWED/);
  assert.match(check(list, read, { 'demos/a/app': { rule: 'no-access', reason: 'r' }, 'demos/gone/app': { rule: 'session', reason: 'r' } }).join('\n'), /demos\/gone\/app: is in ALLOWED but has no page sources/);
});
