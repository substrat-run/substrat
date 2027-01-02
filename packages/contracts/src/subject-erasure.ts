/**
 * Subject erasure reaching a module's OWN tables (#2068) — the vocabulary the model, the
 * manifest and the kernel share.
 *
 * `shredSubject` (#37, K-37) redacts the spine and crypto-shreds the platform-retained copies.
 * Until this, it stopped there: a field a model marked `erasable` was kept off every event, so
 * the spine half held, but the row the field lives on is the module's, and nothing reached it.
 * kernel-design.md §13.1 listed that as limit 2.
 *
 * An entity now says how an erasure reaches it, beside the `erasable` list it already has:
 *
 *     erasure: { subjects: ['author_contact_id'] }            // blank the erasable fields
 *     erasure: { subjects: ['owner'], mode: 'delete' }         // delete the row
 *     erasure: { mode: 'custom' }                              // the module's hook does it
 *
 * `subjects` names the columns whose value IS a data subject id (a contact's id, a principal's
 * id: both are ULIDs, so one id space serves customers and staff). A row is the subject's when
 * any of those columns equals the id being erased. `blank` — the default — sets each erasable
 * field to NULL when the field admits NULL, else to `''`, and keeps the row: the envelope stays
 * the way the spine's does (§5.3, "pseudonymous keys and transaction facts remain"). `delete`
 * removes the row, for an entity that IS the person's data rather than a record that mentions
 * them. `custom` says the module's `onSubjectErased` hook reaches the entity, for a link the row
 * does not hold itself (a rating reached through its conversation).
 *
 * An entity with `erasable` fields and no `erasure` is not refused — that would break every
 * model written before this — but it is UNREACHED, and says so: in the manifest below, on every
 * erasure receipt, and as a warning from `lint:model`.
 *
 * An entity an erasure is not to reach says so, with the reason, so that silence is never read as an answer:
 *
 *     holdsNoPeople: 'the settings of a leave type'            // nobody's name, contact details or free text
 *     keepsPeople: 'who signed, kept as the proof of it'       // somebody's, and it stays
 *
 * What counts as holding people is a name, contact details and free text a person may have typed. An id alone does
 * not: pseudonymous keys and transaction facts stay, here as on the spine. Both are the module's own word, and the
 * platform checks neither.
 */
import { z } from 'zod';
import { SQL_IDENTIFIER } from './introspection.js';

/** How an erasure reaches one entity. `unreached` is derived, never declared. */
export const subjectErasureMode = z.enum(['blank', 'delete', 'custom', 'unreached']);
export type SubjectErasureMode = z.infer<typeof subjectErasureMode>;

/** A plain SQL identifier — a table or a column the kernel interpolates into DDL-free DML. */
const sqlName = z.string().regex(SQL_IDENTIFIER);

/**
 * One entity's erasure, as the manifest carries it. Derived by `subjectErasureOf` from the
 * model — never written by hand in a vertical — so the columns and the blank values are the
 * model's own facts.
 */
export const entityErasure = z
  .object({
    entityType: z.string().min(1),
    table: sqlName,
    mode: subjectErasureMode,
    /** The columns whose value is a data subject id. Required for `blank` and `delete`. */
    subjects: z.array(sqlName).min(1).optional(),
    /**
     * The entity's primary key columns, in key order (#3303). Subject access pages the entity's rows
     * by it, so a row written or deleted between two pages neither repeats nor skips one. Optional:
     * a manifest derived before it was carried still parses, and its rows are paged by offset.
     */
    primaryKey: z.array(sqlName).min(1).optional(),
    /**
     * The erasable fields, each with what a blank writes into it: NULL where the field admits
     * it, else the empty string. Decided from the field's schema at derive time, so a NOT NULL
     * column is never handed a NULL it would refuse mid-erasure.
     */
    fields: z.array(z.object({ name: sqlName, blank: z.union([z.null(), z.literal('')]) })).min(1),
  })
  .superRefine((e, ctx) => {
    const linked = e.mode === 'blank' || e.mode === 'delete';
    if (linked && !e.subjects) {
      ctx.addIssue({ code: 'custom', message: `${e.entityType}: a ${e.mode} erasure names its subject columns` });
    }
    if (!linked && e.subjects) {
      ctx.addIssue({ code: 'custom', message: `${e.entityType}: a ${e.mode} erasure names no subject columns` });
    }
  });
