/**
 * `<sub-attachments>` — one record's files: list, upload, preview and remove. A renderer over
 * `attachments-model.ts`, which holds the list read, the upload queue, what each way an upload ends
 * means and which files may be previewed.
 *
 * The platform ships no list route and no upload route; the app's own are the app's code. The
 * element takes four functions (`source`) and draws what they answer. In the app:
 *
 * ```ts
 * // A list route: the file records, read as the signed-in person (the target's read key decides).
 * app.get('/api/contracts/:id/files', async (c) => {
 *   try {
 *     const files = await (await door.attachments(c)).list({ entityType: 'contract', entityId: c.req.param('id') });
 *     return c.json(files.map(({ id, filename, contentType, size, sha256, createdAt }) => ({ id, filename, contentType, size, sha256, createdAt })));
 *   } catch (err) {
 *     return problemResponse(c, err);
 *   }
 * });
 *
 * // A mint operation, which checks its own key first; the target declares `uploadLinks`.
 * 'contract/upload-link': async (ctx, input) => {
 *   assertAllowed(await ctx.check('contract:write', { entityType: 'contract', entityId: input.contractId }));
 *   const link = await ctx.attachments.mintUploadUrl({ entity: { entityType: 'contract', entityId: input.contractId }, filename: input.filename });
 *   return { url: `${PUBLIC_ORIGIN}${link.path}` };
 * },
 * ```
 *
 * Properties (objects and functions, so not attributes):
 *   `source`   — `AttachmentSource`: `list()`, `mintUpload(file)` (resolves `{ url }`), and optionally
 *                `remove(id)` and `openUrl(id)`. Absent, a file opens at, and is removed through,
 *                the door's `/api/attachments/:id` (`base` below).
 *   `labels`   — `Partial<AttachmentsLabels>`, see "Words"
 * Attributes: `heading`, `base` (the door's route, `/api/attachments`), `accept` (the file picker's
 * filter), `max-bytes` (a file over it is refused before any link is minted), `can-write` (the
 * upload control) and `can-remove` (the remove buttons).
 * Events: `sub-attachment-uploaded` `{ name, source }`, `sub-attachment-failed` `{ name, reason, source }`
 * (`reason` is one of `too-large`, `type`, `expired`, `forbidden`, `network`, `failed`) and
 * `sub-attachment-removed` `{ id }`. None carries a link. `source` is the one the file was added under:
 * a file keeps going to the record it was added to when the element is bound to another, so the event
 * names that record by the `source` the app bound for it.
 * Methods: `reload()`.
 *
 * ## The server decides
 *
 * `can-write` and `can-remove` only hide controls: the person is not offered what they would be
 * refused. Every call is checked again on the server as the signed-in person, so a person who is
 * not allowed gets a 403 and is told so, whatever the page showed.
 *
 * ## What is previewed
 *
 * Only a file whose stored content type is exactly one of a fixed list (PNG, JPEG, GIF, WebP and AVIF
 * images; common audio and video): the type of the stored record, not the file's name. Everything
 * else, and SVG, HTML and PDF always, is a name, a size, a type and a download link. A preview is an
 * `<img>`, `<audio>` or `<video>` over the door's route, which answers every file as a download with
 * `nosniff` and a sandboxing CSP: a file can never run as a page in the app's origin. Images load
 * lazily at a fixed size, and audio and video load nothing until played.
 *
 * ## Words
 *
 * `labels`, then the registry for `lang` (`registerAttachmentsLabels('sv', {…})`), then English.
 */
import '@awesome.me/webawesome/dist/components/button/button.js';
import '@awesome.me/webawesome/dist/components/callout/callout.js';
import '@awesome.me/webawesome/dist/components/skeleton/skeleton.js';
import { css, html, nothing, type PropertyValues } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import {
  AttachmentsModel,
  formatBytes,
  openAddress,
  previewOf,
  type AttachmentItem,
  type AttachmentSource,
  type AttachmentsProblem,
  type AttachmentsState,
  type UploadEntry,
  type UploadFailure,
  type UploadFile,
} from './attachments-model.js';
import { LabelsController, registerLabels } from './internal/labels.js';
import { langOf } from './internal/lang.js';
import SubstratElement from './internal/substrat-element.js';

