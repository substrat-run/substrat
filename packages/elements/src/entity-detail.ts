/**
 * `<sub-entity-detail>` — one record's read view: its fields as label/value pairs, the lists of
 * child entities that belong to it, and the actions that can be taken on it. The detail half of a
 * list screen: where `<sub-entity-table>` is many records, this is one, and it shares the table's
 * field kinds, its formatting (`cellText`), its cell markup and its `RowAction`, so a value reads
 * the same in a row and on its record and an action is declared once.
 *
 * A renderer over `entity-detail-model.ts`, which holds the read, what each way a read can end
 * means, the pairs and what an action comes to. The controls are Web Awesome's free ones.
 *
 * Properties (objects and functions, so not attributes):
 *   `fields`  — `DetailField[]`: `{ key, label, value?, kind?, tones?, currency?, href?, group? }`;
 *               `kind` is any of the table's cell kinds. `href` makes the value a link, and only a
 *               hash, a path, or a web, mail or phone address is drawn as one.
 *   `load`    — `() => Promise<record>`: the read. Keep the function stable: a new one is a new
 *               record, read from the start (the previous one's answers are dropped). A refusal is a thrown error with `status`.
 *               Read again after an action, and by `reload()`. Or:
 *   `record`  — a record already read, shown without a read (so `reload()` and an action's
 *               re-read give the same record back; give `load` for a record that changes).
 *   `actions` — the table's `RowAction[]`, run on this record. `menu`, `icon` and `tone` mean what
 *               they mean on a row; `bulk` and `views` are for a table and ignored here.
 *   `related` — `RelatedList[]`: `{ id, label, source(record), columns, actions?, when? }`, each
 *               drawn as an embedded `<sub-entity-table>` under its label.
 *   `labels`  — `Partial<EntityDetailLabels>`, see "Words"
 * Attributes: `heading` (the record's name, over its fields and beside its actions).
 * Events: `sub-action-done` `{ action, record }` — an action ran and the read after it was clean.
 * Methods: `reload()`.
 *
 * ## States
 *
 * Four ways a read does not give the record are told apart: still loading, not found (404),
 * not allowed (403) and failed (anything else, with the server's message and a retry). A failed
 * re-read over a record on screen leaves the record and says so above it.
 *
 * ## Words
 *
 * `labels`, then the registry for `lang` (`registerEntityDetailLabels('sv', {…})`), then English.
 */
import '@awesome.me/webawesome/dist/components/badge/badge.js';
import '@awesome.me/webawesome/dist/components/button/button.js';
import '@awesome.me/webawesome/dist/components/callout/callout.js';
import '@awesome.me/webawesome/dist/components/dropdown/dropdown.js';
import '@awesome.me/webawesome/dist/components/dropdown-item/dropdown-item.js';
import '@awesome.me/webawesome/dist/components/icon/icon.js';
import '@awesome.me/webawesome/dist/components/skeleton/skeleton.js';
import { css, html, nothing, type PropertyValues } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import './entity-table.js';
import type { Column } from './entity-table.js';
import {
  EntityDetailModel,
  detailPairs,
  groupPairs,
  relatedFor,
  type DetailField,
  type DetailState,
  type RelatedSpec,
} from './entity-detail-model.js';
import { splitActions, type Problem, type RowAction, type TableSource } from './entity-table-model.js';
import { renderCell } from './internal/cell.js';
import { LabelsController, registerLabels } from './internal/labels.js';
import { langOf } from './internal/lang.js';
import SubstratElement from './internal/substrat-element.js';

/** A related list as the element takes it: the model's, with columns the table can draw. */
export interface RelatedList<T = unknown, C = unknown> extends RelatedSpec<T, C> {
  columns: Column<C>[];
  actions?: RowAction<C>[];
  /** Said when there are none. */
  empty?: string;
}

export interface EntityDetailLabels {
  loading: string;
  notFound: string;
  forbidden: string;
  couldNotLoad: string;
  tryAgain: string;
  /** The "More" menu's accessible name. */
  moreActions: string;
  /** An action refused (403). */
  notAllowed: string;
  /** The record changed somewhere else and was read again. */
  changedElsewhere: string;
  somethingWentWrong: string;
  /** A boolean field's two values. */
  yes: string;
  no: string;
}

