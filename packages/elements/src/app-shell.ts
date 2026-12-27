/**
 * `<sub-app-shell>` — the frame of an app: a header with the app's name and `<sub-user-menu>`, the
 * navigation, and the page. On a wide screen the navigation is a sidebar (`layout="side"`, the
 * default) or sits in the header (`layout="top"`); on a narrow one it is a button that opens it
 * in a drawer. Drawn on Web Awesome's `wa-page`, which owns the layout, the sticky regions and
 * the drawer; this adds what an app needs in it: the landmarks, the current page marked, the
 * words, and a way back to the page.
 *
 * Put the page in it:
 *
 *   <sub-app-shell brand="Orders" .items=${[{ id: 'items', label: 'Items', href: '#/items' }]}>
 *     <h1>Items</h1> …
 *   </sub-app-shell>
 *
 * Slots (each has a default; slot something in to replace it):
 *   (default)   — the page, drawn inside `<main>`
 *   `brand`     — the app's name or logo (default: `brand` as text)
 *   `actions`   — beside the user menu, in the header
 *   `user-menu` — default `<sub-user-menu show="name">`; slot your own, or an empty span to draw none
 *
 * Attributes: `layout` (`side` | `top`), `current` (an item's `id`; else the page's location
 *   decides: the hash a router writes, or the path), `brand`, `mobile-breakpoint` (a width, `768px`).
 * Properties: `items` (`NavItem[]`: `id`, `label`, `href`, and `group` to list items under a
 *   heading), `labels` (`Partial<AppShellLabels>`).
 * Event: `sub-navigate` — an item was chosen; `detail.item`. It does not stop the link.
 * Function: `registerAppShellLabels(code, labels)` — the shell's words for a language.
 * Methods: `showNavigation()`, `hideNavigation()` — the drawer, on a narrow screen.
 *
 * For a person using a keyboard or a screen reader: the header, the navigation (named by its
 * label, and `aria-current="page"` on the current item) and the page are landmarks; the first
 * Tab stop is a link past the header to the page; the menu button says whether it is open; the
 * drawer holds focus and closes on Escape; choosing an item in it closes it and puts focus on
 * the page.
 *
 * Every word resolves as the user menu's do: its own `labels`, then the language registered in
 * Web Awesome's translation registry, then English.
 */
import '@awesome.me/webawesome/dist/components/page/page.js';
import './user-menu.js';
import { css, html, nothing } from 'lit';
import type WaPage from '@awesome.me/webawesome/dist/components/page/page.js';
import { APP_SHELL_LABELS, currentItem, groupItems, layoutOf, placementOf, safeHref, type AppShellLabels, type NavItem, type ShellLayout, type ShellLocation, type ShellView } from './app-shell-model.js';
import { LabelsController, registerLabels } from './internal/labels.js';
import { langOf } from './internal/lang.js';
import SubstratElement from './internal/substrat-element.js';

export { APP_SHELL_LABELS, type AppShellLabels, type NavItem, type ShellLayout } from './app-shell-model.js';

const PREFIX = 'sub-app-shell';

/** Register the shell's words for a language (`'sv'`, or a region such as `'sv-FI'`); the words not given fall back to English. */
export function registerAppShellLabels(code: string, labels: Partial<AppShellLabels>): void {
  registerLabels(PREFIX, code, labels);
}

registerAppShellLabels('en', APP_SHELL_LABELS);

export class SubAppShell extends SubstratElement {
  static properties = {
    items: { attribute: false },
    layout: { reflect: true },
    current: {},
    brand: {},
    mobileBreakpoint: { attribute: 'mobile-breakpoint' },
    labels: { attribute: false },
    view: { state: true },
    open: { state: true },
    here: { state: true },
  };

  declare items: readonly NavItem[];
  declare layout: ShellLayout;
  declare current: string | undefined;
  declare brand: string;
  declare mobileBreakpoint: string;
  declare labels: Partial<AppShellLabels> | undefined;
  protected declare view: ShellView;
  protected declare open: boolean;
  /** The location, read again when it changes, so the current item follows the page. */
  protected declare here: ShellLocation;

  readonly #translations = new LabelsController<AppShellLabels>(this, PREFIX, APP_SHELL_LABELS);
  #viewWatch: MutationObserver | undefined;
  #focusPageAfterHide = false;

  constructor() {
    super();
    this.items = [];
    this.layout = 'side';
    this.brand = '';
    this.mobileBreakpoint = '768px';
    this.view = 'desktop';
    this.open = false;
    this.here = readLocation();
  }

