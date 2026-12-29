import { isSizedByteStream, type ByteStream, type FetchLike } from '@substrat-run/kernel';

/**
 * Scrive, in memory.
 *
 * ## What this is for
 *
 * A connector cannot be exercised end to end without a provider, and a provider
 * account is not always available. This implements the documented endpoints so
 * the seam — credential resolution, egress, health, retry, the document
 * lifecycle — can be tested today.
 *
 * ## What it proves, and what it does not
 *
 * It proves OUR shape works. It cannot prove our reading of Scrive's API is
 * right, because it *is* our reading of Scrive's API: same author, same
 * misunderstandings, in both halves. A green suite here means "ready to check
 * against a testbed account", never "verified".
 *
 * The specific things a mock like this will always get wrong until someone runs
 * the real thing: auth handshakes, exact response shapes, error bodies, rate
 * limits, and every asynchronous timing behaviour that matters.
 *
 * It stays useful afterwards: a real provider will not return 503 on demand, or
 * let you fast-forward two days to a signature.
 */

interface MockDocument {
  id: string;
  status: 'preparation' | 'pending' | 'closed' | 'canceled' | 'timedout' | 'rejected';
  title: string;
  callbackUrl: string | null;
  /** The provider's last-change stamp, moved by `touch`. */
  mtime: string;
  /** In Scrive's trash: gone from the list, and the only state `delete` accepts. */
  trashed?: boolean;
  /**
   * What `files/main` answers instead of the stand-in PDF, when a test set one (#2552): the length
   * the response declares (null for none), and how many bytes its body really carries. The body is
   * a stream of zeros that is produced only as it is read, so a test can see how much was.
   */
  sealed?: { declared: number | null; actual: number; encoded: boolean };
  /**
   * The uploaded file as the multipart envelope declared it: the filename from the
   * `content-disposition`, and the payload's own length — NOT the envelope's.
   *
   * Both matter since #711. The connector now sends either the vertical's rendered
   * document or its own attestation sheet, and "which one went out" is exactly the
   * question a test has to be able to ask; an envelope length shared by both, or a
   * hardcoded filename, cannot answer it.
   */
  file: { name: string; bytes: number } | null;
  parties: {
    id: string;
    /** Null when the party carries no name field at all. */
    name: string | null;
    signTime: string | null;
    auth: string;
    /** Whether `update` carried a `personal_number` field — value irrelevant (#687). */
    hasPersonalNumber: boolean;
    /** The `email` field's value, or null when the party carried none. */
    email: string | null;
    /** The sending account. Scrive rewrites this party to the account holder (#852). */
    isAuthor: boolean;
    /** An author that does not sign is a `viewer`; every named party signs. */
    isSignatory: boolean;
    /** The `sign_order` the party was sent with; null when none was (#4703). */
    signOrder: number | null;
  }[];
}

export interface ScriveMockOptions {
  /** Reject every call with this HTTP status — the failure path on demand. */
  failWith?: number;
  /**
   * Validate `start`'s DELIVERY rule as the real testbed does: a party who must
   * be INVITED and carries no `email` field cannot be reached, and `start`
   * answers 409 `invalid_invitation_delivery_info` (probed live, #687).
   *
   * The author is exempt — it is the sending account, and Scrive never invites
   * it. That exemption is the whole shape of the bug: because this connector
   * sends no address on any party, a set with a real counterparty is refused
   * loudly, while a set whose only party is the author STARTS and delivers to
   * nobody. Production reached the second case without anyone choosing it.
   *
   * Default OFF: no party this connector builds carries an address, so enforcing
   * the rule by default would fail every dispatch test with a gap none of them is
   * about. `test/dispatch.test.ts` turns it on for the two tests that state the
   * gap — the refusal AND the control case that starts. When a party can carry a
   * contact (#687 item 1), this option should become the behaviour and disappear.
   */
  strictDelivery?: boolean;
  /**
   * Fired when a signing event lands on a document that has an
   * `api_callback_url` — the provider-side POST the real Scrive makes on status
   * changes. The mock only reports WHERE (the capability URL the connector set)
   * and what document, never a trustworthy body, matching the real callback's
   * standing as a hint. Errors are swallowed, as a provider's delivery failures
   * would be — the poll floor is what covers a lost callback.
   */
  onCallback?: (cb: { url: string; documentId: string; status: string }) => void | Promise<void>;
}

