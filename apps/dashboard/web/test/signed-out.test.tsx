import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const signIn = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/api', async (original) => {
  const real = await original<typeof import('../src/lib/api')>();
  return {
    ...real,
    signIn,
    api: { ...real.api, me: async () => null, previewInvite: async () => ({ teamName: 'Acme', email: 'dana@acme.test' }) },
  };
});
// A build-time define, which no test build sets.
vi.mock('../src/lib/version', () => ({ APP_VERSION: 'test', APP_SHA: 'test' }));
import { App } from '../src/App';
import { button } from './wa';

/** A visit with nobody signed in: straight to the issuer, unless the person just signed out. */
describe('a signed-out visit', () => {
  let container: HTMLDivElement, root: Root;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    signIn.mockClear();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.cookie = 'sb_signed_out=; Max-Age=0; Path=/';
    window.history.replaceState(null, '', '/');
  });
  const visit = async (path: string, signedOut: boolean) => {
    if (signedOut) document.cookie = 'sb_signed_out=1; Path=/';
    window.history.replaceState(null, '', path);
    await act(async () => { root.render(<App />); });
  };

  it('waits for a click after a sign-out, and then asks which account', async () => {
    await visit('/acme/apps', true);
    expect(container.textContent).toContain('You’re signed out');
    expect(signIn).not.toHaveBeenCalled();
    act(() => button('Sign in again', container)!.click());
    expect(signIn).toHaveBeenCalledExactlyOnceWith({ returnTo: '/acme/apps', prompt: 'select_account' });
  });

  it.each<[string, string, boolean, object]>([
    ['a first visit', '/', false, {}],
    ['"use another account", which has said what comes next', '/team?switch-account=1', true, { returnTo: '/team', prompt: 'select_account' }],
    ['an invitation the person signed out to accept', '/invite/tok', true, { returnTo: '/invite/tok', loginHint: 'dana@acme.test' }],
  ])('goes straight to the issuer for %s', async (_, path, signedOut, asked) => {
    await visit(path, signedOut);
    expect(signIn).toHaveBeenCalledExactlyOnceWith(asked);
    expect(container.textContent).not.toContain('You’re signed out');
  });

  it('shows the retry card, not the signed-out page, after a failed sign-in', async () => {
    await visit('/?error=auth', true);
    expect(container.textContent).toContain('Sign-in didn’t complete');
    expect(signIn).not.toHaveBeenCalled();
  });
});