export type EntityErasure = z.infer<typeof entityErasure>;

/** The longest reason an entity may give for `holdsNoPeople` or `keepsPeople`: it is printed on every receipt. */
export const ERASURE_REASON_MAX = 300;

/** How many of a module's tables a receipt names as not declared. */
export const UNDECLARED_TABLES_NAMED = 50;

/** Each module's tables nothing declares. */
export const undeclaredTables = z.array(z.object({
  module: z.string().min(1),
  tables: z.array(z.string().min(1)),
  more: z.number().int().nonnegative(),
}));
export type UndeclaredTables = z.infer<typeof undeclaredTables>;

/**
 * Several places' answers as one: every table any of them names, and `undeclaredTablesPartly` when another did not say. Absent
 * when none said, which is not "none".
 */
export function mergeUndeclaredTables(
  answers: readonly { readonly undeclaredTables?: UndeclaredTables; readonly undeclaredTablesPartly?: true }[],
): { undeclaredTables?: UndeclaredTables; undeclaredTablesPartly?: true } {
  const said = answers.filter((a) => a.undeclaredTables !== undefined);
  if (said.length === 0) return {};
  const modules = new Map<string, { tables: Set<string>; more: number }>();
  for (const line of said.flatMap((a) => a.undeclaredTables!)) {
    const was = modules.get(line.module) ?? { tables: new Set<string>(), more: 0 };
    modules.set(line.module, { tables: new Set([...was.tables, ...line.tables]), more: Math.max(was.more, line.more) });
  }
  return {
    undeclaredTables: [...modules].map(([module, { tables, more }]) => ({ module, tables: [...tables].sort(), more })),
    ...(said.length < answers.length || said.some((a) => a.undeclaredTablesPartly) ? { undeclaredTablesPartly: true as const } : {}),
  };
}

/** An entity an erasure is not to reach, and the module's reason. */
export const declaredEntity = z.object({
  entityType: z.string().min(1),
  table: sqlName,
  reason: z.string().trim().min(1).max(ERASURE_REASON_MAX),
});
export type DeclaredEntity = z.infer<typeof declaredEntity>;
/** An entity a module says it keeps people in, with the module. */
export const keptEntity = declaredEntity.extend({ module: z.string().min(1) });
export type KeptEntity = z.infer<typeof keptEntity>;

/**
 * A module's erasure declaration (`manifest.erasure`).
 *
 * `tables` is every table the module's model declares, erasable or not, and it is the REACH of
 * the module's `onSubjectErased` hook: the kernel refuses any statement the hook runs that names
 * a table outside it. A hook that needs a conversation's requester to find a rating reads the
 * conversation table — its own — and nothing else.
 */
export const subjectErasureDeclaration = z.object({
  tables: z.array(sqlName).min(1),
  entities: z.array(entityErasure),
  /** The entities the module says hold no people, each with its reason. Absent when it says so of none. */
  holdsNoPeople: z.array(declaredEntity).optional(),
  /** The entities whose records of a person stay after an erasure, each with its reason. Absent when there is none. */
  keepsPeople: z.array(declaredEntity).optional(),
});
export type SubjectErasureDeclaration = z.infer<typeof subjectErasureDeclaration>;