// URL and TextEncoder are web-standard everywhere this runs; declared locally so
// the connector pulls in no platform typings, exactly as the kernel does.
declare const URL: new (input: string) => { pathname: string };
declare const TextEncoder: new () => { encode(input: string): Uint8Array };
declare const ReadableStream: new <T>(
  source: { pull(controller: { enqueue(chunk: T): void; close(): void }): void; cancel?(reason?: unknown): void },
  strategy?: { highWaterMark?: number },
) => { getReader(): { read(): Promise<{ done: boolean; value?: T }>; cancel(reason?: unknown): Promise<void>; releaseLock(): void } };

export class ScriveMock {
  readonly documents = new Map<string, MockDocument>();
  private seq = 0;
  private partySeq = 0;
  private touches = 0;
  failWith: number | undefined;
  /** Reject one action (`setfile`, `update`, `start`, `trash`, `delete`, `cancel`, `remind`) with this status — one step failing on demand. */
  readonly failOn: Partial<Record<string, number>> = {};
  /** The documents a reminder was queued for (#5268), one entry per accepted `remind` call. */
  readonly reminded: string[] = [];
  /** Runs inside a `remind` call before Scrive answers it: a test's way of making something else write while the call is in flight. */
  onRemind: ((documentId: string) => Promise<void>) | undefined;
  private readonly onCallback: ScriveMockOptions['onCallback'];
  private readonly strictDelivery: boolean;

  /**
   * Who this mock's credential belongs to — the identity Scrive stamps onto the
   * author party regardless of what the caller sent (#852). Matches the values
   * `/getprofile` answers, because at the provider they are the same account.
   */
  readonly accountHolder = { name: 'Mock Operator', email: 'mock@substrat.test' };

  constructor(options: ScriveMockOptions = {}) {
    this.failWith = options.failWith;
    this.onCallback = options.onCallback;
    this.strictDelivery = options.strictDelivery ?? false;
  }

  /** Simulate a party completing BankID. The provider-side event we cannot cause for real. */
  sign(documentId: string, partyIndex: number, at: string): void {
    const doc = this.mustGet(documentId);
    const party = doc.parties[partyIndex];
    if (!party) throw new Error(`mock: no party ${partyIndex} on ${documentId}`);
    party.signTime = at;
    // Scrive closes a document when every SIGNATORY has signed. A viewer never
    // signs, so counting it would leave every document that carries one open
    // forever — which is what happened here the moment the author stopped being a
    // signatory (#852). The same rule engine-protocol applies to its own request
    // set, arrived at independently.
    if (doc.parties.every((p) => !p.isSignatory || p.signTime)) doc.status = 'closed';
    this.fireCallback(doc);
  }

  /** Move the document's `mtime`, as any change at the provider does. */
  touch(documentId: string): void {
    const doc = this.mustGet(documentId);
    this.touches += 1;
    doc.mtime = `2026-08-01T10:${String(this.touches % 60).padStart(2, '0')}:00Z`;
  }

  /**
   * Make `files/main` answer a file of `actual` bytes that declares `declared` as its
   * `Content-Length` (null: no header) — a size a test chooses without allocating it. `encoded`
   * adds a `Content-Encoding`, for which the header counts wire bytes, not the file's.
   */
  setSealedFile(documentId: string, sealed: { declared: number | null; actual: number; encoded?: boolean }): void {
    this.mustGet(documentId).sealed = { encoded: false, ...sealed };
  }

  /** Bytes of a sealed body the mock has produced for a reader, per document id. */
  readonly sealedBytesServed = new Map<string, number>();

  /** Documents whose sealed body a reader cancelled before its end. */
  readonly sealedCancelled = new Set<string>();

  /**
   * `setfile` requests whose streamed body errored before it ended (#2514): the bytes that arrived,
   * and whether the closing boundary was among them. No file is set for any of them.
   */
  readonly setfileAborted: { documentId: string; bytes: number; closed: boolean }[] = [];

  /**
   * Reorder the party list: `order[i]` is the old index now at position i. Each party
   * keeps its id, so this is how a test proves attribution follows the id and that a
   * dispatch without ids is not pinned by a position that no longer means anything.
   */
  reorderParties(documentId: string, order: number[]): void {
    const doc = this.mustGet(documentId);
    doc.parties = order.map((i) => {
      const party = doc.parties[i];
      if (!party) throw new Error(`mock: no party ${i} on ${documentId}`);
      return party;
    });
  }

