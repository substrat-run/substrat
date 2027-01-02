/**
 * `<sub-row-menu>` — the menu a table row opens at a right-click, a long press or the context-menu key,
 * and a board's card at its "More" button. `<sub-entity-table>` and `<sub-kanban>` draw it. Logic is in
 * `row-menu-model.ts`.
 *
 * Properties: `entries` (`{ id, label, tone?, icon? }[]`, what to offer), `x` and `y` (where, in the
 * viewport), `name` (the row's name, for the words) and `labels`. Events: `sub-menu-pick` `{ id }` and
 * `sub-menu-close`, neither carrying more.
 *
 * Keys: the first entry has the focus when it opens; Down, Up, Home and End move; Enter or Space picks;
 * Escape and Tab close it; so does a press anywhere else, a scroll or a resize. A `danger` entry asks
 * first: it turns the menu into "Remove “x”?" with the safe choice, Cancel, focused.
 *
 * Words: `labels`, then the registry for `lang` (`registerRowMenuLabels('sv', {…})`), then English.
 */
import '@awesome.me/webawesome/dist/components/icon/icon.js';
import { css, html, nothing, type PropertyValues } from 'lit';
import { LabelsController, registerLabels } from './internal/labels.js';
import { langOf } from './internal/lang.js';
import SubstratElement from './internal/substrat-element.js';
import { placeMenu } from './row-menu-model.js';

export interface RowMenuEntry {
  id: string;
  label: string;
  tone?: 'neutral' | 'danger';
  /** Asks first. Absent, a danger entry asks and the others do not. */
  ask?: boolean;
  icon?: string | { src: string };
}

export interface RowMenuLabels {
  /** The menu's accessible name. */
  menu(row: string): string;
  /** Asked before a danger action. */
  confirm(action: string, row: string): string;
  cancel: string;
}

export const ROW_MENU_LABELS: Readonly<RowMenuLabels> = {
  menu: (row) => `Actions for ${row}`,
  confirm: (action, row) => `${action}: ${row}?`,
  cancel: 'Cancel',
};

const PREFIX = 'sub-row-menu';

/** Register the menu's words for a language, beside Web Awesome's own. Words not given stay English. */
export function registerRowMenuLabels(code: string, labels: Partial<RowMenuLabels>): void {
  registerLabels(PREFIX, code, labels);
}

registerRowMenuLabels('en', ROW_MENU_LABELS);

export class SubRowMenu extends SubstratElement {
  static properties = {
    entries: { attribute: false },
    labels: { attribute: false },
    name: {},
    asking: { type: Boolean },
    x: { type: Number },
    y: { type: Number },
    confirming: { state: true },
    at: { state: true },
  };

  declare entries: RowMenuEntry[];
  declare labels: Partial<RowMenuLabels> | undefined;
  declare name: string;
  /** Opens on the question for the one entry, with no list behind it: Cancel and Escape close. */
  declare asking: boolean;
  /** The button that opens and closes this menu: a press on it is not a press outside. */
  declare anchor: Element | undefined;
  declare x: number;
  declare y: number;
  /** The danger entry waiting for its second step. */
  protected declare confirming: RowMenuEntry | null;
  protected declare at: { x: number; y: number } | null;

  readonly #translations = new LabelsController<RowMenuLabels>(this, PREFIX, ROW_MENU_LABELS);

  constructor() {
    super();
    this.entries = [];
    this.name = '';
    this.asking = false;
    this.x = 0;
    this.y = 0;
    this.confirming = null;
    this.at = null;
  }

