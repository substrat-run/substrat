/**
 * The subject access package (GDPR Art. 15, D-74, `docs/rfc/subject-access.md` §3.3–§3.4), assembled
 * from the pages `readSubject` returns, and the receipt the admin log keeps of it.
 *
 * Pure: no admin, no network. The route reads the pages, hands them here, records the receipt and
 * returns the package with its HTML page.
 *
 * **Other people in the subject's rows (Art. 15(4)).** A matched row's subject columns that hold a
 * different id, and every event actor who is not the subject, are replaced by the pseudonymizer the
 * masked exports use, with a fresh salt per package, so the same colleague reads as the same token
 * across rows and events. The kind of actor stays visible. Event payloads and erasable fields are
 * returned as recorded: they are the subject's, and the controller reviews the package before
 * anything reaches the person. One exception: a file event names the people who uploaded, minted or
 * revoked (`attachment.createdBy`, `mintedBy`, `revokedBy`), and a colleague named there is masked
 * with the same token as their actor, or the payload would give back the id the envelope masks.
 *
 * **Files on a record not matched to the subject.** A file event that names the subject on a record
 * not matched to them (another person's, or one whose row is gone or that has no single-column key)
 * reaches the package as the read gives it: their act, the file's facts and the record's type,
 * never its id. Its file name is marked `review: 'file-name'`, for the controller to judge before the
 * package is handed over (Art. 15(4)).
 *
 * **What the walks did not search.** The file walks read every file event of the scope, and a request
 * reads them only up to its limit on walk pages. When that limit stops it, the package is still
 * returned, and it says which walk stopped, at which record type or event type and time
 * (`notSearched`), in the package, its HTML page and the receipt.
 */
import {
  mergeUndeclaredTables,
  type AccessKept,
  type Actor,
  type SubjectAccessReceipt,
  type SubjectEvent,
  type SubjectFileEvent,
  type SubjectNotSearched,
  type SubjectReadPage,
  type SubjectRecords,
  type SubjectRun,
  type SubjectStoredRequest,
  type SubjectRequestHeld,
  type SubjectRunHeld,
  type UnreachedEntity,
} from '@substrat-run/contracts';
import { FILE_EVENT_TYPES } from '@substrat-run/kernel';
import { createPseudonymizer, type Pseudonymizer } from './pseudonymize.js';

export const SUBJECT_ACCESS_KIND = 'substrat.subject-access/v1';

/** The limits every package states (§5), so the controller reads the gaps in the package. */
export const SUBJECT_ACCESS_LIMITS = [
  'attachments',
  'free-text',
  'unclassified-events',
  'events-without-subject',
  // A run with neither a declared subject nor a person as its starter is found by nobody's read.
  'runs-without-subject',
  // A stored request (a mail, a connect link) whose payload names no subjectId names nobody.
  'requests-without-subject',
  'request-logs',
] as const;

/**
 * The handling note at the top of every package and its page, for the person who assembles it. The
 * package shows the app's own text as stored (event payloads, record rows, run output), and the
 * platform cannot tell a sign-in link or a code in free text, so the rule is said once, here, and the
 * entries it applies to most are marked `review`.
 */
export const SUBJECT_ACCESS_HANDLING =
  'Before handing this over, read every entry marked for review, and remove any link, code or token that signs someone in or acts for them, and any data about other people. Events and record rows are shown as stored, so the same holds for them.';

/** Where copies of a scope's data live, and for how long: listed, never read (§3.2). */
export const SUBJECT_ACCESS_STORAGE = [
  {
    copy: 'point-in-time recovery',
    retention: 'about 30 days, rolling',
  },
  {
    copy: 'backup',
    retention: 'kept until the scope is deleted; event payloads about a person are sealed under their own key',
  },
  {
    copy: 'lake',
    retention: 'event history shipped for analysis; payloads sealed under the subject\'s key are reached by erasure, rows shipped before sealing are not (kernel-design.md §13.1, limit 6)',
  },
] as const;

