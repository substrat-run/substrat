// @vitest-environment jsdom
/**
 * `<sub-auth-gate>` (#4641): the app for someone signed in, a redirect to sign in for anyone else,
 * and a screen only where a redirect cannot work. The redirect is observed through `sub-sign-in`,
 * cancelled, so the suite never navigates.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SubAuthGate } from '../src/auth-gate.js';

beforeAll(async () => {
  await import('../src/auth-gate.js');
});

afterEach(() => {
  document.body.replaceChildren();
  sessionStorage.clear();
  document.cookie = 'sb_signed_out=; max-age=0; path=/';
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

let urls = 0;
/** A session URL of its own per test: the shared store per URL would otherwise carry one test's answer into the next. */
const freshUrl = () => `/api/me-${++urls}`;

const answering = (body: unknown, ok = true) => vi.fn(async () => ({ ok, json: async () => body }));

async function mount(over: Partial<SubAuthGate> = {}, read: unknown = answering({}, false)) {
  vi.stubGlobal('fetch', read);
  const signIns: string[] = [];
  const gate = document.createElement('sub-auth-gate') as SubAuthGate;
  Object.assign(gate, { sessionUrl: freshUrl(), heading: 'Sales OS', ...over });
  gate.addEventListener('sub-sign-in', (e) => {
    e.preventDefault();
    signIns.push((e as CustomEvent<{ href: string }>).detail.href);
  });
  const app = document.createElement('p');
  app.textContent = 'the app';
  gate.append(app);
  document.body.append(gate);
  await settle(gate);
  return { gate, signIns };
}

/** Until the read has answered and the gate has drawn what follows from it. */
async function settle(gate: SubAuthGate) {
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r));
    await gate.updateComplete;
  }
}

const root = (gate: SubAuthGate) => gate.shadowRoot!;
const screen = (gate: SubAuthGate) => root(gate).querySelector('[data-screen]')?.getAttribute('data-screen') ?? null;
const hrefs = (gate: SubAuthGate) => [...root(gate).querySelectorAll('wa-button')].map((b) => b.getAttribute('href'));
const text = (gate: SubAuthGate) => root(gate).textContent!.replace(/\s+/g, ' ');