/** One entity's line on an erasure receipt: what the declared erasure did there. */
export const erasedEntityCount = z.object({
  module: z.string().min(1),
  entityType: z.string().min(1),
  mode: subjectErasureMode.extract(['blank', 'delete']),
  /** Rows blanked or deleted by this call. Zero on a re-run — the first one did it. */
  rows: z.number().int().nonnegative(),
});
export type ErasedEntityCount = z.infer<typeof erasedEntityCount>;

/** One module's `onSubjectErased` hook on a receipt: the rows its statements changed. */
export const erasureHookCount = z.object({
  module: z.string().min(1),
  rows: z.number().int().nonnegative(),
});
export type ErasureHookCount = z.infer<typeof erasureHookCount>;

/** An entity holding erasable fields that no erasure reaches — named on every receipt. */
export const unreachedEntity = z.object({
  module: z.string().min(1),
  entityType: z.string().min(1),
});
export type UnreachedEntity = z.infer<typeof unreachedEntity>;

/** How many kept text columns a remainder names per entity; the rest are counted in `more`. */
export const KEPT_TEXT_NAMED = 10;

/**
 * The rule a kept text column is named by, in one sentence: a receipt's notes carry it beside the names.
 * Shared by the kernel's count and the words, so the two cannot part.
 */
export const KEPT_TEXT_RULE =
  'Kept text names every column of a record the erasure blanked except those it blanked, matched the person by or keys the record by, ' +
  'those declared as a number, a boolean, a date or a time, and those whose name marks an id, a time or an actor (id, *_id, *_ids, *_at, *_by, *_on).';

/**
 * What an erasure left in the scope, counted before it wrote: the files on the records it reached,
 * the files the person uploaded anywhere in the scope, and the text columns a `blank` erasure keeps
 * on a record of theirs. Read by staff answering the request, so they can say what stays. Counts and
 * column names only, never a value or an id.
 *
 * Absent on a receipt means not counted (an app deployed before the count existed, or a read its
 * runtime refused), and `null` on a count means that count was not made; neither is ever a zero or an
 * empty list. `remainingNotes` says each of them in words.
 */
export const erasureRemainder = z.object({
  /**
   * Files attached to the subject's records of each `blank` or `delete` entity, counted before the
   * erasure wrote: on a `delete` entity they stay with no record left. `null`: not counted, because the
   * entity has no single-column key a file can name. An entity whose records hold no file is left out.
   */
  attachmentsOnReached: z.array(z.object({
    module: z.string().min(1),
    entityType: z.string().min(1),
    mode: subjectErasureMode.extract(['blank', 'delete']),
    files: z.number().int().nonnegative().nullable(),
  })),
  /**
   * The entities whose files and text this count does not look at, each named: a `custom` entity, which
   * the module's hook erases in its own way, and an `unreached` one, which no erasure reaches.
   */
  notCounted: z.array(z.object({
    module: z.string().min(1),
    entityType: z.string().min(1),
    mode: subjectErasureMode.extract(['custom', 'unreached']),
  })),
  /**
   * Files uploaded under the subject's id anywhere in the scope. `outsideReached`: those of them on a
   * record `attachmentsOnReached` does not count, so no file is counted twice; `null` when
   * a reached entity's files could not be counted, so the split is unknown.
   */
  uploaded: z.object({
    total: z.number().int().nonnegative(),
    outsideReached: z.number().int().nonnegative().nullable(),
  }),
  /**
   * For each `blank` entity holding a record of the subject's: the columns `KEPT_TEXT_RULE` keeps, by
   * name, at most `KEPT_TEXT_NAMED`, with the number left unnamed (a name that is not a plain identifier
   * is never named, only counted).
   */
  keptText: z.array(z.object({
    module: z.string().min(1),
    entityType: z.string().min(1),
    columns: z.array(sqlName).max(KEPT_TEXT_NAMED),
    more: z.number().int().nonnegative(),
  })),
  /**
   * Events the scope still holds that record a file added to or removed from one of the subject's
   * records, or a link to such a file, plus those naming the subject as the file's uploader or as the
   * link's minter or revoker, less any recorded as the subject's own data (`pii_class` not `none`, keyed
   * to the subject), which the erasure empties. It leaves the rest as written, older events included: one about a file carries its name, size,
   * content hash and uploader and the record it is on; one about a link carries the record and the minter
   * or revoker, and an upload link the file name it was minted for, if one was given. Counted over the events the scope holds, so events it no longer
   * keeps, and copies of them outside it, are not in the count, nor an event that does not name the subject
   * about a record an earlier erasure deleted (nothing left ties that record to them) or on a `custom` or
   * `unreached` entity (`notCounted`), which has no subject match to read. `null`: not counted, because a reached
   * entity has no single-column key or the read failed. Absent: the app was deployed before this count.
   */
  attachmentEvents: z.number().int().nonnegative().nullable().optional(),
});
export type ErasureRemainder = z.infer<typeof erasureRemainder>;