/** An actor as the package names it: what kind it was, and who only when it is the subject. */
export interface PackageActor {
  kind: 'subject' | 'person' | 'system' | 'connector' | 'capability' | 'app';
  ref?: string;
}

export interface PackageEvent {
  id: string;
  type: string;
  occurredAt: string;
  operation: string | null;
  entity: { entityType: string; entityId: string };
  actor: PackageActor;
  piiClass: string;
  payload: unknown;
  erased: boolean;
}

/**
 * A file event that is the subject's and not keyed to them: on their record (`record`, read whole and
 * masked as an event is), or naming them on another's (`named`, as the read gives it).
 */
export type PackageFileEvent =
  | (PackageEvent & { via: 'record'; review?: 'file-name' })
  | Extract<SubjectFileEvent, { via: 'named' }>;

/** A run the person is in; on a `subject` entry, its end event masked as an event is. */
export type PackageRun =
  | (Omit<Extract<SubjectRun, { via: 'subject' }>, 'ended'> & { ended?: PackageEvent })
  | Extract<SubjectRun, { via: 'started' }>;

export interface PackageRecords {
  module: string;
  entityType: string;
  mode: 'blank' | 'delete';
  rows: Record<string, unknown>[];
  maskedColumns: string[];
  /**
   * How the entity's rows were paged (#3303). `offset`: the vertical's manifest carries no primary
   * key for the entity (or its kernel predates paging by one), so a write to the scope while the
   * package was read may have repeated or skipped one of its rows.
   */
  paging: 'key' | 'offset';
}

export interface SubjectAccessPackage {
  kind: typeof SUBJECT_ACCESS_KIND;
  subjectId: string;
  tenantId: string;
  scopeId: string;
  jurisdiction: string;
  vertical: { slug: string | null; versionId: string | null };
  generatedAt: string;
  reference: string;
  /** `SUBJECT_ACCESS_HANDLING`: what the person assembling the package does before handing it over. */
  handling: typeof SUBJECT_ACCESS_HANDLING;
  events: PackageEvent[];
  records: PackageRecords[];
  fileEvents: PackageFileEvent[];
  runs: PackageRun[];
  /** The stored requests about the person, as the read decided them: nothing that signs in or acts for anyone. */
  requests: SubjectStoredRequest[];
  bindings: never[];
  stores: never[];
  categories: { entities: { entityType: string; fields: string[] }[]; events: string[] };
  storage: typeof SUBJECT_ACCESS_STORAGE;
  recipients: { status: 'not-available'; reason: string };
  unreached: { entities: UnreachedEntity[]; limits: typeof SUBJECT_ACCESS_LIMITS; /** Modules that do not say which of their records are a person's. */ undeclared?: string[] } & Pick<SubjectAccessReceipt, 'undeclaredTables' | 'undeclaredTablesPartly' | 'kept'>;
  /**
   * What the file walks did not search, in words: the person's record types with no single-column key,
   * and where the walks stopped when the request's limit on walk pages was reached. Absent: nothing.
   */
  notSearched?: (SubjectNotSearched & { text: string })[];
}

export interface SubjectAccessInput {
  tenantId: string;
  scopeId: string;
  subjectId: string;
  jurisdiction: string;
  vertical: { slug: string | null; versionId: string | null };
  generatedAt: string;
  reference: string;
  pages: readonly SubjectReadPage[];
  /** Where the walks stopped, when the route stopped them at its limit (`notSearchedOf` the last page). */
  notSearched?: readonly SubjectNotSearched[];
  /** One per package, so tokens do not join across packages. */
  salt: string;
}

/**
 * A subject column's value as an id, or null when it holds none. Not only strings: the match compares
 * the column with the id as text, so a column of any affinity can match, and another person's id
 * stored as a number must be masked as surely as one stored as text.
 */
