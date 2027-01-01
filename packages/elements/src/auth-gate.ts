/**
 * `<sub-auth-gate>` — the frame between a vertical and the people using it (#4641). It shows the
 * app to someone signed in, and owns every other case, so the app keeps no signed-out code of its
 * own to break.
 *
 *   <sub-auth-gate heading="Sales OS" tagline="Your pipeline, deals and forecasts in one place.">
 *     <my-app></my-app>
 *   </sub-auth-gate>
 *
 * Modes (`mode`):
 *   `redirect` (default) — a signed-out visitor goes straight to the issuer, with
 *               `location.replace`, so Back does not bounce. A screen is drawn only where a
 *               redirect cannot work:
 *                 - just signed out: "Sign in again" (asking the issuer to sign in anew), since a
 *                   redirect would sign the person straight back in;
 *                 - no access: signed in with no seat here — another account, sign out, or ask
 *                   for access (`access-url`), since a redirect loops through the issuer's session;
 *                 - seat closed: the app has no owner, and only a claim from the dashboard seats one
 *                   (the read says `needs-setup` with no first sign-in open, #3723), so a sign-in
 *                   would bind nobody; the screen says to open the app from the dashboard;
 *                 - sign-in failed: what happened in our own words, and "Try again";
 *                 - the loop guard: the gate sent this tab to sign in a moment ago and it is still
 *                   signed out (a cookie that does not stick, in a frame or a strict browser), so
 *                   it stops and draws the sign-in screen with a button.
 *   `landing` — signed out, the visitor sees the sign-in screen and clicks; for an app with a
 *               public face.
 *
 * "No access" needs a session read that tells it apart (`/api/me` with `unbound`); without one
 * such a person reads as signed out, and the loop guard is what stops the loop.
 *
 * A failed sign-in is read from `auth_error` on the page's address, which the login callback sets
 * (#4640), and removed from it once read. Only its code is read, and only our own words for it are
 * shown: an address anyone can link to is not a place for text. Unknown codes read as `failed`.
 *
 * Layouts (`layout`): `card` (default), one centred card on a backdrop tinted with the brand
 * colour; `split`, the screen beside a picture (`hero`), or the brand colour's own gradient
 * without one. Narrow screens drop the picture. Both are drawn from Web Awesome's tokens only, so
 * they follow the theme, light and dark.
 *
 * Slots (each has a default; slot something in to replace it):
 *   (default) — the app, shown signed in
 *   `logo`    — the mark beside the name (default: the name's initials on the brand colour)
 *   `heading`, `tagline` — the sign-in screen's words (default: the attributes)
 *   `hero`    — the split layout's picture (an `<img>` fills it); `caption` — words over it
 *   `actions` — the sign-in screen's buttons (default: "Sign in")
 *   `footer`  — small print under every screen (terms, help, who to ask)
 *
 * Attributes: `mode`, `layout`, `heading` (default: the page's title), `tagline`, `eyebrow`
 *   (split only), `session-url` (`/api/me`), `login-url` (`/api/auth/login`), `logout-url`
 *   (`/api/auth/logout`), `access-url` (adds "Ask for access" to the no-access screen).
 * Properties: `session` — a session the host already read (`null` is signed out; nothing is
 *   fetched); `labels` — `Partial<AuthGateLabels>`.
 * State: the host reflects `phase` (`loading` | `signed-out` | `no-access` | `signed-in`).
 * Event: `sub-sign-in`, cancelable, `detail: { href }` — sent before the gate redirects; a host
 *   that signs in another way calls `preventDefault()`.
 * Method: `refresh()` — read the session again.
 */
import '@awesome.me/webawesome/dist/components/button/button.js';
import '@awesome.me/webawesome/dist/components/spinner/spinner.js';
import { css, html, nothing, type TemplateResult } from 'lit';
import { LabelsController, registerLabels } from './internal/labels.js';
import { langOf } from './internal/lang.js';
import { SessionController } from './internal/session-controller.js';
import SubstratElement from './internal/substrat-element.js';
import { initialsOf, signInHref, switchUserHref, type Session, type SessionState, type Visitor } from './session.js';