/**
 * One remainder from the answers of every store a scope's erasure reached (its serving deployment and
 * each copy in flight). They hold copies of the same records, so each count is the largest any of them
 * reports, never a sum: a file is not counted twice. Absent when any answer carries none, or one that
 * does not parse, since that store's remainder is then unknown.
 */
export function mergeErasureRemainders(answers: readonly { readonly remaining?: unknown }[]): ErasureRemainder | undefined {
  if (answers.length === 0) return undefined;
  const parsed: ErasureRemainder[] = [];
  for (const answer of answers) {
    const one = erasureRemainder.safeParse(answer.remaining);
    if (!one.success) return undefined;
    parsed.push(one.data);
  }
  if (parsed.length === 1) return parsed[0];
  const key = (e: { module: string; entityType: string }) => `${e.module}\u0000${e.entityType}`;
  const onReached = new Map<string, ErasureRemainder['attachmentsOnReached'][number]>();
  const uncounted = new Map<string, ErasureRemainder['notCounted'][number]>();
  const kept = new Map<string, ErasureRemainder['keptText'][number]>();
  for (const one of parsed) {
    for (const line of one.attachmentsOnReached) {
      const was = onReached.get(key(line));
      onReached.set(key(line), !was ? line : { ...line, files: was.files === null || line.files === null ? null : Math.max(was.files, line.files) });
    }
    for (const line of one.notCounted) if (!uncounted.has(key(line))) uncounted.set(key(line), line);
    for (const line of one.keptText) if (!kept.has(key(line))) kept.set(key(line), line);
  }
  const outside = parsed.map((p) => p.uploaded.outsideReached);
  const events = parsed.map((p) => p.attachmentEvents);
  const attachmentEvents = events.some((e) => e === undefined) ? undefined
    : events.some((e) => e === null) ? null
    : Math.max(...(events as number[]));
  return {
    attachmentsOnReached: [...onReached.values()],
    notCounted: [...uncounted.values()],
    uploaded: {
      total: Math.max(...parsed.map((p) => p.uploaded.total)),
      outsideReached: outside.some((o) => o === null) ? null : Math.max(...(outside as number[])),
    },
    keptText: [...kept.values()],
    ...(attachmentEvents === undefined ? {} : { attachmentEvents }),
  };
}

/**
 * What a place's modules say of their tables, with its answer to an erasure and apart from the counts: it is read from the
 * modules, so a count that fails takes none of it away. `undeclaredTables` is empty when every table is accounted for.
 */
export const moduleDeclarations = z.object({
  /** The modules that keep tables and say nothing of any, by id. */
  undeclared: z.array(z.string().min(1)),
  /** The tables of the others that nothing is said of, at most `UNDECLARED_TABLES_NAMED` a module. */
  undeclaredTables,
  /** What they say they keep of a person, with the reason (`keepsPeople`). */
  kept: z.array(keptEntity),
});
export type ModuleDeclarations = z.infer<typeof moduleDeclarations>;