const idIn = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

/**
 * What any page says is kept: each version's table and reason stands. An entity one place read is in the copy, so it is
 * `read` on every line, whatever another place could not look for.
 */
function keptOfPages(pages: readonly SubjectReadPage[]): AccessKept[] {
  const all = pages.flatMap((page) => page.kept ?? []);
  const entity = (e: AccessKept) => JSON.stringify([e.module, e.entityType]);
  const read = new Set(all.filter((e) => e.read).map(entity));
  return [...new Map(all.map((e) => [JSON.stringify([e.module, e.entityType, e.table, e.reason]), { ...e, read: read.has(entity(e)) }])).values()];
}

/** Fold the pages: events in order, each entity's rows concatenated under its first listing. */
function fold(pages: readonly SubjectReadPage[]) {
  const kept = keptOfPages(pages);
  const events: SubjectEvent[] = [];
  const fileEvents: SubjectFileEvent[] = [];
  const runs: SubjectRun[] = [];
  const requests: SubjectStoredRequest[] = [];
  const records = new Map<string, SubjectRecords>();
  for (const page of pages) {
    events.push(...page.events);
    fileEvents.push(...(page.fileEvents ?? []));
    runs.push(...(page.runs ?? []));
    requests.push(...(page.requests ?? []));
    for (const r of page.records) {
      const key = JSON.stringify([r.module, r.entityType]);
      const held = records.get(key);
      if (held) held.rows.push(...r.rows);
      else records.set(key, { ...r, rows: [...r.rows] });
    }
  }
  const first = pages[0];
  return {
    events,
    fileEvents,
    runs,
    requests,
    records: [...records.values()],
    unreachedEntities: first?.unreachedEntities ?? [],
    hookEntities: first?.hookEntities ?? [],
    undeclared: [...new Set(pages.flatMap((page) => page.undeclared ?? []))],
    tables: {
      ...mergeUndeclaredTables(pages),
      ...(kept.length > 0 ? { kept } : {}),
    },
  };
}

function actorOf(actor: Actor, subjectId: string, mask: Pseudonymizer): PackageActor {
  if (typeof actor === 'string') {
    return actor === subjectId ? { kind: 'subject', ref: subjectId } : { kind: 'person', ref: mask.valueFor('external_id', actor) };
  }
  if ('system' in actor) return { kind: 'system' };
  if ('connection' in actor) return { kind: 'connector' };
  if ('capability' in actor) return { kind: 'capability' };
  return { kind: 'app' };
}

const FILE_TYPES = new Set<string>(FILE_EVENT_TYPES);

/**
 * What the walks had not searched when a read stopped after `page`: the walk still open on it, at the
 * type (and time) it reached, and, when that was the walk over the person's records, the whole walk
 * over the file events that name them. Empty when the page's walks ran to the end.
 */
export function notSearchedOf(page: SubjectReadPage): SubjectNotSearched[] {
  const scans = page.scans ?? [];
  // The walks in the order the read takes them, each as it reads when not begun.
  const walks: SubjectNotSearched[] = [
    { source: 'record-files' },
    { source: 'named-files', reached: FILE_EVENT_TYPES[0]! },
    { source: 'runs' },
    { source: 'requests' },
  ];
  const open = scans.find((s) => !s.done);
  if (open) {
    const at = { source: open.source, ...(open.reached ? { reached: open.reached } : {}), ...(open.reachedAt ? { reachedAt: open.reachedAt } : {}) };
    return [at, ...walks.slice(walks.findIndex((w) => w.source === open.source) + 1)];
  }
  if (!page.nextCursor) return [];
  // Every walk on the page ran to its end and the read goes on: what is left is the walks not begun.
  const last = Math.max(-1, ...scans.map((s) => walks.findIndex((w) => w.source === s.source)));
  return walks.slice(last + 1);
}