export interface AttachmentsLabels {
  loading: string;
  empty: string;
  /** The upload button. */
  add: string;
  forbidden: string;
  couldNotLoad: string;
  tryAgain: string;
  /** A file's state in the upload list. */
  queued: string;
  uploading: string;
  uploaded: string;
  /** Why an upload failed, one way each. */
  tooLarge: string;
  notAccepted: string;
  expired: string;
  notAllowed: string;
  network: string;
  failed: string;
  retry: string;
  dismiss: string;
  download(name: string): string;
  remove(name: string): string;
  /** The confirm step of a remove. */
  confirmRemove(name: string): string;
  cancel: string;
  removing: string;
  /** A remove refused (403). */
  removeRefused: string;
  changedElsewhere: string;
  somethingWentWrong: string;
}

/** The panel's English words: the last fallback, and a start for a translation. */
export const ATTACHMENTS_LABELS: Readonly<AttachmentsLabels> = {
  loading: 'Loading',
  empty: 'No files.',
  add: 'Add files',
  forbidden: 'You may not see these files.',
  couldNotLoad: 'Could not load the files.',
  tryAgain: 'Try again',
  queued: 'Waiting',
  uploading: 'Uploading…',
  uploaded: 'Uploaded',
  tooLarge: 'The file is too large.',
  notAccepted: 'This kind of file is not accepted.',
  expired: 'The upload expired. Try again.',
  notAllowed: 'You may not add files here.',
  network: 'The network failed. Try again.',
  failed: 'The upload failed.',
  retry: 'Try again',
  dismiss: 'Dismiss',
  download: (name) => `Download ${name}`,
  remove: (name) => `Remove ${name}`,
  confirmRemove: (name) => `Remove ${name} for good?`,
  cancel: 'Cancel',
  removing: 'Removing…',
  removeRefused: 'You may not remove this file.',
  changedElsewhere: 'The files changed somewhere else. They were read again.',
  somethingWentWrong: 'Something went wrong.',
};

const PREFIX = 'sub-attachments';

/** Register the panel's words for a language, beside Web Awesome's own. Words not given stay English. */
export function registerAttachmentsLabels(code: string, labels: Partial<AttachmentsLabels>): void {
  registerLabels(PREFIX, code, labels);
}

registerAttachmentsLabels('en', ATTACHMENTS_LABELS);

const REASON_WORD: Record<UploadFailure, keyof AttachmentsLabels> = {
  'too-large': 'tooLarge',
  type: 'notAccepted',
  expired: 'expired',
  forbidden: 'notAllowed',
  network: 'network',
  failed: 'failed',
};

/** The file at the link, whole. The link is a capability: no cookies go with it, and no referrer. */
async function putToLink(url: string, file: UploadFile & Blob, idempotencyKey: string): Promise<{ status: number }> {
  const target = new URL(url, location.href);
  target.searchParams.set('filename', file.name);
  const headers: Record<string, string> = { 'Idempotency-Key': idempotencyKey };
  if (file.type) headers['Content-Type'] = file.type;
  const response = await fetch(target, { method: 'PUT', body: file, headers, credentials: 'omit', referrerPolicy: 'no-referrer' });
  return { status: response.status };
}

