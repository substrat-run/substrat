import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Onboarding } from '../src/views/Onboarding';
import { readSwitchAccount, signedOutSignIn, switchAccountReturnTo } from '../src/lib/api';
import { button, disabled, type } from './wa';

/** The full-page first-run view's way out for somebody signed in with the wrong account. */
describe('Onboarding: use another account', () => {
  let container: HTMLDivElement, root: Root;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const draw = (props: { email?: string | null; busy?: boolean; onCreate?: () => void; onUseAnotherAccount?: () => void } = {}) =>
    act(() => root.render(<Onboarding name="Rae" onCreate={props.onCreate ?? vi.fn()} onUseAnotherAccount={props.onUseAnotherAccount ?? vi.fn()} {...props} />));

  it('names the signed-in account and offers the way out', () => {
    const out = vi.fn();
    draw({ email: 'rae@acme.test', onUseAnotherAccount: out });
    expect(container.textContent).toContain('Signed in as rae@acme.test');
    act(() => button('Use another account', container)!.click());
    expect(out).toHaveBeenCalledOnce();
  });

  it('without an email it still says it, and still offers the way out', () => {
    draw({ email: null });
    expect(container.textContent).toContain('You’re signed in');
    expect(container.textContent).not.toContain('Signed in as');
    expect(button('Use another account', container)).toBeDefined();
  });

  it('is disabled while a team is being created', () => {
    const out = vi.fn();
    draw({ busy: true, onUseAnotherAccount: out });
    const b = button('Use another account', container)!;
    expect(disabled(b)).toBe(true);
    act(() => b.click());
    expect(out).not.toHaveBeenCalled();
  });

  it('Enter on it leaves the team form unsubmitted', () => {
    const create = vi.fn();
    draw({ email: 'rae@acme.test', onCreate: create });
    act(() => type(container.querySelector('wa-input')!, 'Acme'));
    const b = button('Use another account', container)!;
    act(() => { b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true })); });
    expect(create).not.toHaveBeenCalled();
    // twin: the same key in the form still creates the team
    act(() => { container.querySelector('wa-input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(create).toHaveBeenCalledExactlyOnceWith('Acme');
  });
});

describe('the account-switch marker', () => {
  const at = (pathname: string, search = '', hash = '') => ({ pathname, search, hash });

  it('rides the return path, keeping what the person was heading for', () => {
    const back = switchAccountReturnTo(at('/acme/apps', '?view=logs', '#x'));
    expect(back).toBe('/acme/apps?view=logs&switch-account=1#x');
    expect(back.startsWith('/') && !back.startsWith('//')).toBe(true);
  });

  it('comes off again before the sign-in returns, leaving the original path', () => {
    const marked = new URL(switchAccountReturnTo(at('/', '?idp=alt')), 'https://dash.test');
    expect(readSwitchAccount(marked)).toEqual({ returnTo: '/?idp=alt' });
    expect(readSwitchAccount(at('/team', '?x=1'))).toBeNull();
  });

  it('turns the next sign-in into an account chooser, once, and a plain visit stays plain', () => {
    expect(signedOutSignIn(at('/acme/apps', '?view=logs&switch-account=1'))).toEqual({ returnTo: '/acme/apps?view=logs', prompt: 'select_account' });
    expect(signedOutSignIn(at('/', '?switch-account=1'))).toEqual({ prompt: 'select_account' });
    expect(signedOutSignIn(at('/acme/apps', '?view=logs'))).toEqual({ returnTo: '/acme/apps?view=logs' });
    expect(signedOutSignIn(at('/'))).toEqual({});
  });
});