/** The subject's record types whose file events no walk read, from every page's scans: no single-column key. */
function unkeyedOf(pages: readonly SubjectReadPage[]): SubjectNotSearched[] {
  const types = new Set(pages.flatMap((p) => (p.scans ?? []).flatMap((s) => s.unkeyed ?? [])));
  return [...types].map((reached) => ({ source: 'record-files', reached, unkeyed: true }));
}

/** One stop as the package says it to the person and the controller. */
function notSearchedText(n: SubjectNotSearched): string {
  if (n.unkeyed) {
    return `File events on your records of type ${n.reached} were not read: that type has no single-column key to match them by.`;
  }
  if (n.source === 'requests') {
    return n.reachedAt
      ? `Stored requests (mail and connect links) made after ${n.reachedAt} were not searched for requests about you.`
      : 'Stored requests (mail and connect links) were not searched for requests about you.';
  }
  if (n.source === 'runs') {
    return n.reachedAt
      ? `Runs of the app's jobs and processes started after ${n.reachedAt} were not searched for runs about you.`
      : "Runs of the app's jobs and processes were not searched for runs about you.";
  }
  if (n.source === 'record-files') {
    return n.reached
      ? `File events on your records were not searched from the records of type ${n.reached} on.`
      : 'File events on your records were not searched.';
  }
  const from = n.reached ? FILE_EVENT_TYPES.indexOf(n.reached as (typeof FILE_EVENT_TYPES)[number]) : 0;
  const first = FILE_EVENT_TYPES[Math.max(from, 0)]!;
  const rest = FILE_EVENT_TYPES.slice(Math.max(from, 0) + 1);
  const head = n.reachedAt ? `${first} events recorded after ${n.reachedAt}` : `${first} events`;
  return (
    `File events that name you on a record not matched to you were not searched: ${head}` +
    (rest.length ? `, and all ${rest.join(', ')} events.` : '.')
  );
}

/**
 * The people a file event's payload names, where it names them: the file's uploader, a link's minter
 * and revoker. A person's id is a bare string; a module's upload records `{"system": …}` as text, which
 * names no person and is left alone.
 */
function filePeopleOf(type: string, payload: unknown): { at: Record<string, unknown>; key: string; id: string }[] {
  if (!FILE_TYPES.has(type) || payload === null || typeof payload !== 'object') return [];
  const p = payload as Record<string, unknown>;
  const places: [Record<string, unknown> | undefined, string][] = [
    [p['attachment'] as Record<string, unknown> | undefined, 'createdBy'],
    [p, 'mintedBy'],
    [p, 'revokedBy'],
  ];
  return places.flatMap(([at, key]) => {
    const id = at?.[key];
    return at && typeof id === 'string' && !id.startsWith('{') ? [{ at, key, id }] : [];
  });
}

/** A file event's payload with every person it names other than the subject masked; any other payload as it is. */
function maskedPayload(type: string, payload: unknown, subjectId: string, mask: Pseudonymizer): unknown {
  if (filePeopleOf(type, payload).every((x) => x.id === subjectId)) return payload;
  const copy = structuredClone(payload);
  for (const x of filePeopleOf(type, copy)) if (x.id !== subjectId) x.at[x.key] = mask.valueFor('external_id', x.id);
  return copy;
}