  /** A fresh party id, never derived from a document or a slot. */
  private nextPartyId(): string {
    this.partySeq += 1;
    return `9${String(this.partySeq).padStart(8, '0')}`;
  }

  /**
   * Edit a party the way a person can at Scrive (#1927): the sender correcting a
   * pending party's name or address, or a signatory filling in their own. The
   * party keeps its `id` — the one thing about it that does not move.
   * `name: null` drops the name field altogether.
   */
  editParty(documentId: string, partyIndex: number, edit: { name?: string | null; email?: string }): void {
    const party = this.mustGet(documentId).parties[partyIndex];
    if (!party) throw new Error(`mock: no party ${partyIndex} on ${documentId}`);
    if (edit.name !== undefined) party.name = edit.name;
    if (edit.email !== undefined) party.email = edit.email;
  }

  decline(documentId: string): void {
    const doc = this.mustGet(documentId);
    doc.status = 'rejected';
    this.fireCallback(doc);
  }

  /** The provider-side POST on a signing event — fire and forget, like the real one. */
  private fireCallback(doc: MockDocument): void {
    if (!doc.callbackUrl || !this.onCallback) return;
    void Promise.resolve(
      this.onCallback({ url: doc.callbackUrl, documentId: doc.id, status: doc.status }),
    ).catch(() => {});
  }

  private mustGet(id: string): MockDocument {
    const doc = this.documents.get(id);
    if (!doc) throw new Error(`mock: unknown document ${id}`);
    return doc;
  }

  private wire(doc: MockDocument) {
    return {
      id: doc.id,
      status: doc.status,
      title: doc.title,
      mtime: doc.mtime,
      parties: doc.parties.map((p) => ({
        id: p.id,
        is_author: p.isAuthor,
        is_signatory: p.isSignatory,
        sign_time: p.signTime,
        fields: [
          ...(p.name !== null ? [{ type: 'name', value: p.name }] : []),
          ...(p.email !== null ? [{ type: 'email', value: p.email }] : []),
        ],
      })),
    };
  }

  /** The `fetch` to hand a host. */
  get fetch(): FetchLike {
    return (url, init) => {
      const respond = (status: number, body: unknown) =>
        Promise.resolve({
          ok: status >= 200 && status < 300,
          status,
          text: () => Promise.resolve(JSON.stringify(body)),
          json: () => Promise.resolve(body),
          arrayBuffer: () =>
            Promise.resolve(new TextEncoder().encode(JSON.stringify(body)).buffer as ArrayBuffer),
        });
      const respondSealed = (id: string, sealed: NonNullable<MockDocument['sealed']>) => {
        const CHUNK = 1024 * 1024;
        let at = 0;
        const body = new ReadableStream<Uint8Array>(
          {
            pull: (controller) => {
              if (at >= sealed.actual) return controller.close();
              const n = Math.min(CHUNK, sealed.actual - at);
              at += n;
              this.sealedBytesServed.set(id, (this.sealedBytesServed.get(id) ?? 0) + n);
              controller.enqueue(new Uint8Array(n));
            },
            cancel: () => {
              this.sealedCancelled.add(id);
            },
          },
          { highWaterMark: 0 },
        );
        const headers = new Map<string, string>();
        if (sealed.declared !== null) headers.set('content-length', String(sealed.declared));
        if (sealed.encoded) headers.set('content-encoding', 'gzip');
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () => Promise.resolve(''),
          json: () => Promise.reject(new Error('mock: binary body is not JSON')),
          arrayBuffer: async () => {
            const out = new Uint8Array(sealed.actual);
            this.sealedBytesServed.set(id, (this.sealedBytesServed.get(id) ?? 0) + sealed.actual);
            return out.buffer as ArrayBuffer;
          },
          body,
          headers: { get: (name: string) => headers.get(name.toLowerCase()) ?? null },
        });
      };
      const respondBytes = (bytes: Uint8Array) =>
        Promise.resolve({
          ok: true,
          status: 200,
          text: () => Promise.resolve(''),
          json: () => Promise.reject(new Error('mock: binary body is not JSON')),
          arrayBuffer: () => Promise.resolve(bytes.buffer.slice(0) as ArrayBuffer),
        });