/**
 * What nothing declares in any place the erasure reached: whole modules, and tables of the others. On every receipt, apart
 * from `remaining`, which one answer without counts leaves out whole. `partly`: a place could not say, so there may be more.
 */
export const receiptUndeclared = z.object({
  modules: z.array(z.string().min(1)),
  tables: undeclaredTables,
  partly: z.literal(true).optional(),
});
export type ReceiptUndeclared = z.infer<typeof receiptUndeclared>;

/** Every place's word on its modules, as the receipt carries it: what any of them names stands, whatever another does not say. */
function undeclaredFields(answers: readonly { readonly declarations?: unknown }[]): { undeclared: ReceiptUndeclared; kept?: KeptEntity[] } {
  const said = answers.map((a): Partial<ModuleDeclarations> => moduleDeclarations.safeParse(a.declarations).data ?? {});
  const { undeclaredTables: tables, undeclaredTablesPartly } = mergeUndeclaredTables(said);
  // Two versions of an app can keep the same record type in different tables, or for different reasons: each stands.
  const kept = new Map(said.flatMap((p) => p.kept ?? []).map((e) => [JSON.stringify([e.module, e.entityType, e.table, e.reason]), e]));
  return {
    undeclared: {
      modules: [...new Set(said.flatMap((p) => p.undeclared ?? []))],
      tables: tables ?? [],
      ...(!tables || undeclaredTablesPartly ? { partly: true as const } : {}),
    },
    ...(kept.size > 0 ? { kept: [...kept.values()] } : {}),
  };
}

/** What one module has that no erasure asked and nothing declares: `tables` and `entityTypes` both empty for one that declares nothing. */
export const notDeclared = z.object({
  module: z.string().min(1),
  tables: z.array(z.string().min(1)),
  /** Tables left unnamed past `UNDECLARED_TABLES_NAMED`. */
  more: z.number().int().nonnegative(),
  /** The record types declared to hold text about people, with no erasure that reaches them. */
  entityTypes: z.array(z.string().min(1)),
});
export type NotDeclared = z.infer<typeof notDeclared>;

/**
 * A receipt's own word on what nothing declares, one line a module. What a module says it keeps is declared, and not in it.
 * A module one version says nothing of is named whole, whatever another version names in it.
 */
export function notDeclaredOf(receipt: { readonly undeclared?: ReceiptUndeclared; readonly unreachedEntities?: readonly UnreachedEntity[] }): NotDeclared[] {
  const lines = new Map<string, NotDeclared>();
  const at = (module: string): NotDeclared => {
    const line = lines.get(module) ?? { module, tables: [], more: 0, entityTypes: [] };
    lines.set(module, line);
    return line;
  };
  const whole = new Set(receipt.undeclared?.modules);
  for (const module of whole) at(module);
  for (const { module, tables, more } of receipt.undeclared?.tables ?? []) if (!whole.has(module)) Object.assign(at(module), { tables: [...tables], more });
  for (const { module, entityType } of receipt.unreachedEntities ?? []) if (!whole.has(module)) at(module).entityTypes.push(entityType);
  return [...lines.values()];
}

const files = (n: number): string => `${n} ${n === 1 ? 'file' : 'files'}`;

/** What each kind of file event an erasure keeps holds, said in each sentence about them. */
const FILE_EVENT_KINDS =
  "An event recorded as the person's own data is emptied by the erasure and not counted here. " +
  "Older events, and those recorded as someone else's, are kept unchanged: one recording a file added or removed holds the file's name, size, content hash and uploader " +
  "and the record it is on; one recording a link holds the record and the link's minter or revoker, and for an upload link the " +
  'file name it was minted for, if one was given.';