/** Assemble the package and its receipt from the pages one request read. */
export async function assembleSubjectAccess(
  input: SubjectAccessInput,
): Promise<{ package: SubjectAccessPackage; receipt: SubjectAccessReceipt }> {
  const { subjectId } = input;
  const folded = fold(input.pages);
  const mask = await createPseudonymizer(input.salt);

  // Every value the mask will replace, prepared in one batch: other people's ids in subject
  // columns, and every principal who acted.
  const others = new Set<string>();
  for (const r of folded.records) {
    for (const row of r.rows) {
      for (const col of r.subjects) {
        const id = idIn(row[col]);
        if (id !== null && id !== subjectId) others.add(id);
      }
    }
  }
  const recordFiles = folded.fileEvents.filter((e): e is Extract<SubjectFileEvent, { via: 'record' }> => e.via === 'record');
  const runEnds = folded.runs.flatMap((r) => (r.via === 'subject' && r.ended ? [r.ended] : []));
  for (const e of [...folded.events, ...recordFiles, ...runEnds]) {
    if (typeof e.actor === 'string' && e.actor !== subjectId) others.add(e.actor);
    for (const x of filePeopleOf(e.type, e.payload)) if (x.id !== subjectId) others.add(x.id);
  }
  await mask.prepare(others);

  const records: PackageRecords[] = folded.records.map((r) => {
    const masked = new Set<string>();
    const rows = r.rows.map((row) => {
      const out = { ...row };
      for (const col of r.subjects) {
        const id = idIn(out[col]);
        if (id !== null && id !== subjectId) {
          out[col] = mask.valueFor('external_id', id);
          masked.add(col);
        }
      }
      return out;
    });
    return {
      module: r.module,
      entityType: r.entityType,
      mode: r.mode,
      rows,
      maskedColumns: [...masked].sort(),
      paging: r.paging ?? 'offset',
    };
  });

  const packageEvent = (e: SubjectEvent): PackageEvent => ({
    id: e.id,
    type: e.type,
    occurredAt: e.occurredAt,
    operation: e.operation,
    entity: e.entity,
    actor: actorOf(e.actor, subjectId, mask),
    piiClass: e.piiClass,
    payload: maskedPayload(e.type, e.payload, subjectId, mask),
    erased: e.erased,
  });
  const events: PackageEvent[] = folded.events.map(packageEvent);
  const runs: PackageRun[] = folded.runs.map((r) => {
    if (r.via === 'started') return r;
    const { ended, ...run } = r;
    return { ...run, ...(ended ? { ended: packageEvent(ended) } : {}) };
  });
  const fileEvents: PackageFileEvent[] = folded.fileEvents.map((e) =>
    e.via === 'record' ? { ...packageEvent(e), via: 'record' as const, ...(e.review ? { review: e.review } : {}) } : e,
  );

  // Derived, never written: the erasable fields of each entity that returned rows, and the classes
  // of the events returned.
  const categories = {
    entities: folded.records
      .filter((r) => r.rows.length > 0 && r.erasable.length > 0)
      .map((r) => ({ entityType: r.entityType, fields: [...r.erasable] })),
    events: [...new Set(folded.events.map((e) => e.piiClass))].sort(),
  };

  const notSearched = [...unkeyedOf(input.pages), ...(input.notSearched ?? [])];
  const residencyExempt = input.jurisdiction !== 'global';
  const pkg: SubjectAccessPackage = {
    kind: SUBJECT_ACCESS_KIND,
    subjectId,
    tenantId: input.tenantId,
    scopeId: input.scopeId,
    jurisdiction: input.jurisdiction,
    vertical: input.vertical,
    generatedAt: input.generatedAt,
    reference: input.reference,
    handling: SUBJECT_ACCESS_HANDLING,
    events,
    records,
    fileEvents,
    runs,
    requests: folded.requests,
    bindings: [],
    stores: [],
    categories,
    storage: SUBJECT_ACCESS_STORAGE,
    recipients: { status: 'not-available', reason: 'the disclosure register is not built' },
    unreached: { entities: [...folded.unreachedEntities, ...folded.hookEntities], limits: SUBJECT_ACCESS_LIMITS, ...(folded.undeclared.length ? { undeclared: folded.undeclared } : {}), ...folded.tables },
    ...(notSearched.length ? { notSearched: notSearched.map((n) => ({ ...n, text: notSearchedText(n) })) } : {}),
  };
  const receipt: SubjectAccessReceipt = {
    subjectId,
    generatedAt: input.generatedAt,
    reference: input.reference,
    requesterVerified: true,
    jurisdiction: input.jurisdiction,
    residencyExempt,
    events: events.length,
    erasedEvents: events.filter((e) => e.erased).length,
    fileEvents: fileEvents.length,
    runs: runs.length,
    requests: folded.requests.length,
    records: records.map((r) => ({ module: r.module, entityType: r.entityType, rows: r.rows.length })),
    stores: [],
    unreachedEntities: folded.unreachedEntities,
    hookEntities: folded.hookEntities,
    ...(folded.undeclared.length ? { undeclared: folded.undeclared } : {}),
    ...folded.tables,
    ...(notSearched.length ? { notSearched } : {}),
    recipients: 'not-available',
  };
  return { package: pkg, receipt };
}