async function sha256Of(file: Blob): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export class SubAttachments extends SubstratElement {
  static properties = {
    source: { attribute: false },
    labels: { attribute: false },
    heading: {},
    base: {},
    accept: {},
    maxBytes: { type: Number, attribute: 'max-bytes' },
    canWrite: { type: Boolean, attribute: 'can-write' },
    canRemove: { type: Boolean, attribute: 'can-remove' },
    view: { state: true },
    confirming: { state: true },
  };

  declare source: AttachmentSource | undefined;
  declare labels: Partial<AttachmentsLabels> | undefined;
  declare heading: string | undefined;
  declare base: string;
  declare accept: string | undefined;
  declare maxBytes: number | undefined;
  declare canWrite: boolean;
  declare canRemove: boolean;
  protected declare view: AttachmentsState | undefined;
  /** The file whose remove is waiting for a second press. */
  protected declare confirming: string | null;

  readonly #translations = new LabelsController<AttachmentsLabels>(this, PREFIX, ATTACHMENTS_LABELS);
  #model: AttachmentsModel | undefined;

  constructor() {
    super();
    this.base = '/api/attachments';
    this.canWrite = false;
    this.canRemove = false;
    this.confirming = null;
  }

  /** Read the files again. */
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
    const model: AttachmentsModel = new AttachmentsModel(
      source,
      { put: putToLink, newKey: () => crypto.randomUUID(), sha256: sha256Of },
      (state) => {
        if (this.#model === model) this.view = state;
      },
      {
        remove: (id) => this.#defaultRemove(id),
        // Told even after the element is bound to another record: the files still go to the one they were added to.
        outcome: (outcome) => {
          const detail = { name: outcome.name, source, ...(outcome.kind === 'failed' ? { reason: outcome.reason } : {}) };
          this.dispatchEvent(new CustomEvent(outcome.kind === 'uploaded' ? 'sub-attachment-uploaded' : 'sub-attachment-failed', { detail, bubbles: true, composed: true }));
        },
      },
    );
    this.#model = model;
    this.view = model.state;
    void model.load();
  }

  async #defaultRemove(id: string): Promise<void> {
    const response = await fetch(`${this.base.replace(/\/+$/, '')}/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!response.ok) throw Object.assign(new Error('remove refused'), { status: response.status });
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
      margin-block-end: var(--wa-space-s);
    }
    h3 {
      margin: 0;
      font-size: var(--wa-font-size-m);
      font-weight: var(--wa-font-weight-semibold);
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    li {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--wa-space-xs) var(--wa-space-s);
      padding: var(--wa-space-xs) 0;
      border-block-end: var(--wa-border-width-s) var(--wa-border-style) var(--wa-color-surface-border);
      min-width: 0;
    }
    .preview {
      flex: none;
      width: 3.5rem;
      height: 3.5rem;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      border-radius: var(--wa-border-radius-m);
      background: var(--wa-color-neutral-fill-quiet);
    }
    .preview img,
    .preview video {
      width: 3.5rem;
      height: 3.5rem;
      object-fit: cover;
    }
    .player {
      flex: 1 1 14rem;
      max-width: 22rem;
    }
    .player audio {
      width: 100%;
    }
    .player video {
      width: 100%;
      max-height: 12rem;
    }
    .meta {
      flex: 1 1 9rem;
      min-width: 0;
      display: flex;
      flex-direction: column;
    }
    .name {
      overflow-wrap: anywhere;
      color: var(--wa-color-text-link);
    }
    .detail {
      font-size: var(--wa-font-size-xs);
      color: var(--wa-color-text-quiet);
    }
    .failed {
      color: var(--wa-color-danger-on-quiet, var(--wa-color-danger-fill-loud));
    }
    a:focus-visible {
      outline: var(--wa-focus-ring);
      outline-offset: var(--wa-focus-ring-offset);
    }
    .row-actions {
      display: flex;
      align-items: center;
      gap: var(--wa-space-2xs);
      flex: none;
    }
    .uploads li {
      border-block-end: 0;
    }
    wa-callout {
      margin-block-end: var(--wa-space-s);
    }
    .dropping {
      outline: 2px dashed var(--wa-color-brand-border-normal);
      outline-offset: 4px;
    }
    wa-skeleton {
      height: 0.8em;
      width: 60%;
      margin-block-end: var(--wa-space-s);
    }
    .refreshing {
      opacity: 0.55;
    }
    input[type='file'] {
      display: none;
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
    return html`<section
      part="attachments"
      aria-label=${this.heading ?? nothing}
      aria-busy=${state.phase === 'loading' || state.refreshing ? 'true' : 'false'}
      @dragover=${(e: DragEvent) => this.#dragOver(e)}
      @dragleave=${(e: DragEvent) => (e.currentTarget as HTMLElement).classList.remove('dropping')}
      @drop=${(e: DragEvent) => this.#drop(e)}
    >
      <header>
        ${this.heading ? html`<h3>${this.heading}</h3>` : html`<span></span>`}
        ${this.canWrite && state.phase === 'ready'
          ? html`<span>
              <input id="pick" type="file" multiple accept=${this.accept ?? nothing} @change=${(e: Event) => this.#picked(e)} />
              <wa-button lang=${lang} size="s" appearance="outlined" @click=${() => this.renderRoot.querySelector<HTMLInputElement>('#pick')?.click()}>${words.add}</wa-button>
            </span>`
          : nothing}
      </header>
      ${state.phase === 'ready' ? this.#ready(state, words, lang) : this.#status(state, words, lang)}
    </section>`;
  }

  #status(state: AttachmentsState, words: AttachmentsLabels, lang: string) {
    if (state.phase === 'forbidden') return html`<wa-callout lang=${lang} variant="warning" size="s" role="status">${words.forbidden}</wa-callout>`;
    if (state.phase === 'error') {
      return html`<wa-callout lang=${lang} variant="danger" size="s" role="alert">
        <strong>${words.couldNotLoad}</strong>
        <wa-button lang=${lang} size="s" appearance="outlined" @click=${() => this.reload()}>${words.tryAgain}</wa-button>
      </wa-callout>`;
    }
    return html`<div role="status"><span class="vh">${words.loading}…</span><wa-skeleton lang=${lang} effect="sheen"></wa-skeleton><wa-skeleton lang=${lang} effect="sheen"></wa-skeleton></div>`;
  }

  #problem(problem: AttachmentsProblem, words: AttachmentsLabels, lang: string) {
    const [variant, said] =
      problem.kind === 'refused' ? (['warning', words.removeRefused] as const) : problem.kind === 'stale' ? (['neutral', words.changedElsewhere] as const) : (['danger', words.somethingWentWrong] as const);
    return html`<wa-callout lang=${lang} variant=${variant} size="s" role="status">${said}</wa-callout>`;
  }

  #ready(state: AttachmentsState, words: AttachmentsLabels, lang: string) {
    return html`
      ${state.problem ? this.#problem(state.problem, words, lang) : nothing}
      ${state.uploads.length
        ? html`<ul class="uploads" aria-label=${this.heading ?? nothing}>${repeat(state.uploads, (u) => u.key, (u) => this.#upload(u, words, lang))}</ul>`
        : nothing}
      ${state.items.length === 0
        ? html`<p class="detail">${words.empty}</p>`
        : html`<ul class=${state.refreshing ? 'refreshing' : ''}>${repeat(state.items, (item) => item.id, (item) => this.#item(item, state, words, lang))}</ul>`}
    `;
  }

  #upload(upload: UploadEntry, words: AttachmentsLabels, lang: string) {
    const said =
      upload.state === 'failed' ? words[REASON_WORD[upload.reason ?? 'failed']] : upload.state === 'queued' ? words.queued : upload.state === 'uploading' ? words.uploading : words.uploaded;
    return html`<li>
      <span class="meta">
        <span>${upload.name}</span>
        <span class=${upload.state === 'failed' ? 'detail failed' : 'detail'} role=${upload.state === 'failed' ? 'alert' : 'status'}>${said as string}</span>
      </span>
      <span class="row-actions">
        ${upload.state === 'failed' && upload.reason !== 'too-large' && upload.reason !== 'type'
          ? html`<wa-button lang=${lang} size="s" appearance="plain" @click=${() => this.#model?.retry(upload.key)}>${words.retry}<span class="vh"> ${upload.name}</span></wa-button>`
          : nothing}
        ${upload.state !== 'uploading'
          ? html`<wa-button lang=${lang} size="s" appearance="plain" @click=${() => this.#model?.dismiss(upload.key)}>${words.dismiss}<span class="vh"> ${upload.name}</span></wa-button>`
          : nothing}
      </span>
    </li>`;
  }

  #item(item: AttachmentItem, state: AttachmentsState, words: AttachmentsLabels, lang: string) {
    const source = this.source!;
    const href = openAddress(source, this.base, item.id);
    const kind = previewOf(item.contentType);
    const busy = state.removing === item.id;
    const preview =
      !href || !kind
        ? nothing
        : kind === 'image'
          ? html`<span class="preview"
              ><img src=${href} width="56" height="56" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"
            /></span>`
          : kind === 'audio'
            ? html`<span class="player"><audio controls preload="none" src=${href} aria-label=${item.filename}></audio></span>`
            : html`<span class="player"><video controls preload="none" src=${href} aria-label=${item.filename}></video></span>`;
    return html`<li>
      ${kind === 'image' ? preview : nothing}
      <span class="meta">
        ${href ? html`<a class="name" href=${href} download title=${words.download(item.filename)}>${item.filename}</a>` : html`<span class="name">${item.filename}</span>`}
        <span class="detail">${formatBytes(item.size, lang)} · ${item.contentType}</span>
      </span>
      ${kind === 'audio' || kind === 'video' ? preview : nothing}
      ${this.canRemove ? html`<span class="row-actions">${this.#removeControl(item, busy, state, words, lang)}</span>` : nothing}
    </li>`;
  }

  #removeControl(item: AttachmentItem, busy: boolean, state: AttachmentsState, words: AttachmentsLabels, lang: string) {
    if (this.confirming === item.id) {
      return html`<span role="alert" class="detail">${words.confirmRemove(item.filename)}</span>
        <wa-button lang=${lang} size="s" variant="danger" appearance="outlined" ?loading=${busy} @click=${() => this.#remove(item.id)}>${words.remove(item.filename)}</wa-button>
        <wa-button lang=${lang} size="s" appearance="plain" @click=${() => (this.confirming = null)}>${words.cancel}</wa-button>`;
    }
    return html`<wa-button lang=${lang} size="s" appearance="plain" variant="danger" ?disabled=${state.removing !== null} @click=${() => (this.confirming = item.id)}
      >${words.remove(item.filename)}</wa-button
    >`;
  }

  async #remove(id: string) {
    this.confirming = null;
    if (await this.#model?.remove(id)) this.dispatchEvent(new CustomEvent('sub-attachment-removed', { detail: { id }, bubbles: true, composed: true }));
  }

  #picked(e: Event) {
    const input = e.target as HTMLInputElement;
    this.#add([...(input.files ?? [])]);
    input.value = '';
  }

  #dragOver(e: DragEvent) {
    if (!this.canWrite || !e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).classList.add('dropping');
  }

  #drop(e: DragEvent) {
    (e.currentTarget as HTMLElement).classList.remove('dropping');
    if (!this.canWrite || !e.dataTransfer?.files.length) return;
    e.preventDefault();
    this.#add([...e.dataTransfer.files]);
  }

  #add(files: File[]) {
    if (!this.canWrite || this.view?.phase !== 'ready' || files.length === 0) return;
    this.#model?.add(files, this.maxBytes === undefined ? {} : { maxBytes: this.maxBytes });
  }
}

if (!customElements.get('sub-attachments')) customElements.define('sub-attachments', SubAttachments);

declare global {
  interface HTMLElementTagNameMap {
    'sub-attachments': SubAttachments;
  }
}