function fileEventNote(events: number | null | undefined): string | undefined {
  if (events === 0) return undefined;
  if (events === undefined) {
    return 'Events recording a file added or removed, or a link to one, were not counted: the app was deployed before the erasure counted them. ' +
      `${FILE_EVENT_KINDS} Push the app again and erase again to count them.`;
  }
  if (events === null) {
    return 'Events recording a file added or removed, or a link to one, were not counted: a record type above has no single-column key, or a read the count needs failed. ' +
      FILE_EVENT_KINDS;
  }
  return `${events} ${events === 1 ? 'event' : 'events'} recording a file added to or removed from the person's records, uploaded by them, or a link to one ` +
    `${events === 1 ? 'is' : 'are'} kept. ${FILE_EVENT_KINDS} Not counted: events the scope no longer holds, copies of them outside it, ` +
    'and events that do not name the person about a record an earlier erasure deleted or on a record type named below as not counted.';
}

/**
 * The sentences every receipt carries about what the platform itself keeps, whatever the app's version:
 * its own records in the scope, which the remainder does not count, and the directory's, which the
 * receipt does not cover.
 */
export const PLATFORM_RECORDS_KEPT_NOTE =
  "The platform's own records in the scope are not counted here: they keep the person's id where it records who acted, " +
  'minted or was granted access, and some can keep an address or text about the person that the erasure does not search, ' +
  'such as a message to be sent, an error message or a label.';
export const DIRECTORY_RECORDS_NOTE = "The platform's directory keeps records of its own, which this receipt does not cover.";
/**
 * Every receipt, whatever the app's version or the environment's switches: a lake copy shipped in the
 * clear is beyond the erasure (kernel-design §13.1, limit 6). It says nothing of what an environment does.
 */
export const LAKE_CLEAR_COPY_NOTE = 'A copy of an event shipped to the lake in the clear is not reached by the erasure: it keeps its payload there.';

/** The modules and tables no erasure asked, and what a module says it keeps, one sentence each: on the receipt and beside `done`. */
function notAskedNotes(undeclared: ReceiptUndeclared, kept: readonly KeptEntity[] = []): string[] {
  const notes: string[] = [];
  for (const module of undeclared.modules) {
    notes.push(`The module '${module}' does not declare which of its records are a person's, so none were erased there: what the person wrote or is named in there is kept.`);
  }
  for (const { module, tables, more } of undeclared.tables) {
    notes.push(`The module '${module}' does not say whether ${tables.join(', ')}${more > 0 ? ` and ${more} more` : ''} ${tables.length + more === 1 ? 'holds' : 'hold'} people, so records of the person may be left there.`);
  }
  notes.push(...new Set(kept.map((line) => `What ${line.entityType} holds of the person is kept: ${line.reason.replace(/\.$/, '')}.`)));
  if (undeclared.partly) notes.push(TABLES_NOT_SAID_NOTE);
  return notes;
}

/** These lines in words: each module with its tables and record types, or "all of it". */
export const notDeclaredWords = (lines: readonly NotDeclared[]): string =>
  lines.map(({ module, tables, more, entityTypes }) => {
    const named = [...tables, ...(more > 0 ? [`${more} more`] : []), ...entityTypes];
    return `${named.length > 0 ? named.join(', ') : 'all of it'} in '${module}'`;
  }).join('; ');

/** Beside `done`, always: an event is found by the person it is about, so one about something else keeps what it carries. */
export const OTHER_EVENTS_NOTE = 'An event recorded about something other than the person keeps its payload, and a name or a text can be in it.';
/** Beside `done` on a receipt made before the tables were recorded. */
export const TABLES_NOT_RECORDED_NOTE =
  'The receipt does not record which tables the erasure did not reach: it was made before the platform recorded them. Erase again to have them named.';
/** Beside `done` on a receipt made before the stores of the app's earlier versions were recorded. */
export const EARLIER_STORAGE_NOT_RECORDED_NOTE =
  'The receipt does not record which shared stores earlier versions of the app used. Erase again to have them named.';