const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

const cell = (v: unknown): string =>
  v === null || v === undefined ? '<span class="none">—</span>' : escapeHtml(typeof v === 'string' ? v : JSON.stringify(v));

/** The review mark in words, for a controller who works from the page alone. */
const reviewCell = (review: string | undefined): string =>
  review === undefined ? '<span class="none">—</span>' : `<strong>review</strong> (${escapeHtml(review)})`;

/** What a run holds and its entry does not show, in words. */
const RUN_HELD_WORDS: Record<SubjectRunHeld, string> = {
  'start-input': 'what it was started with',
  steps: 'what its steps returned or why one failed',
  progress: 'how far it has got',
};

/** What a stored request holds and its entry does not show, in words. */
const REQUEST_HELD_WORDS: Record<SubjectRequestHeld, string> = {
  html: 'the HTML version of the message',
  attachments: 'the files it sends',
  about: 'the record it is about',
  'return-address': 'where the provider sends you back',
  'subject-ref': "the app's reference for the connection",
};

function runRow(r: PackageRun): string {
  const what = `<td>${cell(`${r.module} / ${r.job}`)}</td>`;
  const times = `<td>${cell(r.status)}</td><td>${cell(r.startedAt)}</td><td>${cell(r.endedAt)}</td>`;
  if (r.via === 'started') {
    return `<tr>${what}<td>you started it; it is about someone or something else, so its own text is not shown</td>` +
      `<td>${cell(null)}</td>${times}<td>${cell(null)}</td><td>${cell(null)}</td><td>${cell(null)}</td><td>${reviewCell(undefined)}</td></tr>`;
  }
  const output = (v: unknown): string => (r.erased ? '<em>erased</em>' : cell(v));
  const held = (r.notShown ?? []).map((h) => RUN_HELD_WORDS[h]).join('; ');
  // An erasure empties the run's row, but not an end event that is not keyed to the person.
  const ended = r.ended
    ? `<tr><td colspan="10">${r.erased ? "This run's row is erased; its end event is still held: " : 'Its end event: '}${cell(r.ended.payload)}</td></tr>`
    : '';
  return `<tr>${what}<td>about you</td><td>${cell(r.instance)}</td>${times}` +
    `<td>${output(r.result)}</td><td>${output(r.lastError)}</td>` +
    `<td>${held ? escapeHtml(held) : cell(null)}</td><td>${reviewCell(r.review)}</td></tr>${ended}`;
}

/**
 * The package as one self-contained HTML page for the person: no script, no external resource. It
 * uses the entity and field names the model declares, because the model declares no display
 * labels; translating them for a reader is the controller's.
 */