/** The detail's English words: the last fallback, and a start for a translation. */
export const ENTITY_DETAIL_LABELS: Readonly<EntityDetailLabels> = {
  loading: 'Loading',
  notFound: 'This record was not found.',
  forbidden: 'You may not see this.',
  couldNotLoad: 'Could not load.',
  tryAgain: 'Try again',
  moreActions: 'More actions',
  notAllowed: 'You may not do that.',
  changedElsewhere: 'This changed somewhere else. It was read again.',
  somethingWentWrong: 'Something went wrong.',
  yes: 'Yes',
  no: 'No',
};

const PREFIX = 'sub-entity-detail';

/** Register the detail's words for a language, beside Web Awesome's own. Words not given stay English. */
export function registerEntityDetailLabels(code: string, labels: Partial<EntityDetailLabels>): void {
  registerLabels(PREFIX, code, labels);
}

registerEntityDetailLabels('en', ENTITY_DETAIL_LABELS);

export class SubEntityDetail<T = unknown> extends SubstratElement {
  static properties = {
    fields: { attribute: false },
    load: { attribute: false },
    record: { attribute: false },
    actions: { attribute: false },
    related: { attribute: false },
    labels: { attribute: false },
    heading: {},
    view: { state: true },
  };

  declare fields: DetailField<T>[];
  declare load: (() => Promise<T>) | undefined;
  declare record: T | undefined;
  declare actions: RowAction<T>[];
  declare related: RelatedList<T, any>[];
  declare labels: Partial<EntityDetailLabels> | undefined;
  declare heading: string | undefined;
  protected declare view: DetailState<T> | undefined;

  readonly #translations = new LabelsController<EntityDetailLabels>(this, PREFIX, ENTITY_DETAIL_LABELS);
  #model: EntityDetailModel<T> | undefined;
  /** One source per related list per record read, so a table is not re-created by a redraw. */
  #sources = new Map<string, { record: T; source: TableSource<unknown> }>();

  constructor() {
    super();
    this.fields = [];
    this.actions = [];
    this.related = [];
  }

  /** Read the record again. */
  async reload(): Promise<void> {
    await this.#model?.load();
  }