  get #lang(): string {
    return langOf(this) ?? (typeof navigator === 'undefined' ? 'en' : navigator.language);
  }

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener('pointerdown', this.#outside, true);
    window.addEventListener('resize', this.#close);
    window.addEventListener('scroll', this.#close, true);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener('pointerdown', this.#outside, true);
    window.removeEventListener('resize', this.#close);
    window.removeEventListener('scroll', this.#close, true);
  }

  #outside = (e: Event) => {
    const path = e.composedPath();
    // A press on the button that opened the menu is left to that button, which closes it.
    if (!path.includes(this) && !(this.anchor && path.includes(this.anchor))) this.#close();
  };

  #close = () => {
    this.dispatchEvent(new CustomEvent('sub-menu-close'));
  };

  protected updated(changed: PropertyValues): void {
    const menu = this.renderRoot.querySelector<HTMLElement>('[role=menu]');
    if (!menu) return;
    // The top layer, so no ancestor's transform or clip moves or cuts it. Without popover support, `position: fixed` stands.
    if (typeof menu.showPopover === 'function' && !menu.matches(':popover-open')) menu.showPopover();
    if (changed.has('entries') || changed.has('x') || changed.has('y') || this.at === null) {
      const box = menu.getBoundingClientRect();
      const next = placeMenu({ x: this.x, y: this.y }, { width: box.width, height: box.height }, { width: window.innerWidth, height: window.innerHeight });
      if (!this.at || this.at.x !== next.x || this.at.y !== next.y) this.at = next;
    }
    // The menu is hidden until it is placed, and a browser gives a hidden element no focus: ask again once it shows.
    const shown = changed.has('at') && changed.get('at') === null;
    if (shown || changed.has('entries') || changed.has('confirming')) {
      this.renderRoot.querySelector<HTMLElement>(this.confirming ? '[data-cancel]' : '[role=menuitem]')?.focus();
    }
  }

  protected willUpdate(changed: PropertyValues): void {
    if (this.asking && changed.has('entries')) this.confirming = this.entries[0] ?? null;
  }

  #cancel() {
    if (this.asking) this.#close();
    else this.confirming = null;
  }

  #items(): HTMLElement[] {
    return [...this.renderRoot.querySelectorAll<HTMLElement>('[role=menuitem]')];
  }

  #focusItem(i: number) {
    const items = this.#items();
    items[(i + items.length) % items.length]?.focus();
  }

  #onKey(e: KeyboardEvent) {
    const items = this.#items();
    const at = items.indexOf(e.composedPath()[0] as HTMLElement);
    switch (e.key) {
      case 'ArrowDown':
        this.#focusItem(at + 1);
        break;
      case 'ArrowUp':
        this.#focusItem(at < 0 ? -1 : at - 1);
        break;
      case 'Home':
        this.#focusItem(0);
        break;
      case 'End':
        this.#focusItem(-1);
        break;
      case 'Escape':
        if (this.confirming) this.#cancel();
        else this.#close();
        break;
      case 'Tab':
        this.#close();
        return;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  #pick(entry: RowMenuEntry) {
    if ((entry.ask ?? entry.tone === 'danger') && !this.confirming) {
      this.confirming = entry;
      return;
    }
    this.confirming = null;
    this.dispatchEvent(new CustomEvent('sub-menu-pick', { detail: { id: entry.id } }));
  }

  static css = css`
    :host {
      display: contents;
    }
    [role='menu'] {
      position: fixed;
      margin: 0;
      inset: auto;
      min-width: 12rem;
      padding: var(--wa-space-3xs);
      background: var(--wa-color-surface-raised, var(--wa-color-surface-default));
      color: var(--wa-color-text-normal);
      border: var(--wa-border-width-s) var(--wa-border-style) var(--wa-color-surface-border);
      border-radius: var(--wa-border-radius-m);
      box-shadow: var(--wa-shadow-m);
      font-family: var(--wa-font-family-body);
      font-size: var(--wa-font-size-s);
      z-index: 1000;
    }
    [role='menu']:popover-open {
      position: fixed;
    }
    button {
      all: unset;
      box-sizing: border-box;
      display: flex;
      align-items: center;
      gap: var(--wa-space-xs);
      width: 100%;
      padding: var(--wa-space-xs) var(--wa-space-s);
      border-radius: var(--wa-border-radius-s);
      cursor: pointer;
    }
    button:hover,
    button:focus-visible {
      background: var(--wa-color-neutral-fill-quiet);
    }
    button:focus-visible {
      outline: var(--wa-focus-ring);
      outline-offset: calc(var(--wa-focus-ring-offset) * -1);
    }
    button.danger {
      color: var(--wa-color-danger-on-quiet, var(--wa-color-text-normal));
    }
    .ask {
      padding: var(--wa-space-xs) var(--wa-space-s);
    }
    @media (forced-colors: active) {
      [role='menu'] {
        border-color: CanvasText;
      }
      button:focus-visible {
        outline: 2px solid Highlight;
      }
    }
  `;

  render() {
    const words = this.#translations.resolve(this.#lang, this.labels);
    const place = this.at ?? { x: this.x, y: this.y };
    const style = `left:${place.x}px;top:${place.y}px;${this.at ? '' : 'visibility:hidden'}`;
    const c = this.confirming;
    return html`<div role="menu" popover="manual" aria-label=${words.menu(this.name)} style=${style} @keydown=${(e: KeyboardEvent) => this.#onKey(e)}>
      ${c
        ? html`<div class="ask" role="alert">${words.confirm(c.label, this.name)}</div>
            <button role="menuitem" class="danger" tabindex="0" @click=${() => this.#pick(c)}>${c.label}</button>
            <button role="menuitem" data-cancel tabindex="0" @click=${() => this.#cancel()}>${words.cancel}</button>`
        : this.entries.map(
            (e, i) => html`<button role="menuitem" class=${e.tone === 'danger' ? 'danger' : ''} tabindex=${i === 0 ? '0' : '-1'} @click=${() => this.#pick(e)}>
              ${e.icon ? (typeof e.icon === 'string' ? html`<wa-icon name=${e.icon} aria-hidden="true"></wa-icon>` : html`<wa-icon src=${e.icon.src} aria-hidden="true"></wa-icon>`) : nothing}${e.label}
            </button>`,
          )}
    </div>`;
  }
}

if (!customElements.get('sub-row-menu')) customElements.define('sub-row-menu', SubRowMenu);

declare global {
  interface HTMLElementTagNameMap {
    'sub-row-menu': SubRowMenu;
  }
}