/** Why a sign-in did not complete: the codes the login callback sets, `failed` for any other. */
export type AuthErrorCode =
  | 'access_denied'
  | 'login_required'
  | 'consent_required'
  | 'interaction_required'
  | 'account_selection_required'
  | 'temporarily_unavailable'
  | 'invalid_state'
  | 'failed';

const AUTH_ERROR_CODES: ReadonlySet<string> = new Set<AuthErrorCode>([
  'access_denied',
  'login_required',
  'consent_required',
  'interaction_required',
  'account_selection_required',
  'temporarily_unavailable',
  'invalid_state',
  'failed',
]);

/** Every word the gate shows or announces. `name` is the app's name. */
export interface AuthGateLabels {
  loading: string;
  signIn: string;
  signInHint: string;
  signedOut(name: string): string;
  signInAgain: string;
  noAccess(name: string): string;
  /** `who` is the person's address, or their name when the issuer gave none. */
  noAccessDetail(who: string, name: string): string;
  switchAccount: string;
  signOut: string;
  askForAccess: string;
  seatClosed(name: string): string;
  seatClosedDetail: string;
  /** A signed-in person on an owner seat reserved for another address; the address is never shown. */
  seatReservedDetail: string;
  failed: string;
  failedDetail(code: AuthErrorCode): string;
  tryAgain: string;
}

/** The gate's English words: the last fallback, and a start for a translation. */
export const AUTH_GATE_LABELS: Readonly<AuthGateLabels> = {
  loading: 'Checking who you are…',
  signIn: 'Sign in',
  signInHint: "You'll sign in with your account and come straight back here.",
  signedOut: (name) => `You've signed out of ${name}`,
  signInAgain: 'Sign in again',
  noAccess: (name) => `You don't have access to ${name}`,
  noAccessDetail: (who, name) => `You're signed in as ${who}, but you don't have an account in ${name}.`,
  switchAccount: 'Use another account',
  signOut: 'Sign out',
  askForAccess: 'Ask for access',
  seatClosed: (name) => `${name} isn't set up yet`,
  seatClosedDetail: 'Whoever installed it claims it by opening it from the dashboard.',
  seatReservedDetail: 'Its owner seat is reserved for the address it was installed with. Sign in with the account that has that address.',
  failed: "Signing in didn't work",
  failedDetail: (code) =>
    code === 'access_denied'
      ? 'The sign-in was cancelled or refused.'
      : code === 'invalid_state'
        ? 'The sign-in took too long, or was started in another tab.'
        : code === 'temporarily_unavailable'
          ? 'The sign-in service is busy right now.'
          : code === 'failed'
            ? 'Something went wrong while signing in.'
            : 'The sign-in page needs you to finish signing in there.',
  tryAgain: 'Try again',
};

const PREFIX = 'sub-auth-gate';

/** Register the gate's words for a language, as `registerUserMenuLabels` does the menu's. */
export function registerAuthGateLabels(code: string, labels: Partial<AuthGateLabels>): void {
  registerLabels(PREFIX, code, labels);
}

registerAuthGateLabels('en', AUTH_GATE_LABELS);

/** The marker cookie the logout route sets, readable by script (`SIGNED_OUT_COOKIE` in `@substrat-run/oidc-rp`). */
const SIGNED_OUT_COOKIE = 'sb_signed_out';

/** How long after a redirect a tab that is still signed out stops redirecting. */
const LOOP_GUARD_MS = 60_000;
const LOOP_GUARD_KEY = 'sub-auth-gate:redirected';

export type AuthGatePhase = 'loading' | 'signed-out' | 'no-access' | 'signed-in';

/** What the signed-out side draws. */
type Screen = 'redirecting' | 'sign-in' | 'signed-out' | 'failed' | 'seat-closed';

/** This page, as the place to come back to. */
const here = () => location.pathname + location.search + location.hash;

function justSignedOut(): boolean {
  if (typeof document === 'undefined') return false;
  return document.cookie.split(';').some((c) => c.trim().startsWith(`${SIGNED_OUT_COOKIE}=`));
}

function storage(): Storage | undefined {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined; // a frame whose storage the browser blocks
  }
}

/**
 * Read `auth_error` off the address and take it away again (with the older `error=auth` beside
 * it), so a reload or a shared link does not say it again. Only a code we know is kept.
 */
