import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { justSignedOut, returnHere, signIn } from '../src/lib/auth';
import { Login } from '../src/views/Login';

describe('signing out of the console', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is read from the cookie the logout route leaves', () => {
    expect(justSignedOut('theme=dark; sb_signed_out=1')).toBe(true);
    expect(justSignedOut('xsb_signed_out=1; theme=dark')).toBe(false);
    expect(justSignedOut('')).toBe(false);
  });

  it('says so, and the button is a new sign-in; a failed sign-in keeps its own message', () => {
    vi.stubGlobal('window', { location: { search: '' } });
    expect(renderToString(<Login />)).toMatch(/signed out\..*Sign in again/s);
    vi.stubGlobal('window', { location: { search: '?error=auth' } });
    const failed = renderToString(<Login />);
    expect(failed).toContain('Sign-in did not complete');
    expect(failed).not.toContain('signed out');
  });

  it('asks which account, back to the page the visit was for', () => {
    const location = { pathname: '/tenants', search: '?t=1', href: '' };
    vi.stubGlobal('window', { location });
    signIn({ ...returnHere(), prompt: 'select_account' });
    expect(location.href).toBe('/api/auth/login?returnTo=%2Ftenants%3Ft%3D1&prompt=select_account');
    expect(returnHere({ pathname: '/', search: '' })).toEqual({});
  });
});