      if (this.failWith) return respond(this.failWith, { error_message: 'mock failure' });
      // OAuth1 PLAINTEXT, matching the real testbed: the connector sends an
      // `authorization` header starting `oauth_signature_method="PLAINTEXT"`.
      // A `Bearer` header (the old, wrong scheme) must NOT authenticate here, or
      // the mock would keep passing a shape the real API rejects.
      const auth = init?.headers?.authorization ?? init?.headers?.Authorization ?? '';
      if (!auth.includes('oauth_signature_method="PLAINTEXT"')) {
        return respond(401, { error_message: 'No valid access credentials were provided.' });
      }

      const path = new URL(url).pathname;

      // The probe's read (#605). Shaped after the real testbed response, down to the
      // company object `externalAccountRef` is drawn from — the fields the connector
      // parses and nothing else, because a mock that invents fields teaches nothing.
      if (path === '/api/v2/getprofile') {
        return respond(200, {
          id: '211338',
          fstname: 'Mock',
          sndname: 'Operator',
          email: 'mock@substrat.test',
          role: 'role_account_owner',
          company: { companyid: '30338661', companyname: 'Mock Company' },
        });
      }

      // The account's documents, newest first — the live half of the activity view.
      if (path === '/api/v2/documents/list') {
        const documents = [...this.documents.values()].filter((d) => !d.trashed).reverse().map((d) => ({
          id: d.id,
          title: d.title,
          status: d.status,
          ctime: '2026-08-01T10:00:00Z',
          mtime: '2026-08-01T10:05:00Z',
        }));
        return respond(200, { total_matching: documents.length, documents });
      }

      if (path === '/api/v2/documents/new') {
        this.seq += 1;
        const doc: MockDocument = {
          id: `doc-${this.seq}`,
          status: 'preparation',
          title: '',
          callbackUrl: null,
          mtime: '2026-08-01T10:00:00Z',
          file: null,
          parties: [],
        };
        this.documents.set(doc.id, doc);
        return respond(200, this.wire(doc));
      }

      const main = /^\/api\/v2\/documents\/([^/]+)\/files\/main$/.exec(path);
      if (main) {
        const doc = this.documents.get(main[1]!);
        if (!doc) return respond(404, { error_message: `mock: unknown document ${main[1]}` });
        // Scrive holds no sealed file until a document has one; refuse the fetch
        // the same way, so a caller that pulls before the file exists fails here.
        if (!doc.file) return respond(409, { error_message: 'mock: document has no file' });
        // The bytes carry the id and status so a test can prove it pulled THIS
        // document's sealed copy — the real API returns the signed PDF.
        if (doc.sealed) return respondSealed(doc.id, doc.sealed);
        return respondBytes(new TextEncoder().encode(`%PDF sealed ${doc.id} ${doc.status}`));
      }

      const m = /^\/api\/v2\/documents\/([^/]+)\/(setfile|update|start|get|trash|delete|cancel|remind)$/.exec(path);
      if (!m) return respond(404, { error: `mock: no route for ${path}` });
      const [, id, action] = m;
      const doc = this.documents.get(id!);
      if (!doc) return respond(404, { error: `mock: unknown document ${id}` });

      const failure = this.failOn[action!];
      if (failure) return respond(failure, { error_message: `mock: ${action} failed` });