export function renderSubjectAccessHtml(pkg: SubjectAccessPackage): string {
  const records = pkg.records
    .filter((r) => r.rows.length > 0)
    .map((r) => {
      const cols = [...new Set(r.rows.flatMap((row) => Object.keys(row)))];
      const head = cols.map((c) => `<th>${escapeHtml(c)}</th>`).join('');
      const body = r.rows.map((row) => `<tr>${cols.map((c) => `<td>${cell(row[c])}</td>`).join('')}</tr>`).join('');
      return `<section><h3>${escapeHtml(r.entityType)}</h3><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></section>`;
    })
    .join('');
  const events = pkg.events
    .map(
      (e) =>
        `<tr><td>${cell(e.occurredAt)}</td><td>${cell(e.type)}</td><td>${cell(e.entity.entityType)}</td>` +
        `<td>${cell(e.actor.kind)}</td><td>${e.erased ? '<em>erased</em>' : cell(e.payload)}</td></tr>`,
    )
    .join('');
  const fileRows = pkg.fileEvents
    .map((e) =>
      (e.via === 'record'
        ? `<tr><td>${cell(e.occurredAt)}</td><td>${cell(e.type)}</td><td>${cell(e.entity.entityType)}</td>` +
          `<td>${cell(e.actor.kind)}</td><td>${e.erased ? '<em>erased</em>' : cell(e.payload)}</td>`
        : `<tr><td>${cell(e.occurredAt)}</td><td>${cell(e.type)}</td><td>${cell(e.entityType)} (a record not matched to you)</td>` +
          `<td>${cell(`you, as ${e.role}`)}</td><td>${cell(e.file)}</td>`) + `<td>${reviewCell(e.review)}</td></tr>`,
    )
    .join('');
  const requestWords: Record<SubjectStoredRequest['content'], string> = {
    shown: '',
    withheld: 'The message is withheld: its sender marked it as carrying a link or code that signs in or acts for someone.',
    cleared: 'The message was cleared when the request settled.',
    erased: 'Erased.',
    'html-only': 'An HTML message is held and not shown here.',
    unreadable: 'Held, not readable here.',
  };
  const requestRows = pkg.requests
    .map((r) => {
      const said = r.content === 'shown'
        ? `${cell(r.subject)}<br>${cell(r.text)}${r.linkNotStored ? '<br><em>The link this mail carried is not stored and is not in this copy.</em>' : ''}`
        : `<em>${escapeHtml(requestWords[r.content])}</em>`;
      const from = r.fromName !== undefined ? `${r.fromName}${r.from !== undefined ? ` <${r.from}>` : ''}` : r.from;
      const held = (r.notShown ?? []).map((h) => REQUEST_HELD_WORDS[h]).join('; ');
      return `<tr><td>${cell(r.kind)}</td><td>${cell(r.status)}</td><td>${cell(r.requestedAt)}</td><td>${cell(from)}</td><td>${cell(r.to)}</td>` +
        `<td>${said}</td><td>${cell(r.lastError)}</td><td>${held ? escapeHtml(held) : cell(null)}</td><td>${reviewCell(r.review)}</td></tr>`;
    })
    .join('');
  const runRows = pkg.runs.map(runRow).join('');
  // Read and kept: an erasure blanks the declared fields and leaves the rest, so it is said apart from what is not in the copy.
  const keptInCopy = (pkg.unreached.kept ?? []).filter((e) => e.read)
    .map((e) => `<p>Some of what this copy holds of ${escapeHtml(e.entityType)} in ${escapeHtml(e.module)} stays after an erasure: ${escapeHtml(e.reason)}</p>`).join('');
  const unreached = [
    ...pkg.unreached.entities.map((u) => escapeHtml(u.entityType)),
    ...(pkg.unreached.undeclared ?? []).map((m) => `everything in ${escapeHtml(m)}, which does not say which of its records are about you: what you wrote there is not in this copy`),
    ...(pkg.unreached.undeclaredTables ?? []).map(({ module, tables, more }) =>
      `${escapeHtml(tables.join(', '))}${more > 0 ? ` and ${more} more` : ''} in ${escapeHtml(module)}, which does not say whether ${tables.length + more === 1 ? 'it holds' : 'they hold'} people`),
    ...(pkg.unreached.kept ?? []).filter((e) => !e.read).map((e) => `${escapeHtml(e.entityType)} in ${escapeHtml(e.module)}, which is not in this copy; the app keeps what it holds about a person also after an erasure: ${escapeHtml(e.reason)}`),
    ...(pkg.unreached.undeclaredTables === undefined || pkg.unreached.undeclaredTablesPartly ? ['other tables of this app, which could not be named: its version does not name them'] : []),
  ].map((line) => `<li>${line}</li>`).join('');
  const storage = pkg.storage.map((s) => `<li><strong>${escapeHtml(s.copy)}</strong>: ${escapeHtml(s.retention)}</li>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Personal data held about ${escapeHtml(pkg.subjectId)}</title>
<style>
body{font:14px/1.5 system-ui,sans-serif;margin:2rem auto;max-width:72rem;padding:0 1rem;color:#1d1d1f}
table{border-collapse:collapse;width:100%;margin:.5rem 0 1.5rem}th,td{border:1px solid #d2d2d7;padding:.35rem .5rem;text-align:left;vertical-align:top;word-break:break-word}
th{background:#f5f5f7}.none{color:#86868b}h1{font-size:1.5rem}h2{margin-top:2rem}.handling{border:1px solid #d2d2d7;padding:.5rem .75rem}
</style></head><body>
<h1>Personal data held about ${escapeHtml(pkg.subjectId)}</h1>
<p class="handling"><strong>Handling.</strong> ${escapeHtml(pkg.handling)}</p>
<p>Generated ${escapeHtml(pkg.generatedAt)}. Reference ${escapeHtml(pkg.reference)}.</p>
<h2>Records</h2>${records || '<p>No records.</p>'}
<h2>Events</h2>${
    pkg.events.length
      ? `<table><thead><tr><th>When</th><th>What</th><th>About</th><th>By</th><th>Recorded</th></tr></thead><tbody>${events}</tbody></table>`
      : '<p>No events.</p>'
  }
<h2>Files</h2>${
    pkg.fileEvents.length
      ? `<table><thead><tr><th>When</th><th>What</th><th>About</th><th>By</th><th>Recorded</th><th>Review</th></tr></thead><tbody>${fileRows}</tbody></table>`
      : '<p>No file events beyond those above.</p>'
  }${(pkg.notSearched ?? []).map((n) => `<p><strong>Not searched.</strong> ${escapeHtml(n.text)}</p>`).join('')}
<h2>Runs about you</h2>${
    pkg.runs.length
      ? `<table><thead><tr><th>What</th><th>Your part</th><th>Instance</th><th>Status</th><th>Started</th><th>Ended</th><th>Result</th><th>Error</th><th>Held, not shown</th><th>Review</th></tr></thead><tbody>${runRows}</tbody></table>`
      : '<p>No runs.</p>'
  }
<h2>Stored requests about you</h2>${
    pkg.requests.length
      ? `<table><thead><tr><th>What</th><th>Status</th><th>Requested</th><th>From</th><th>To</th><th>Message</th><th>Error</th><th>Held, not shown</th><th>Review</th></tr></thead><tbody>${requestRows}</tbody></table>`
      : '<p>No stored requests.</p>'
  }
<h2>Categories of data</h2><p>${escapeHtml(pkg.categories.entities.map((c) => `${c.entityType}: ${c.fields.join(', ')}`).join('; ') || 'No records.')}</p>
<p>Events: ${escapeHtml(pkg.categories.events.join(', ') || 'none')}.</p>
<h2>Where copies are kept</h2><ul>${storage}</ul>
<h2>Recipients</h2><p>Not available from the platform: ${escapeHtml(pkg.recipients.reason)}.</p>
${keptInCopy}<h2>Not covered by this copy</h2>${unreached ? `<ul>${unreached}</ul>` : ''}<p>${escapeHtml(pkg.unreached.limits.join(', '))}</p>
</body></html>
`;
}
