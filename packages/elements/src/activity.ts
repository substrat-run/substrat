/**
 * `<sub-activity>` — what happened to one record: its timeline, newest first, a page at a time. A
 * renderer over `activity-model.ts`.
 *
 * The platform has no route for a record's history; the kernel's `readTimeline` is read inside an
 * app's own operation. The element takes that read as a function (`source.load`) and draws the
 * timeline shape only: what happened, when and by whom. In the app:
 *
 * ```ts
 * // The declared output has no actor. It documents the wire for the client and OpenAPI, and the handler
 * // returns THROUGH it: a plain `z.object` drops a key it does not declare, so an actor that slipped
 * // into an entry is removed by that parse. (`z.looseObject` keeps it, `z.strictObject` throws.) No host
 * // parses an output for you; this call is the protection, beside the explicit mapping.
 * const activityOutput = z.object({
 *   entries: z.array(z.object({ id: z.string(), type: z.string(), occurredAt: z.string(), who: z.string().nullable(), unreadable: z.boolean().optional() })),
 *   nextCursor: z.string().nullable(),
 * });
 * 'contract/activity': {
 *   permission: 'contract:read',
 *   input: z.object({ contractId: z.string(), cursor: z.string().optional() }),
 *   output: activityOutput,
 * },
 * // Its handler, bound to that declaration. The operation decides per caller, on the server: one check for the record, one more (once per
 * // call) for whether this person may see who did what, and each entry mapped EXPLICITLY to the four
 * // fields the element draws. The mapping keeps the actor out, and the parse through the schema holds it.
 * // `readHistory`'s payload, authorization chain and impersonation are not for this element either:
 * // what a person may learn from them is a disclosure decision, made here.
 * 'contract/activity': async (ctx, input) => {
 *   const record = { entityType: 'contract', entityId: input.contractId };
 *   assertAllowed(await ctx.check('contract:read', record));
 *   const mayNameActors = (await ctx.check('contract:read-actors', record)).allowed;
 *   const page = await readTimeline(ctx, record, input);
 *   return activityOutput.parse({
 *     entries: page.entries.map((e) => ({
 *       id: e.id,
 *       type: e.type,
 *       occurredAt: e.occurredAt,
 *       who: mayNameActors && e.decodeError === undefined ? displayNameOf(ctx, e.actor) : null, // the app's own helper; the words to show, or null
 *       unreadable: e.decodeError !== undefined,
 *     })),
 *     nextCursor: page.nextCursor,
 *   });
 * },
 * ```
 *
 * Why not leave the actor out on the page: an id the browser was sent is told, to anyone who opens the
 * network tab, and is a stable identifier that can be matched across records and routes.
 *
 * Properties: `source` (`ActivitySource`: `load({ cursor })`), `types` (a label per event type,
 * `{ 'contract.signed': 'signed the contract' }`) and `labels`. Method: `reload()`.
 *
 * An entry is `{ id, type, occurredAt, who? }`, `who` being the words to show. An entry with none reads
 * "Someone". Anything else an entry carries is ignored: it never enters the element's state, the DOM or
 * an event. A type with no label reads "made a change", never the raw type.
 *
 * Words: `labels`, then the registry for `lang` (`registerActivityLabels('sv', {…})`), then English.
 */
import '@awesome.me/webawesome/dist/components/button/button.js';
import '@awesome.me/webawesome/dist/components/callout/callout.js';
import '@awesome.me/webawesome/dist/components/skeleton/skeleton.js';
import { css, html, nothing, type PropertyValues } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import { ActivityModel, type ActivityRow, type ActivitySource, type ActivityState } from './activity-model.js';
import { LabelsController, registerLabels } from './internal/labels.js';
import { langOf } from './internal/lang.js';
import SubstratElement from './internal/substrat-element.js';

export interface ActivityLabels {
  loading: string;
  empty: string;
  forbidden: string;
  couldNotLoad: string;
  tryAgain: string;
  showMore: string;
  moreFailed: string;
  /** Whoever did it, when the entry or the app says no name. */
  someone: string;
  /** An event type the app gave no label for; read after who did it. */
  changed: string;
  erased: string;
  unreadable: string;
}

export const ACTIVITY_LABELS: Readonly<ActivityLabels> = {
  loading: 'Loading',
  empty: 'Nothing has happened yet.',
  forbidden: 'You may not see this record’s activity.',
  couldNotLoad: 'Could not load the activity.',
  tryAgain: 'Try again',
  showMore: 'Show earlier',
  moreFailed: 'Could not load earlier activity.',
  someone: 'Someone',
  changed: 'made a change',
  erased: 'This entry was erased.',
  unreadable: 'This entry could not be read.',
};

const PREFIX = 'sub-activity';

/** Register the strip's words for a language, beside Web Awesome's own. Words not given stay English. */
export function registerActivityLabels(code: string, labels: Partial<ActivityLabels>): void {
  registerLabels(PREFIX, code, labels);
}

registerActivityLabels('en', ACTIVITY_LABELS);