  get #lang(): string {
    return langOf(this) ?? (typeof navigator === 'undefined' ? 'en' : navigator.language);
  }

  get #page(): WaPage | null {
    return this.renderRoot.querySelector('wa-page');
  }

  /** Open the navigation drawer (a narrow screen only). */
  showNavigation(): void {
    this.#page?.showNavigation();
  }

  /** Close the navigation drawer. */
  hideNavigation(): void {
    this.#page?.hideNavigation();
  }

  connectedCallback(): void {
    super.connectedCallback();
    addEventListener('hashchange', this.#onLocation);
    addEventListener('popstate', this.#onLocation);
    this.here = readLocation();
    // Reattached after its first render: `firstUpdated` will not run again.
    if (this.hasUpdated) this.#watchView();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    removeEventListener('hashchange', this.#onLocation);
    removeEventListener('popstate', this.#onLocation);
    this.#viewWatch?.disconnect();
    this.#viewWatch = undefined;
  }

  protected firstUpdated(): void {
    this.#watchView();
  }

  #watchView(): void {
    this.#viewWatch?.disconnect();
    const page = this.#page;
    if (!page) return;
    // `wa-page` decides narrow or wide from its own width and reflects it as `view`; the shell follows it.
    const read = () => {
      const view: ShellView = page.getAttribute('view') === 'mobile' ? 'mobile' : 'desktop';
      if (view !== this.view) this.view = view;
    };
    read();
    this.#viewWatch = new MutationObserver(read);
    this.#viewWatch.observe(page, { attributes: true, attributeFilter: ['view'] });
  }

  #onLocation = (): void => {
    this.here = readLocation();
  };

  /** The drawer's own open and close, which also happen by Escape, a click outside or the close button. */
  #onDrawer = (): void => {
    const page = this.#page;
    if (!page) return;
    this.open = page.navOpen;
    if (!page.navOpen && this.#focusPageAfterHide) {
      this.#focusPageAfterHide = false;
      this.#focusPage();
    }
  };

  #focusPage(): void {
    this.renderRoot.querySelector<HTMLElement>('main')?.focus({ preventScroll: true });
  }

  /** `wa-page`'s "skip to content" link points at an id it never draws and would rewrite the app's hash; this one lands on the page. */
  #onPageClick = (e: Event): void => {
    const onSkip = e.composedPath().some((el) => el instanceof HTMLElement && el.getAttribute('part') === 'skip-to-content');
    if (!onSkip) return;
    e.preventDefault();
    this.#focusPage();
  };

  #onNavClick = (e: Event): void => {
    const link = e.composedPath().find((el): el is HTMLAnchorElement => el instanceof HTMLAnchorElement && el.dataset.item !== undefined);
    if (!link) return;
    const item = this.items.find((i) => i.id === link.dataset.item);
    if (!item) return;
    this.dispatchEvent(new CustomEvent('sub-navigate', { bubbles: true, composed: true, detail: { item } }));
    if (this.view === 'mobile' && this.#page?.navOpen) {
      this.#focusPageAfterHide = true;
      this.hideNavigation();
    }
  };

  static css = css`
    :host {
      display: block;
      font-family: var(--wa-font-family-body);
      color: var(--wa-color-text-normal);
    }
    wa-page {
      min-height: 100%;
    }
    /* The page's header row holds the menu button and our header; the line and the ground are the row's, so they run under both. */
    wa-page::part(header) {
      align-items: center;
      padding-inline-start: var(--wa-space-xs);
      background: var(--wa-color-surface-default);
      border-block-end: var(--wa-border-width-s) var(--wa-border-style) var(--wa-color-surface-border);
    }
    .header {
      display: flex;
      flex: 1;
      align-items: center;
      gap: var(--wa-space-m);
      min-width: 0;
      padding: var(--wa-space-xs) var(--wa-space-m) var(--wa-space-xs) var(--wa-space-xs);
    }
    .brand {
      font-weight: var(--wa-font-weight-semibold);
      font-size: var(--wa-font-size-l);
      white-space: nowrap;
    }
    .end {
      display: flex;
      align-items: center;
      gap: var(--wa-space-s);
      margin-inline-start: auto;
    }
    nav ul {
      display: flex;
      flex-direction: column;
      gap: var(--wa-space-3xs);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    nav.top ul {
      flex-direction: row;
      flex-wrap: wrap;
      gap: var(--wa-space-2xs);
    }
    nav.side,
    nav.drawer {
      display: flex;
      flex-direction: column;
      gap: var(--wa-space-m);
    }
    nav.side {
      padding: var(--wa-space-m);
      box-sizing: border-box;
    }
    /* The line and the ground belong to the page's menu column, which is as tall as the window, not to the list inside it. */
    wa-page.sidebar::part(menu) {
      border-inline-end: var(--wa-border-width-s) var(--wa-border-style) var(--wa-color-surface-border);
      background: var(--wa-color-surface-default);
    }
    .group {
      margin: 0 0 var(--wa-space-2xs);
      padding-inline: var(--wa-space-s);
      font-size: var(--wa-font-size-xs);
      font-weight: var(--wa-font-weight-semibold);
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--wa-color-text-quiet);
    }
    nav a {
      display: block;
      padding: var(--wa-space-xs) var(--wa-space-s);
      border-radius: var(--wa-border-radius-m);
      color: var(--wa-color-text-normal);
      text-decoration: none;
      white-space: nowrap;
    }
    nav a:hover {
      background: var(--wa-color-neutral-fill-quiet);
    }
    nav a[aria-current='page'] {
      background: var(--wa-color-brand-fill-quiet);
      color: var(--wa-color-brand-on-quiet);
      font-weight: var(--wa-font-weight-semibold);
    }
    nav a:focus-visible,
    main:focus-visible {
      outline: var(--wa-focus-ring);
      outline-offset: var(--wa-focus-ring-offset);
    }
    main {
      display: block;
      min-width: 0;
      padding: var(--wa-space-l);
    }
    main:focus {
      outline: none;
    }
    main:focus-visible {
      outline: var(--wa-focus-ring);
    }
    .toggle {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: var(--wa-space-xs) var(--wa-space-s);
      border: 0;
      border-radius: var(--wa-border-radius-m);
      background: transparent;
      color: inherit;
      font: inherit;
      cursor: pointer;
    }
    .toggle:hover {
      background: var(--wa-color-neutral-fill-quiet);
    }
    .toggle:focus-visible {
      outline: var(--wa-focus-ring);
      outline-offset: var(--wa-focus-ring-offset);
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  `;

  #links(words: AppShellLabels, placement: 'sidebar' | 'header' | 'drawer', current: NavItem | undefined) {
    const lists = groupItems(this.items).map(({ group, items }, i) => {
      const headingId = `group-${i}`;
      return html`${group ? html`<p class="group" id=${headingId}>${group}</p>` : nothing}<ul aria-labelledby=${group ? headingId : nothing}>
          ${items.map(
            (item) => html`<li><a href=${safeHref(item.href) ?? nothing} data-item=${item.id} aria-current=${item === current ? 'page' : nothing}>${item.label}</a></li>`,
          )}
        </ul>`;
    });
    const where = placement === 'header' ? 'top' : placement === 'sidebar' ? 'side' : 'drawer';
    return { where, lists, label: words.navigation };
  }

  render() {
    const lang = this.#lang;
    const words = this.#translations.resolve(lang, this.labels);
    const layout = layoutOf(this.layout);
    const placement = placementOf(layout, this.view);
    const current = currentItem(this.items, this.here, this.current);
    const nav = this.#links(words, placement, current);
    const navigation = html`<nav class=${nav.where} aria-label=${nav.label} @click=${this.#onNavClick}>${nav.lists}</nav>`;
    // The sidebar's column only exists while the sidebar does; `wa-page` keeps an empty one at its width otherwise.
    return html`<wa-page
      class=${placement}
      lang=${lang}
      style=${placement === 'sidebar' ? '--menu-width: 15rem' : nothing}
      mobile-breakpoint=${this.mobileBreakpoint}
      @click=${this.#onPageClick}
      @wa-after-show=${this.#onDrawer}
      @wa-after-hide=${this.#onDrawer}
    >
      <span slot="skip-to-content">${words.skipToContent}</span>
      <button type="button" slot="navigation-toggle" class="toggle" aria-expanded=${this.open ? 'true' : 'false'}>
        <wa-icon library="system" name="bars" aria-hidden="true"></wa-icon>
        <span class="sr-only">${this.open ? words.closeMenu : words.openMenu}</span>
      </button>
      <header slot="header" class="header" part="header">
        <slot name="brand"><span class="brand">${this.brand}</span></slot>
        ${placement === 'header' ? navigation : nothing}
        <span class="end">
          <slot name="actions"></slot>
          <slot name="user-menu"><sub-user-menu show="name"></sub-user-menu></slot>
        </span>
      </header>
      ${placement === 'sidebar' ? html`<div slot="menu" part="menu">${navigation}</div>` : nothing}
      ${placement === 'drawer'
        ? html`<span slot="navigation-header">${this.brand || words.navigation}</span><div slot="navigation">${navigation}</div>`
        : nothing}
      <main id="main" tabindex="-1" part="main"><slot></slot></main>
    </wa-page>`;
  }
}

const readLocation = (): ShellLocation =>
  typeof location === 'undefined' ? { pathname: '/', hash: '' } : { pathname: location.pathname, hash: location.hash, origin: location.origin };

if (!customElements.get('sub-app-shell')) customElements.define('sub-app-shell', SubAppShell);

declare global {
  interface HTMLElementTagNameMap {
    'sub-app-shell': SubAppShell;
  }
}