function takeAuthError(): AuthErrorCode | undefined {
  if (typeof location === 'undefined') return undefined;
  const url = new URL(location.href);
  const raw = url.searchParams.get('auth_error');
  if (raw === null) return undefined;
  url.searchParams.delete('auth_error');
  if (url.searchParams.get('error') === 'auth') url.searchParams.delete('error');
  history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  return AUTH_ERROR_CODES.has(raw) ? (raw as AuthErrorCode) : 'failed';
}

export class SubAuthGate extends SubstratElement {
  static properties = {
    mode: { reflect: true },
    layout: { reflect: true },
    heading: {},
    tagline: {},
    eyebrow: {},
    sessionUrl: { attribute: 'session-url' },
    loginUrl: { attribute: 'login-url' },
    logoutUrl: { attribute: 'logout-url' },
    accessUrl: { attribute: 'access-url' },
    session: { attribute: false },
    labels: { attribute: false },
    phase: { reflect: true },
    hasHero: { state: true },
  };

  declare mode: 'redirect' | 'landing';
  declare layout: 'card' | 'split';
  declare heading: string;
  declare tagline: string;
  declare eyebrow: string;
  declare sessionUrl: string;
  declare loginUrl: string;
  declare logoutUrl: string;
  declare accessUrl: string | undefined;
  /** `undefined`: read it. `null`: nobody. */
  declare session: Session | null | undefined;
  declare labels: Partial<AuthGateLabels> | undefined;
  declare phase: AuthGatePhase;
  protected declare hasHero: boolean;

  readonly #session = new SessionController(this);
  readonly #translations = new LabelsController<AuthGateLabels>(this, PREFIX, AUTH_GATE_LABELS);
  /** The failed sign-in this page was handed, read once when the gate first connects. */
  #authError: AuthErrorCode | undefined;
  #tookError = false;
  /** Set once the gate has decided to redirect this page, so a redraw does not do it twice. */
  #redirected = false;

  constructor() {
    super();
    this.mode = 'redirect';
    this.layout = 'card';
    this.heading = '';
    this.tagline = '';
    this.eyebrow = '';
    this.sessionUrl = '/api/me';
    this.loginUrl = '/api/auth/login';
    this.logoutUrl = '/api/auth/logout';
    this.phase = 'loading';
    this.hasHero = false;
    this.labels = undefined;
  }

  connectedCallback(): void {
    super.connectedCallback();
    if (!this.#tookError) {
      this.#tookError = true;
      this.#authError = takeAuthError();
    }
  }

  /** Read the session again (every element on that URL redraws). */
  refresh(): Promise<void> {
    return this.#session.refresh();
  }

  willUpdate(changed: Map<PropertyKey, unknown>): void {
    super.willUpdate?.(changed as never);
    this.phase = this.#session.state.phase;
  }

  updated(changed: Map<PropertyKey, unknown>): void {
    super.updated?.(changed as never);
    if (this.phase === 'signed-in') storage()?.removeItem(LOOP_GUARD_KEY);
    if (this.#screen === 'redirecting') this.#redirect();
  }

  get #lang(): string {
    return langOf(this) ?? (typeof navigator === 'undefined' ? 'en' : navigator.language);
  }