export class SubActivity extends SubstratElement {
  static properties = {
    source: { attribute: false },
    types: { attribute: false },
    labels: { attribute: false },
    heading: {},
    view: { state: true },
  };

  declare source: ActivitySource | undefined;
  declare types: Readonly<Record<string, string>> | undefined;
  declare labels: Partial<ActivityLabels> | undefined;
  declare heading: string | undefined;
  protected declare view: ActivityState | undefined;

  readonly #translations = new LabelsController<ActivityLabels>(this, PREFIX, ACTIVITY_LABELS);
  #model: ActivityModel | undefined;

  /** Read the newest page again. */
  async reload(): Promise<void> {
    await this.#model?.load();
  }

  get #lang(): string {
    return langOf(this) ?? (typeof navigator === 'undefined' ? 'en' : navigator.language);
  }

  protected willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    if (!changed.has('source')) return;
    const source = this.source;
    if (!source) {
      this.#model = undefined;
      this.view = undefined;
      return;
    }
    // A replaced model's late answers are not drawn over the new one's.
    const model: ActivityModel = new ActivityModel(source, (state) => {
      if (this.#model === model) this.view = state;
    });
    this.#model = model;
    this.view = model.state;
    void model.load();
  }

  static css = css`
    :host {
      display: block;
      font-family: var(--wa-font-family-body);
      color: var(--wa-color-text-normal);
    }
    h3 {
      margin: 0 0 var(--wa-space-s);
      font-size: var(--wa-font-size-m);
      font-weight: var(--wa-font-weight-semibold);
    }
    ol {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    li {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 0 var(--wa-space-s);
      padding: var(--wa-space-xs) 0;
      border-block-end: var(--wa-border-width-s) var(--wa-border-style) var(--wa-color-surface-border);
    }
    .what {
      flex: 1 1 12rem;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .quiet,
    time {
      font-size: var(--wa-font-size-xs);
      color: var(--wa-color-text-quiet);
    }
    wa-callout {
      margin-block-end: var(--wa-space-s);
    }
    wa-skeleton {
      height: 0.8em;
      width: 60%;
      margin-block-end: var(--wa-space-s);
    }
    footer {
      margin-block-start: var(--wa-space-s);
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
    return html`<section part="activity" aria-label=${this.heading ?? nothing} aria-busy=${state.phase === 'loading' || state.busy ? 'true' : 'false'}>
      ${this.heading ? html`<h3>${this.heading}</h3>` : nothing}
      ${state.phase === 'ready' ? this.#ready(state, words, lang) : this.#status(state, words, lang)}
    </section>`;
  }

  #status(state: ActivityState, words: ActivityLabels, lang: string) {
    if (state.phase === 'forbidden') return html`<wa-callout lang=${lang} variant="warning" size="s" role="status">${words.forbidden}</wa-callout>`;
    if (state.phase === 'error') {
      return html`<wa-callout lang=${lang} variant="danger" size="s" role="alert">
        <strong>${words.couldNotLoad}</strong>
        <wa-button lang=${lang} size="s" appearance="outlined" @click=${() => this.reload()}>${words.tryAgain}</wa-button>
      </wa-callout>`;
    }
    return html`<div role="status"><span class="vh">${words.loading}…</span><wa-skeleton lang=${lang} effect="sheen"></wa-skeleton><wa-skeleton lang=${lang} effect="sheen"></wa-skeleton></div>`;
  }

  #ready(state: ActivityState, words: ActivityLabels, lang: string) {
    return html`
      ${state.problem ? html`<wa-callout lang=${lang} variant="danger" size="s" role="status">${words.moreFailed}</wa-callout>` : nothing}
      ${state.rows.length === 0
        ? html`<p class="quiet">${words.empty}</p>`
        : html`<ol>${repeat(state.rows, (r) => r.id, (r) => this.#row(r, words, lang))}</ol>`}
      ${state.more
        ? html`<footer><wa-button lang=${lang} size="s" appearance="outlined" ?loading=${state.busy} @click=${() => this.#model?.more()}>${words.showMore}</wa-button></footer>`
        : nothing}
    `;
  }

  #row(row: ActivityRow, words: ActivityLabels, lang: string) {
    const at = new Date(row.occurredAt);
    const valid = !Number.isNaN(at.getTime());
    const exact = valid ? new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(at) : row.occurredAt;
    const what =
      row.kind === 'erased'
        ? words.erased
        : row.kind === 'unreadable'
          ? words.unreadable
          : html`<strong>${row.who ?? words.someone}</strong> ${this.types && Object.prototype.hasOwnProperty.call(this.types, row.type) ? this.types[row.type] : words.changed}`;
    return html`<li>
      <span class="what">${what}</span>
      <time datetime=${valid ? at.toISOString() : nothing}>${exact}</time>
    </li>`;
  }
}

if (!customElements.get('sub-activity')) customElements.define('sub-activity', SubActivity);

declare global {
  interface HTMLElementTagNameMap {
    'sub-activity': SubActivity;
  }
}