      if (action === 'trash') {
        doc.trashed = true;
        return respond(200, this.wire(doc));
      }
      if (action === 'remind') {
        // Scrive's documented rule (#5268): "all signatories that have not yet signed", queued with a 202,
        // and a 409 unless the document is pending. It takes no signatory.
        return (this.onRemind?.(doc.id) ?? Promise.resolve()).then(() => {
          if (doc.status !== 'pending') {
            return respond(409, { error_message: `mock: document is ${doc.status}, not pending`, error_type: 'document_state_error', http_code: 409 });
          }
          this.reminded.push(doc.id);
          return respond(202, {});
        });
      }
      if (action === 'cancel') {
        // Scrive's documented rule (#3127): only a PENDING document can be cancelled, and
        // anything else answers 409. A cancelled document can no longer be signed.
        if (doc.status !== 'pending') {
          return respond(409, {
            error_message: `mock: document is ${doc.status}, not pending`,
            error_type: 'document_state_error',
            http_code: 409,
          });
        }
        doc.status = 'canceled';
        this.fireCallback(doc);
        return respond(200, this.wire(doc));
      }
      if (action === 'delete') {
        // Only a trashed document can be deleted — the order the connector discards a draft in.
        if (!doc.trashed) return respond(409, { error_message: 'mock: delete needs a trashed document' });
        this.documents.delete(doc.id);
        return respond(200, {});
      }
      if (action === 'setfile') {
        // The real body is multipart/form-data bytes (a Uint8Array), not a string.
        // Unwrap the envelope rather than measuring it: the filename and the
        // payload's own length are what a caller can assert something about.
        const body: unknown = init?.body;
        // A sized stream as the connector hands it, or the runtime stream a host converts it to.
        const stream = isSizedByteStream(body)
          ? body.stream
          : typeof (body as ByteStream | undefined)?.getReader === 'function'
            ? (body as ByteStream)
            : undefined;
        if (!stream) {
          doc.file = parseMultipartFile(body);
          return respond(200, this.wire(doc));
        }
        // A streamed body (#2514) is read as a server reads it. One that errors part-way
        // is an aborted request: no file is set, and what arrived is recorded.
        const boundary = /boundary=(\S+)/.exec(init?.headers?.['content-type'] ?? '')?.[1] ?? '';
        return readAll(stream).then(
          (bytes) => {
            doc.file = parseMultipartFile(bytes);
            return respond(200, this.wire(doc));
          },
          (failure: BodyFailed) => {
            this.setfileAborted.push({
              documentId: doc.id,
              bytes: failure.received.byteLength,
              closed: latin1(failure.received).includes(`--${boundary}--`),
            });
            throw new TypeError('mock: the request body failed before it ended', { cause: failure.error });
          },
        );
      }
      if (action === 'update') {
        // The real API takes `document=<url-encoded JSON>` as a form field, not a
        // JSON request body — the mock parses it the same way so the connector's
        // encoding is under test.
        const raw = typeof init?.body === 'string' ? init.body : '';
        const encoded = /(?:^|&)document=([^&]*)/.exec(raw)?.[1] ?? '';
        const patch = JSON.parse(decodeURIComponent(encoded) || '{}') as {
          title?: string;
          api_callback_url?: string;
          tags?: { name: string; value: string }[];
          parties?: {
            is_author?: boolean;
            is_signatory?: boolean;
            sign_order?: number;
            authentication_method_to_sign: string;
            fields: { type: string; value: unknown }[];
          }[];
        };
        if (patch.title) doc.title = patch.title;
        if (patch.api_callback_url) doc.callbackUrl = patch.api_callback_url;
        if (patch.parties) {
          const authors = patch.parties.filter((p) => p.is_author).length;
          if (authors !== 1) {
            // Scrive requires exactly one author across the party set. The mock
            // enforces it so a regression in the connector's party mapping fails
            // here rather than silently against the real API.
            return respond(400, { error_message: `exactly one author required, got ${authors}` });
          }
          doc.parties = patch.parties.map((p) => {
            const email = p.fields.find((f) => f.type === 'email')?.value;
            const isAuthor = p.is_author === true;
            // THE AUTHOR IS THE ACCOUNT, whatever the caller sent (#852).
            //
            // Measured against `api-testbed.scrive.com`, not assumed: a party sent
            // as `Not The Account Holder <someone.else@example.com>` with
            // `is_author: true` comes back carrying the ACCOUNT HOLDER's name and
            // address, silently and with no error. The mock modelled the caller's
            // values instead, which is why every test agreed with a connector that
            // was, in production, putting the Scrive account owner's signature
            // where the vertical had named someone else.
            //
            // A named signatory at the same address is NOT folded into the author —
            // also verified — so this substitution is deliberately limited to the
            // author party.
            return {
              // Unique across documents and unrelated to the slot, like Scrive's own —
              // a test that pinned the wrong document's ids, or pinned by position
              // after a reorder, must not match by coincidence.
              id: this.nextPartyId(),
              name: isAuthor
                ? this.accountHolder.name
                : String(p.fields.find((f) => f.type === 'name')?.value ?? ''),
              signTime: null,
              auth: p.authentication_method_to_sign,
              // Presence, not value — that is exactly the rule `start` applies.
              hasPersonalNumber: p.fields.some((f) => f.type === 'personal_number'),
              email: isAuthor ? this.accountHolder.email : email === undefined ? null : String(email),
              isAuthor,
              isSignatory: p.is_signatory !== false,
              signOrder: p.sign_order ?? null,
            };
          });
        }
        return respond(200, this.wire(doc));
      }
      if (action === 'start') {
        if (!doc.file) {
          // The constraint that forced the whole PDF question: Scrive signs a
          // file, and refuses to start without one.
          return respond(409, { error: 'mock: cannot start a document with no file' });
        }
        if (doc.parties.length === 0) return respond(409, { error: 'mock: no parties' });

        // The two `start` rules probed against the real testbed (#687). Scrive
        // answers with a LIST of errors and a leading `error_message`; the shape is
        // reproduced because the connector's readable-failure path (#618) shows
        // that text to an operator verbatim.
        const errors: { type: string; details: Record<string, unknown> }[] = [];
        doc.parties.forEach((p, i) => {
          // BankID-to-sign needs the FIELD; an empty value satisfies it, and the
          // signatory fills it in at signing time.
          if (p.auth === 'se_bankid' && !p.hasPersonalNumber) {
            errors.push({
              type: 'invalid_authentication_to_sign_info',
              details: { field: { type: 'personal_number' }, participant: i + 1 },
            });
          }
          // The author is the sending account: Scrive has nobody to invite it TO,
          // so it needs no address and this rule does not reach it. Production
          // proved the exemption the hard way — a document whose only party was
          // the author STARTED, reported itself sent, and invited nobody
          // (#687 comment; Scrive doc 9222115557586247373). Applying the rule to
          // every party would make the mock refuse the one case that must not be
          // refused, and hide the case that actually hurts.
          if (this.strictDelivery && !p.isAuthor && !p.email) {
            errors.push({
              type: 'invalid_invitation_delivery_info',
              details: { field: { type: 'email' }, participant: i + 1 },
            });
          }
        });
        if (errors.length > 0) {
          const explain = (e: (typeof errors)[number]) =>
            e.type === 'invalid_authentication_to_sign_info'
              ? `Authentication to sign for participant #${String(e.details.participant)} requires valid personal number field.`
              : `Invitation delivery for participant #${String(e.details.participant)} requires valid email field.`;
          return respond(409, {
            error_details: { document_id: doc.id, errors, explanations: errors.map(explain) },
            error_message: explain(errors[0]!),
            error_type: 'document_state_error',
            http_code: 409,
          });
        }

        doc.status = 'pending';
        return respond(200, this.wire(doc));
      }
      return respond(200, this.wire(doc));
    };
  }
}