  get #lang(): string {
    return langOf(this) ?? (typeof navigator === 'undefined' ? 'en' : navigator.language);
  }

  protected willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    if (!changed.has('load') && !changed.has('record')) return;
    const read = this.load ?? (this.record !== undefined ? () => Promise.resolve(this.record as T) : undefined);
    this.#sources.clear();
    if (!read) {
      this.#model = undefined;
      this.view = undefined;
      return;
    }
    // A replaced model's late answers (a slower read of the previous record, an action's re-read) are not drawn over the new one.
    const model: EntityDetailModel<T> = new EntityDetailModel<T>(read, (state) => {
      if (this.#model === model) this.view = state;
    });
    this.#model = model;
    this.view = this.#model.state;
    void this.#model.load();
  }

  static css = css`
    :host {
      display: block;
      font-family: var(--wa-font-family-body);
      color: var(--wa-color-text-normal);
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--wa-space-m);
      margin-block-end: var(--wa-space-m);
    }
    h2,
    h3 {
      margin: 0;
      font-size: var(--wa-font-size-l);
      font-weight: var(--wa-font-weight-semibold);
    }
    h3 {
      font-size: var(--wa-font-size-m);
    }
    .actions {
      display: flex;
      align-items: center;
      gap: var(--wa-space-2xs);
    }
    wa-callout {
      margin-block-end: var(--wa-space-m);
    }
    .group {
      margin: var(--wa-space-m) 0 var(--wa-space-2xs);
      font-size: var(--wa-font-size-xs);
      font-weight: var(--wa-font-weight-semibold);
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--wa-color-text-quiet);
    }
    dl {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
      gap: var(--wa-space-m) var(--wa-space-l);
      margin: 0;
    }
    dl > div {
      min-width: 0;
    }
    dt {
      font-size: var(--wa-font-size-xs);
      color: var(--wa-color-text-quiet);
    }
    dd {
      margin: var(--wa-space-3xs) 0 0;
      overflow-wrap: anywhere;
      font-variant-numeric: tabular-nums;
    }
    .blank {
      color: var(--wa-color-text-quiet);
    }
    code {
      font-family: var(--wa-font-family-code);
      font-size: 0.92em;
      color: var(--wa-color-text-quiet);
    }
    a {
      color: var(--wa-color-text-link);
    }
    a:focus-visible {
      outline: var(--wa-focus-ring);
      outline-offset: var(--wa-focus-ring-offset);
    }
    .related {
      margin-block-start: var(--wa-space-xl);
    }
    .related h3 {
      margin-block-end: var(--wa-space-xs);
    }
    wa-skeleton {
      height: 0.8em;
      width: 60%;
      margin-block-end: var(--wa-space-s);
    }
    .refreshing {
      opacity: 0.55;
      transition: opacity var(--wa-transition-fast) var(--wa-transition-easing);
    }
    .vh {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  `;

  render() {
    const state = this.view;
    if (!state) return nothing;
    const words = this.#translations.resolve(this.#lang, this.labels);
    const lang = this.#lang;
    return html`<section part="detail" aria-busy=${state.phase === 'loading' || state.refreshing ? 'true' : 'false'} aria-label=${this.heading ?? nothing}>
      ${state.phase === 'ready' ? this.#ready(state, words, lang) : this.#status(state, words, lang)}
    </section>`;
  }

  #status(state: DetailState<T>, words: EntityDetailLabels, lang: string) {
    switch (state.phase) {
      case 'not-found':
        return html`<wa-callout lang=${lang} variant="neutral" size="s" role="status">${words.notFound}</wa-callout>`;
      case 'forbidden':
        return html`<wa-callout lang=${lang} variant="warning" size="s" role="status">${words.forbidden}</wa-callout>`;
      case 'error':
        return html`<wa-callout lang=${lang} variant="danger" size="s" role="alert">
          <strong>${words.couldNotLoad}</strong> ${state.problem?.message ?? ''}
          <wa-button lang=${lang} size="s" appearance="outlined" @click=${() => this.reload()}>${words.tryAgain}</wa-button>
        </wa-callout>`;
      default:
        return html`<div role="status">
          <span class="vh">${words.loading}…</span>
          <wa-skeleton lang=${lang} effect="sheen"></wa-skeleton><wa-skeleton lang=${lang} effect="sheen"></wa-skeleton><wa-skeleton lang=${lang} effect="sheen"></wa-skeleton>
        </div>`;
    }
  }

  #ready(state: DetailState<T>, words: EntityDetailLabels, lang: string) {
    const record = state.record as T;
    const pairs = detailPairs(this.fields, record, new Date(), lang, { yes: words.yes, no: words.no });
    const groups = groupPairs(this.fields, pairs);
    const actions = this.#model!.actions(this.actions);
    return html`
      ${this.heading || actions.length
        ? html`<header>
            ${this.heading ? html`<h2>${this.heading}</h2>` : html`<span></span>`}
            <span class="actions">${this.#actions(actions, state, words, lang)}</span>
          </header>`
        : nothing}
      ${state.problem ? this.#problem(state.problem, words, lang) : nothing}
      <div class=${state.refreshing ? 'refreshing' : ''}>
        ${groups.map(
          ({ group, pairs: inGroup }, i) => html`${group ? html`<p class="group" id=${`group-${i}`}>${group}</p>` : nothing}<dl aria-labelledby=${group ? `group-${i}` : nothing}>
              ${inGroup.map((p) => html`<div><dt>${p.label}</dt><dd>${renderCell(p.cell, p.kind, lang, p.href)}</dd></div>`)}
            </dl>`,
        )}
      </div>
      ${repeat(
        relatedFor(this.related, record),
        (list) => list.id,
        (list) => html`<section class="related" aria-labelledby=${`related-${list.id}`}>
          <h3 id=${`related-${list.id}`}>${list.label}</h3>
          <sub-entity-table
            lang=${lang}
            .label=${list.label}
            .columns=${list.columns}
            .actions=${list.actions ?? []}
            .empty=${list.empty}
            .source=${this.#sourceOf(list, record)}
          ></sub-entity-table>
        </section>`,
      )}
    `;
  }

  /** The same source for the same record, so a redraw does not read the list again. */
  #sourceOf(list: RelatedList<T, any>, record: T): TableSource<any> {
    const known = this.#sources.get(list.id);
    if (known && known.record === record) return known.source;
    const source = list.source(record);
    this.#sources.set(list.id, { record, source });
    return source;
  }

  #problem(problem: Problem, words: EntityDetailLabels, lang: string) {
    const variant = problem.kind === 'refused' ? 'warning' : problem.kind === 'stale' ? 'neutral' : 'danger';
    const lead = problem.kind === 'refused' ? words.notAllowed : problem.kind === 'stale' ? '' : words.somethingWentWrong;
    const said = problem.said?.kind === 'changed' ? words.changedElsewhere : problem.message;
    return html`<wa-callout lang=${lang} variant=${variant} size="s" role="status">${lead ? html`<strong>${lead}</strong> ` : nothing}${problem.kind === 'refused' ? '' : said}</wa-callout>`;
  }

  #actions(actions: RowAction<T>[], state: DetailState<T>, words: EntityDetailLabels, lang: string) {
    const { inline, more } = splitActions(actions);
    const name = this.heading ?? '';
    const blocked = state.busy !== null;
    const icon = (a: RowAction<T>, slot?: string) =>
      typeof a.icon === 'string'
        ? html`<wa-icon lang=${lang} slot=${slot ?? nothing} name=${a.icon} aria-hidden="true"></wa-icon>`
        : a.icon
          ? html`<wa-icon lang=${lang} slot=${slot ?? nothing} src=${a.icon.src} aria-hidden="true"></wa-icon>`
          : nothing;
    return html`${inline.map(
      (a) => html`<wa-button
        lang=${lang}
        size="s"
        appearance="plain"
        variant=${a.tone === 'danger' ? 'danger' : 'neutral'}
        ?loading=${state.busy === a.id}
        ?disabled=${blocked && state.busy !== a.id}
        title=${a.icon ? a.label : nothing}
        @click=${() => this.#run(a)}
        >${a.icon ? html`${icon(a)}<span class="vh">${a.label}${name ? ` ${name}` : ''}</span>` : html`${a.label}${name ? html`<span class="vh"> ${name}</span>` : nothing}`}</wa-button
      >`,
    )}${more.length
      ? html`<wa-dropdown
          lang=${lang}
          @wa-select=${(e: CustomEvent<{ item: { value: string } }>) => {
            const action = more.find((a) => a.id === e.detail.item.value);
            if (action) void this.#run(action);
          }}
        >
          <wa-button lang=${lang} slot="trigger" size="s" appearance="plain" ?disabled=${blocked}>⋯<span class="vh">${words.moreActions}</span></wa-button>
          ${more.map(
            (a) => html`<wa-dropdown-item lang=${lang} value=${a.id} variant=${a.tone === 'danger' ? 'danger' : 'default'}>${icon(a, 'icon')}${a.label}</wa-dropdown-item>`,
          )}
        </wa-dropdown>`
      : nothing}`;
  }

  async #run(action: RowAction<T>) {
    const record = this.#model?.state.record;
    if (await this.#model?.run(action)) {
      this.dispatchEvent(new CustomEvent('sub-action-done', { detail: { action: action.id, record }, bubbles: true, composed: true }));
    }
  }
}

if (!customElements.get('sub-entity-detail')) customElements.define('sub-entity-detail', SubEntityDetail);

declare global {
  interface HTMLElementTagNameMap {
    'sub-entity-detail': SubEntityDetail;
  }
}