describe('<sub-auth-gate>', () => {
  it('sends a signed-out visitor to sign in, back to this page, and draws only a spinner meanwhile', async () => {
    history.replaceState(null, '', '/deals?x=1#/d/7');
    const { gate, signIns } = await mount();
    expect(signIns).toEqual(['/api/auth/login?returnTo=%2Fdeals%3Fx%3D1%23%2Fd%2F7']);
    expect(gate.phase).toBe('signed-out');
    expect(root(gate).querySelector('slot:not([name])')).toBeNull();
    expect(Number(sessionStorage.getItem('sub-auth-gate:redirected'))).toBeGreaterThan(0);
    // Cancelled, so the host signs in its own way: the gate draws the sign-in screen meanwhile.
    expect(screen(gate)).toBe('sign-in');
  });

  it('tells a visitor to open the app from the dashboard when its owner seat can only be claimed that way (#3723)', async () => {
    const { gate, signIns } = await mount({}, answering({ status: 'needs-setup', firstSignInOpen: false }));
    // No redirect and no sign-in button: a sign-in here binds nobody.
    expect(signIns).toEqual([]);
    expect(screen(gate)).toBe('seat-closed');
    expect(hrefs(gate)).toEqual([]);
    expect(text(gate)).toContain('dashboard');
  });

  it('still sends a visitor to sign in while the seat is open or reserved for an address', async () => {
    for (const body of [{ status: 'needs-setup', firstSignInOpen: true }, { status: 'needs-setup', firstSignInOpen: false, ownerAddressReserved: true }]) {
      const { gate, signIns } = await mount({}, answering(body));
      expect(signIns).toHaveLength(1);
      expect(screen(gate)).toBe('sign-in');
      document.body.replaceChildren();
      sessionStorage.clear();
    }
  });

  it('stops and draws the sign-in screen when it sent this tab to sign in a moment ago', async () => {
    sessionStorage.setItem('sub-auth-gate:redirected', String(Date.now() - 5_000));
    const { gate, signIns } = await mount();
    expect(signIns).toEqual([]);
    expect(screen(gate)).toBe('sign-in');
    expect(hrefs(gate)).toEqual([expect.stringMatching(/^\/api\/auth\/login\?returnTo=/)]);
  });

  it('redirects again once the guard has gone stale', async () => {
    sessionStorage.setItem('sub-auth-gate:redirected', String(Date.now() - 120_000));
    const { signIns } = await mount();
    expect(signIns).toHaveLength(1);
  });

  it('draws a session the host handed over, reads nothing, and clears the guard', async () => {
    sessionStorage.setItem('sub-auth-gate:redirected', String(Date.now()));
    const read = answering({});
    const { gate, signIns } = await mount({ session: { principal: 'p1', display: 'Ada' } }, read);
    expect(read).not.toHaveBeenCalled();
    expect(gate.phase).toBe('signed-in');
    expect(root(gate).querySelector('slot:not([name])')).not.toBeNull();
    expect(signIns).toEqual([]);
    expect(sessionStorage.getItem('sub-auth-gate:redirected')).toBeNull();
  });

  it('shows a spinner and nothing else while the first read is in flight', async () => {
    const { gate, signIns } = await mount({}, vi.fn(() => new Promise(() => {})));
    expect(gate.phase).toBe('loading');
    expect(root(gate).querySelector('[role="status"]')).not.toBeNull();
    expect(screen(gate)).toBeNull();
    expect(signIns).toEqual([]);
  });

  it('tells someone signed in with no seat who they are, and offers another account, signing out and asking', async () => {
    const read = answering({ status: 'no-access', principal: null, display: 'Ann', email: 'ann@example.com' });
    const { gate, signIns } = await mount({ accessUrl: '/request-access' }, read);
    expect(gate.phase).toBe('no-access');
    expect(signIns).toEqual([]);
    expect(text(gate)).toContain("You're signed in as ann@example.com, but you don't have an account in Sales OS.");
    expect(hrefs(gate)).toEqual(['/request-access', '/api/auth/login?prompt=select_account&returnTo=%2F', '/api/auth/logout']);
  });

  it('on an owner seat reserved for another address, says so without naming it', async () => {
    const read = answering({ status: 'no-access', principal: null, display: 'Ann', email: 'ann@example.com', ownerSeatUnclaimed: true, ownerAddressReserved: true });
    const { gate } = await mount({}, read);
    expect(gate.phase).toBe('no-access');
    expect(text(gate)).toContain('reserved for the address it was installed with');
  });

  it('says so right after signing out, and signs in again past the issuer’s session', async () => {
    document.cookie = 'sb_signed_out=1; path=/';
    const { gate, signIns } = await mount();
    expect(signIns).toEqual([]);
    expect(screen(gate)).toBe('signed-out');
    expect(text(gate)).toContain("You've signed out of Sales OS");
    expect(hrefs(gate)).toEqual(['/api/auth/login?prompt=login&returnTo=%2F']);
  });

  it.each([
    ['access_denied', 'The sign-in was cancelled or refused.'],
    ['<img src=x onerror=alert(1)>', 'Something went wrong while signing in.'],
  ])('a failed sign-in (auth_error=%s) is said in its own words, and the marker leaves the address', async (code, words) => {
    history.replaceState(null, '', `/deals?error=auth&auth_error=${encodeURIComponent(code)}#/d/7`);
    const { gate, signIns } = await mount();
    expect(signIns).toEqual([]);
    expect(screen(gate)).toBe('failed');
    expect(text(gate)).toContain(words);
    expect(root(gate).querySelector('img')).toBeNull();
    expect(location.pathname + location.search + location.hash).toBe('/deals#/d/7');
    expect(hrefs(gate)).toEqual(['/api/auth/login?returnTo=%2Fdeals%23%2Fd%2F7']);
  });

  it('in landing mode draws the front door instead of redirecting', async () => {
    const { gate, signIns } = await mount({ mode: 'landing', layout: 'split', tagline: 'Pipeline and deals.' });
    expect(signIns).toEqual([]);
    expect(root(gate).querySelector('.split-page[data-screen="sign-in"]')).not.toBeNull();
    expect(text(gate)).toContain('Pipeline and deals.');
  });
});