/** A request body that errored: why, and the bytes that had arrived. */
class BodyFailed {
  constructor(
    readonly error: unknown,
    readonly received: Uint8Array,
  ) {}
}

/** A stream's bytes, whole; on an error, a {@link BodyFailed}. */
async function readAll(stream: ByteStream): Promise<Uint8Array> {
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  const joined = () => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.byteLength;
    }
    return out;
  };
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) return joined();
      if (next.value) parts.push(next.value);
    }
  } catch (error) {
    throw new BodyFailed(error, joined());
  }
}

/** Latin-1, so every byte is one code unit and offsets stay byte-accurate. */
function latin1(bytes: Uint8Array): string {
  let text = '';
  for (const b of bytes) text += String.fromCharCode(b);
  return text;
}

/**
 * Pull the filename and the file's OWN byte length out of a one-file
 * `multipart/form-data` body — the shape `ScriveApi.setFile` builds.
 *
 * The mock used to record the whole envelope's length under a hardcoded name, which
 * was enough while every document was the same generated sheet. Since #711 a
 * document is either the vertical's own file or the connector's fallback, and
 * telling the two apart is the point — so the mock unwraps what the real API would.
 *
 * Deliberately lenient: a body it cannot parse still records SOMETHING (the raw
 * length, under an empty name) rather than throwing. A mock that fails a test by
 * refusing to parse teaches nothing about the connector.
 */
function parseMultipartFile(body: unknown): { name: string; bytes: number } {
  if (typeof body === 'string') return { name: '', bytes: body.length };
  if (!(body instanceof Uint8Array)) return { name: '', bytes: 0 };
  // Latin-1, so every byte round-trips as exactly one code unit and the offsets
  // below stay index-accurate on a payload that is not valid UTF-8 — which a real
  // PDF never is.
  let text = '';
  for (const b of body) text += String.fromCharCode(b);
  const head = /^--(\S+)\r\n(?:[^\r\n]*\r\n)*?\r\n/.exec(text);
  const name = /filename="([^"]*)"/.exec(text)?.[1] ?? '';
  if (!head) return { name, bytes: body.length };
  const start = head[0].length;
  const end = text.lastIndexOf(`\r\n--${head[1]!}--`);
  return { name, bytes: (end === -1 ? body.length : end) - start };
}