/** On a receipt, and beside `done`, where a place the erasure reached runs a version that cannot name its tables. */
export const TABLES_NOT_SAID_NOTE =
  "An app version this erasure reached could not say which of its tables it does not erase or keeps, so records of the person may be left there unnamed. " +
  'Push the app again and erase again. A script the app has left cannot be pushed again: it can say so only once its copy is deleted.';

/** A remainder in words, one sentence a line: what a receipt's `remainingNotes` carries. */
export function erasureRemainderNotes(remaining: ErasureRemainder | undefined): string[] {
  if (!remaining) {
    return [
      'Files and kept text were not counted: the app answered without a count, because it was deployed before the erasure counted ' +
        'them or because a read the count needs failed. If the app is older, push it again and erase again to count them.',
      `Events recording a file added or removed, or a link to one, were not counted either. ${FILE_EVENT_KINDS}`,
      PLATFORM_RECORDS_KEPT_NOTE,
      DIRECTORY_RECORDS_NOTE,
      LAKE_CLEAR_COPY_NOTE,
    ];
  }
  const notes: string[] = [];
  for (const line of remaining.attachmentsOnReached) {
    const where = line.mode === 'delete' ? `on the person's ${line.entityType} records, which the erasure deleted,` : `on the person's ${line.entityType} records`;
    notes.push(line.files === null
      ? `Files ${where} were not counted: that record has no single-column key a file can name.`
      : `${files(line.files)} ${where} ${line.files === 1 ? 'was' : 'were'} kept.`);
  }
  const { total, outsideReached } = remaining.uploaded;
  if (total > 0) {
    notes.push(outsideReached === null
      ? `${files(total)} uploaded under the person's id ${total === 1 ? 'is' : 'are'} kept in the scope; how many of them are on other records was not counted, since a record type above has files that could not be counted.`
      : `${files(total)} uploaded under the person's id ${total === 1 ? 'is' : 'are'} kept in the scope, ${outsideReached} of them on records not counted above.`);
  }
  for (const line of remaining.keptText) {
    const kept = line.columns.length > 0
      ? `${line.columns.join(', ')}${line.more > 0 ? ` and ${line.more} more` : ''}`
      : `${line.more} ${line.more === 1 ? 'column' : 'columns'}`;
    notes.push(`Text kept on the person's ${line.entityType} records: ${kept}.`);
  }
  if (remaining.keptText.length > 0) notes.push(KEPT_TEXT_RULE);
  if (notes.length === 0) notes.push('No file and no free-text column was found on the records the erasure blanked or deleted.');
  const events = fileEventNote(remaining.attachmentEvents);
  if (events) notes.push(events);
  for (const line of remaining.notCounted) {
    notes.push(line.mode === 'custom'
      ? `Files, file events that do not name the person, and text on ${line.entityType} records were not counted: the app erases that record type in its own way.`
      : `Files, file events that do not name the person, and text on ${line.entityType} records were not counted: no erasure reaches that record type.`);
  }
  notes.push(PLATFORM_RECORDS_KEPT_NOTE, DIRECTORY_RECORDS_NOTE, LAKE_CLEAR_COPY_NOTE);
  return notes;
}

/** A receipt's `remaining` and `remainingNotes`, from the module answers of every store the erasure reached. */
export function erasureRemainderFields(answers: readonly { readonly remaining?: unknown; readonly declarations?: unknown }[]): { remaining?: ErasureRemainder; undeclared: ReceiptUndeclared; kept?: KeptEntity[]; remainingNotes: string[] } {
  const remaining = mergeErasureRemainders(answers);
  const unasked = undeclaredFields(answers);
  return { ...(remaining ? { remaining } : {}), ...unasked, remainingNotes: [...notAskedNotes(unasked.undeclared, unasked.kept), ...erasureRemainderNotes(remaining)] };
}

/**
 * The status's words on the receipt's counts: they are the try that landed. A try that failed partway records only its
 * reason, so what it erased before it failed is in no count, and a retried erasure's receipt can say less than was erased.
 */