  get #name(): string {
    return this.heading || (typeof document === 'undefined' ? '' : document.title) || '';
  }

  get #urls() {
    return { login: this.loginUrl, logout: this.logoutUrl };
  }

  /** The signed-out side's screen, in the order the cases are told apart. */
  get #screen(): Screen {
    // Ahead of everything: a sign-in binds nobody here, so neither a redirect nor a button helps (#3723).
    if (this.#session.state.phase === 'signed-out' && this.#session.state.seatClosed) return 'seat-closed';
    if (this.#authError) return 'failed';
    if (justSignedOut()) return 'signed-out';
    if (this.mode === 'landing' || this.#redirected) return 'sign-in';
    const at = Number(storage()?.getItem(LOOP_GUARD_KEY));
    if (at && Date.now() - at < LOOP_GUARD_MS) return 'sign-in';
    return 'redirecting';
  }

  #redirect(): void {
    if (this.#redirected || this.phase !== 'signed-out') return;
    this.#redirected = true;
    const href = signInHref(this.#urls, here());
    storage()?.setItem(LOOP_GUARD_KEY, String(Date.now()));
    const go = new CustomEvent('sub-sign-in', { bubbles: true, composed: true, cancelable: true, detail: { href } });
    if (this.dispatchEvent(go)) location.replace(href);
    else this.requestUpdate(); // the host signs in its own way: draw the sign-in screen meanwhile
  }

  #onHeroSlot(e: Event) {
    this.hasHero = (e.target as HTMLSlotElement).assignedElements().length > 0;
  }

  static css = css`
    :host {
      display: block;
      font-family: var(--wa-font-family-body);
      color: var(--wa-color-text-normal);
      --gate-radius: calc(var(--wa-border-radius-l) * 1.5);
    }
    :host([phase='signed-in']) {
      display: contents;
    }
    .loading {
      min-height: 100dvh;
      display: grid;
      place-items: center;
      color: var(--wa-color-text-quiet);
      font-size: var(--wa-font-size-l);
      animation: fade-in 400ms 250ms both;
    }
    .mark {
      display: inline-grid;
      place-items: center;
      width: 2.75rem;
      height: 2.75rem;
      flex: none;
      border-radius: calc(var(--wa-border-radius-m) * 1.4);
      background: linear-gradient(135deg, var(--wa-color-brand-60), var(--wa-color-brand-40));
      color: var(--wa-color-brand-on, white);
      font-family: var(--wa-font-family-heading);
      font-weight: var(--wa-font-weight-bold);
      font-size: var(--wa-font-size-m);
      letter-spacing: 0.02em;
    }
    ::slotted([slot='logo']) {
      height: 2.75rem;
      width: auto;
    }
    h1 {
      margin: 0;
      font-family: var(--wa-font-family-heading);
      font-weight: var(--wa-font-weight-bold);
      line-height: 1.1;
      letter-spacing: -0.015em;
      text-wrap: balance;
    }
    .tagline,
    .detail {
      margin: 0;
      color: var(--wa-color-text-quiet);
      font-size: var(--wa-font-size-m);
      line-height: var(--wa-line-height-normal);
      text-wrap: pretty;
    }
    .actions {
      display: grid;
      gap: var(--wa-space-s);
    }
    .actions wa-button {
      width: 100%;
    }
    .hint {
      margin: 0;
      font-size: var(--wa-font-size-xs);
      color: var(--wa-color-text-quiet);
      text-wrap: balance;
    }
    .footer {
      font-size: var(--wa-font-size-xs);
      color: var(--wa-color-text-quiet);
    }
    .card-page {
      position: relative;
      isolation: isolate;
      min-height: 100dvh;
      display: grid;
      place-items: center;
      padding: var(--wa-space-2xl) var(--wa-space-l);
      overflow: hidden;
      background: var(--wa-color-surface-lowered);
    }
    .card-page::before {
      content: '';
      position: absolute;
      inset: -20%;
      z-index: -1;
      background:
        radial-gradient(40% 35% at 22% 18%, color-mix(in oklab, var(--wa-color-brand-70) 38%, transparent), transparent 70%),
        radial-gradient(38% 40% at 82% 85%, color-mix(in oklab, var(--wa-color-brand-60) 26%, transparent), transparent 70%);
      filter: blur(8px);
    }
    .card {
      width: min(100%, 27rem);
      display: grid;
      gap: var(--wa-space-l);
      padding: var(--wa-space-2xl);
      border-radius: var(--gate-radius);
      border: var(--wa-border-width-s) solid var(--wa-color-surface-border);
      background: var(--wa-color-surface-raised);
      box-shadow: var(--wa-shadow-l);
      animation: rise 520ms cubic-bezier(0.2, 0.7, 0.2, 1) both;
    }
    .card .top {
      display: grid;
      justify-items: center;
      gap: var(--wa-space-m);
      text-align: center;
    }
    .card h1 {
      font-size: var(--wa-font-size-2xl);
    }
    .card .hint {
      text-align: center;
    }
    .card-footer {
      margin-top: var(--wa-space-l);
      text-align: center;
    }
    .split-page {
      min-height: 100dvh;
      display: grid;
      grid-template-columns: minmax(22rem, 1fr) minmax(0, 1.2fr);
      background: var(--wa-color-surface-default);
    }
    .side {
      display: flex;
      flex-direction: column;
      padding: var(--wa-space-2xl) clamp(var(--wa-space-xl), 5vw, var(--wa-space-4xl));
    }
    .brandline {
      display: flex;
      align-items: center;
      gap: var(--wa-space-s);
      font-family: var(--wa-font-family-heading);
      font-weight: var(--wa-font-weight-semibold);
    }
    .middle {
      flex: 1;
      display: grid;
      align-content: center;
      gap: var(--wa-space-l);
      max-width: 25rem;
      padding-block: var(--wa-space-3xl);
      animation: rise 560ms 80ms cubic-bezier(0.2, 0.7, 0.2, 1) both;
    }
    .eyebrow {
      margin: 0;
      font-size: var(--wa-font-size-xs);
      font-weight: var(--wa-font-weight-semibold);
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: var(--wa-color-brand-50);
    }
    .split-page h1 {
      font-size: clamp(var(--wa-font-size-2xl), 3.2vw, var(--wa-font-size-4xl));
    }
    .hero {
      position: relative;
      margin: var(--wa-space-m);
      margin-inline-start: 0;
      border-radius: var(--gate-radius);
      overflow: hidden;
      isolation: isolate;
      background:
        radial-gradient(60% 60% at 20% 15%, var(--wa-color-brand-70), transparent 65%),
        radial-gradient(55% 55% at 85% 30%, var(--wa-color-brand-40), transparent 70%),
        radial-gradient(70% 60% at 60% 95%, var(--wa-color-brand-30), transparent 70%),
        var(--wa-color-brand-50);
    }
    .hero ::slotted(img),
    .hero ::slotted(picture),
    .hero ::slotted(video) {
      /* !important: the page's own img rules (Web Awesome's native.css sets height: auto) beat
         ::slotted otherwise, and the picture would not fill. */
      position: absolute !important;
      inset: 0 !important;
      width: 100% !important;
      height: 100% !important;
      max-width: none !important;
      object-fit: cover !important;
      z-index: -1;
    }
    .hero::after {
      content: '';
      position: absolute;
      inset: 0;
      background: linear-gradient(to top, color-mix(in oklab, black 55%, transparent), transparent 45%);
      pointer-events: none;
    }
    .caption {
      position: absolute;
      inset: auto var(--wa-space-2xl) var(--wa-space-2xl) var(--wa-space-2xl);
      z-index: 1;
      color: white;
      font-family: var(--wa-font-family-heading);
      font-size: var(--wa-font-size-l);
      line-height: 1.35;
      max-width: 32rem;
    }
    @media (max-width: 52rem) {
      .split-page {
        grid-template-columns: 1fr;
      }
      .hero {
        display: none;
      }
    }
    @keyframes rise {
      from {
        opacity: 0;
        transform: translateY(10px);
      }
    }
    @keyframes fade-in {
      from {
        opacity: 0;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      * {
        animation: none !important;
      }
    }
  `;

  render() {
    const state: SessionState = this.#session.state;
    const lang = this.#lang;
    const words = this.#translations.resolve(lang, this.labels);
    if (state.phase === 'signed-in') return html`<slot></slot>`;
    if (state.phase === 'loading' || (state.phase === 'signed-out' && this.#screen === 'redirecting')) {
      return html`<div class="loading" role="status" aria-label=${words.loading}><wa-spinner lang=${lang}></wa-spinner></div>`;
    }
    const body = state.phase === 'no-access' ? this.#noAccess(state.visitor, words, lang) : this.#signedOut(words, lang);
    return this.layout === 'split' ? this.#split(body) : this.#card(body);
  }

  #signedOut(words: AuthGateLabels, lang: string): Body {
    const screen = this.#screen;
    if (screen === 'seat-closed') {
      return { kind: screen, heading: html`${words.seatClosed(this.#name)}`, detail: words.seatClosedDetail, actions: html`` };
    }
    if (screen === 'failed') {
      return {
        kind: screen,
        heading: html`${words.failed}`,
        detail: words.failedDetail(this.#authError ?? 'failed'),
        actions: html`<wa-button lang=${lang} variant="brand" size="large" href=${signInHref(this.#urls, here())}
          >${words.tryAgain}</wa-button
        >`,
      };
    }
    if (screen === 'signed-out') {
      return {
        kind: screen,
        heading: html`${words.signedOut(this.#name)}`,
        actions: html`<wa-button lang=${lang} variant="brand" size="large" href=${signInHref(this.#urls, here(), 'login')}
          >${words.signInAgain}</wa-button
        >`,
      };
    }
    return {
      kind: 'sign-in',
      heading: html`<slot name="heading">${this.#name}</slot>`,
      tagline: true,
      actions: html`<slot name="actions"
          ><wa-button lang=${lang} variant="brand" size="large" href=${signInHref(this.#urls, here())}
            >${words.signIn}</wa-button
          ></slot
        >
        <p class="hint">${words.signInHint}</p>`,
    };
  }

  #noAccess(visitor: Visitor, words: AuthGateLabels, lang: string): Body {
    const name = this.#name;
    return {
      kind: 'no-access',
      heading: html`${words.noAccess(name)}`,
      detail: [
        words.noAccessDetail(visitor.email ?? visitor.display, name),
        ...(visitor.seat === 'reserved' ? [words.seatReservedDetail] : visitor.seat === 'unclaimed' ? [words.seatClosedDetail] : []),
      ].join(' '),
      actions: html`${this.accessUrl
          ? html`<wa-button lang=${lang} variant="brand" size="large" href=${this.accessUrl}>${words.askForAccess}</wa-button>`
          : nothing}
        <wa-button
          lang=${lang}
          variant=${this.accessUrl ? 'neutral' : 'brand'}
          appearance=${this.accessUrl ? 'outlined' : 'accent'}
          size="large"
          href=${switchUserHref(this.#urls, here())}
          >${words.switchAccount}</wa-button
        >
        <wa-button lang=${lang} variant="neutral" appearance="plain" size="large" href=${this.logoutUrl}>${words.signOut}</wa-button>`,
    };
  }

  #mark() {
    return html`<slot name="logo"><span class="mark" aria-hidden="true">${initialsOf(this.#name)}</span></slot>`;
  }

  #words(body: Body) {
    return html`<h1 id="heading">${body.heading}</h1>
      ${body.tagline ? html`<p class="tagline"><slot name="tagline">${this.tagline || nothing}</slot></p>` : nothing}
      ${body.detail ? html`<p class="detail">${body.detail}</p>` : nothing}`;
  }

  #card(body: Body) {
    return html`<div class="card-page" part="page" data-screen=${body.kind}>
      <div>
        <section class="card" aria-labelledby="heading">
          <div class="top">${this.#mark()} ${this.#words(body)}</div>
          <div class="actions">${body.actions}</div>
        </section>
        <div class="footer card-footer"><slot name="footer"></slot></div>
      </div>
    </div>`;
  }

  #split(body: Body) {
    return html`<div class="split-page" part="page" data-screen=${body.kind}>
      <div class="side">
        <div class="brandline">${this.#mark()}<span>${this.#name}</span></div>
        <section class="middle" aria-labelledby="heading">
          ${this.eyebrow && body.kind === 'sign-in' ? html`<p class="eyebrow">${this.eyebrow}</p>` : nothing}
          ${this.#words(body)}
          <div class="actions">${body.actions}</div>
        </section>
        <div class="footer"><slot name="footer"></slot></div>
      </div>
      <div class="hero" aria-hidden=${this.hasHero ? 'false' : 'true'}>
        <slot name="hero" @slotchange=${this.#onHeroSlot}></slot>
        <div class="caption"><slot name="caption"></slot></div>
      </div>
    </div>`;
  }
}

/** One screen's content, drawn into either layout. */
interface Body {
  kind: 'sign-in' | 'signed-out' | 'failed' | 'no-access' | 'seat-closed';
  heading: TemplateResult;
  /** The sign-in screen's `tagline` slot. */
  tagline?: true;
  /** A plain sentence; only ever text, never markup. */
  detail?: string;
  actions: TemplateResult;
}

if (!customElements.get('sub-auth-gate')) customElements.define('sub-auth-gate', SubAuthGate);

declare global {
  interface HTMLElementTagNameMap {
    'sub-auth-gate': SubAuthGate;
  }
}
