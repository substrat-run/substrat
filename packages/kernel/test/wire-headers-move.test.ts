/**
 * #1978: the wire header names moved to `@substrat-run/contracts`, and since #1998 the kernel
 * no longer re-exports them — nor `invocationLevelOf`, which contracts already defined. One
 * definition of each string: two agree only until one of them is edited.
 *
 * The other moved names are held by their new homes' tests. What this file also pins is that
 * no deprecation is left in the index, that the platform-call check — which moved to
 * contracts' `./wire-auth` (#1998) — is gone from the kernel too, that the live-socket
 * cap is (the hosted adapter's own policy, defined in its `live-reads.ts`), and that the
 * signed connect state is (control-plane-api defines it now).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as contracts from '@substrat-run/contracts';
import * as wireHeaders from '@substrat-run/contracts/wire-headers';
import * as kernel from '../src/index.js';

/** Every export the index tags as moving, as `[package, name]`. */
function tagged(): [string, string][] {
  const index = readFileSync(join(import.meta.dirname, '../src/index.ts'), 'utf8');
  const tag = /@deprecated Import from `([^`]+)`[^*]*\*\/\s*(?:type\s+)?(\w+)/g;
  return [...index.matchAll(tag)].map(([, to, name]) => [to!, name!]);
}

const kernelExports = kernel as Record<string, unknown>;
const contractsExports = contracts as Record<string, unknown>;
const WIRE_HEADERS = Object.keys(wireHeaders);

// @ts-expect-error moved to contracts
export type MovedLiveRefusal = kernel.LiveRefusal;
// @ts-expect-error moved to contracts
export type MovedInvocationLevel = kernel.InvocationLevel;
// @ts-expect-error moved to control-plane-api
export type MovedConnectStateClaim = kernel.ConnectStateClaim;

describe('wire header names, moved to contracts (#1978)', () => {
  it('no export is still tagged as moving', () => {
    expect(tagged()).toEqual([]);
  });

  it.each([
    'assertPlatformCall',
    'PlatformCallError',
    'kickFlags',
    'secretMatches',
    'LIVE_SOCKETS_PER_PRINCIPAL',
    'signConnectState',
    'verifyConnectState',
    'ConnectStateError',
    'CONNECT_STATE_PURPOSE',
  ])('the kernel no longer exports %s', (name) => {
    expect(kernelExports[name], name).toBeUndefined();
  });

  it.each([...WIRE_HEADERS, 'invocationLevelOf'])('contracts exports %s, and the kernel does not', (name) => {
    expect(contractsExports[name], name).toBeDefined();
    expect(kernelExports[name], name).toBeUndefined();
  });

  it.each(WIRE_HEADERS)('the package root re-exports %s from the subpath', (name) => {
    expect(contractsExports[name]).toBe((wireHeaders as Record<string, unknown>)[name]);
  });

  it('no kernel source file defines one any more', () => {
    const defines = (name: string) => new RegExp(`\\bconst ${name}\\b`);
    // The pattern is not vacuous: it finds every definition in the file that now holds them.
    const home = readFileSync(join(import.meta.dirname, '../../contracts/src/wire-headers.ts'), 'utf8');
    for (const name of WIRE_HEADERS) expect(home, name).toMatch(defines(name));

    const src = join(import.meta.dirname, '../src');
    const files = readdirSync(src).filter((f) => f.endsWith('.ts'));
    expect(files).toContain('scope-host.ts');
    for (const file of files) {
      const text = readFileSync(join(src, file), 'utf8');
      for (const name of WIRE_HEADERS) expect(text, `${file} defines ${name}`).not.toMatch(defines(name));
    }
  });

  it('the values are the ones on the wire', () => {
    expect({ ...wireHeaders }).toEqual({
      PLATFORM_SECRET_HEADER: 'x-substrat-platform',
      PLATFORM_REQUEST_HEADER: 'x-substrat-platform-request',
      EXPORTED_EVENTS_HEADER: 'x-substrat-exported-events',
      CONNECTOR_ATTACHMENT_RECORD_HEADER: 'x-substrat-attachment',
      CONNECTOR_ATTACHMENT_META_HEADER: 'x-substrat-attachment-meta',
      CONNECTOR_ATTACHMENT_META_MAX_BYTES: 8192,
      LIVE_MODE_HEADER: 'x-substrat-live',
      LOAD_STAMP_HEADER: 'x-substrat-load-stamp',
      WRITE_REVISION_HEADER: 'x-substrat-write-revision',
      // #4137: which version answered a reconcile, so a refusal ends an ask only for that version.
      RUNNING_VERSION_HEADER: 'x-substrat-running-version',
      // A copy of a scope that is no longer the one served names the scope on its refusal, for the router.
      SCOPE_MOVED_HEADER: 'x-substrat-scope-moved',
      SCOPE_PROMPT_PATH: '/internal/drain-scope',
      SCOPE_PROMPTS_BINDING: 'SUBSTRAT_SCOPE_PROMPTS',
      SCOPE_PROMPTS_ENTRYPOINT: 'ScopePrompts',
      LIVE_CLOSE: { revoked: 1008, tooMany: 4429 },
    });
  });
});