export const SHRED_RECEIPT_LAST_TRY_NOTE =
  "The receipt's counts are those of the try that landed here: if an earlier try failed partway, what that try erased is in no count.";

/**
 * What an erasure's status says beside `done` and `done-here`, always: what done covers, that some records
 * are kept and an address or text can be among them, when the receipt could not count the file events
 * the erasure keeps, why, and the modules and tables no erasure asked, by name. True of a receipt of any age: one minted before `remainingNotes` existed is not
 * pointed at them.
 *
 * `open` is the opening of a `done-here` status (`shredStillOwedNoteOf`): this scope is done and what is still owed or not
 * known. Given, it comes first and "Done means" reads "Done here means", so the note is never taken for finished.
 *
 * `of: 'dependent'` is the same words on a dependent app's line of another scope's status: the receipt its reader
 * holds is the master's, whose `remainingNotes` are about the master's scope, so the line points at the app's own
 * erasure status, the same read at the app's scope, whose receipt carries the app's own.
 */
export function shredStatusNoteOf(
  receipt: { readonly remaining?: ErasureRemainder; readonly remainingNotes?: readonly string[]; readonly unreachedEntities?: readonly UnreachedEntity[];
    readonly undeclared?: ReceiptUndeclared; readonly kept?: readonly KeptEntity[]; readonly earlierStorage?: unknown; readonly forks?: readonly { readonly scopeId: string; readonly notDeclared?: readonly NotDeclared[] }[] },
  of: 'scope' | 'dependent' = 'scope',
  open?: string,
  /** Say that the receipt's counts are its landing try's only (the status of a scope: a try that failed partway kept none). */
  lastTry = false,
): string {
  const notes = [
    (open === undefined ? 'Done means' : `${open} Done here means`) + ' that what the app declares for erasure and the platform\'s classified events are erased in this scope under this id. ' +
      'Some records are kept, and an address or text about the person can be among them' +
      (receipt.remainingNotes && receipt.remainingNotes.length > 0
        ? of === 'dependent'
          ? ": see remainingNotes on this app's own erasure status, the same status read at its scope (the line's scopeId)."
          : ": see the receipt's remainingNotes."
        : '.'),
  ];
  if (lastTry) notes.push(SHRED_RECEIPT_LAST_TRY_NOTE);
  const events = receipt.remaining?.attachmentEvents;
  if (receipt.remaining === undefined) {
    // No remainder at all: an app version that counts nothing, or a read the count needs that failed. The
    // receipt does not say which, so neither does this.
    notes.push(
      "The file events the erasure keeps were not counted: the app's version at that erasure could not count them, " +
        'or a read the count needs failed. If the app has been pushed again since, or the read failed, erase again to count them.',
    );
  } else if (events === null) notes.push('The file events the erasure keeps were not counted: the count could not be made.');
  else if (events === undefined) {
    notes.push("The file events the erasure keeps were not counted: this app's version cannot count them (push it again and erase again to count them).");
  }
  for (const { module, entityType } of receipt.unreachedEntities ?? []) {
    notes.push(`No erasure reaches the ${entityType} records of the module '${module}', though it says they hold text about people.`);
  }
  notes.push(...(receipt.undeclared ? notAskedNotes(receipt.undeclared, receipt.kept) : [TABLES_NOT_RECORDED_NOTE]));
  // Only a scope's own status: a host with no versions on record writes none, and a dependent's line points at its own.
  if (lastTry && receipt.earlierStorage === undefined) notes.push(EARLIER_STORAGE_NOT_RECORDED_NOTE);
  for (const fork of receipt.forks ?? []) {
    if (fork.notDeclared?.length) notes.push(`Nothing declares whether these hold people in the copy ${fork.scopeId} of this scope: ${notDeclaredWords(fork.notDeclared)}.`);
  }
  notes.push(OTHER_EVENTS_NOTE);
  return notes.join(' ');
}
