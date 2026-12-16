/**
 * A store driver's settings documents (D-100): what the platform hands a driver for one of its
 * namespaces through the two reserved operations `substrat.read-settings` and
 * `substrat.write-settings`, and the rules every sender holds a document to before it is signed.
 *
 * A *namespace* is a label a driver release gives one group of its settings. A *settings document* is
 * the text of a JSON object the platform sends for one namespace of one store object. The driver
 * keeps it byte for byte, judges its content, and refuses what it will not take. The revision of a
 * document is the sha256 of its UTF-8 bytes, so a JavaScript and a Python driver agree on it with no
 * canonical JSON.
 */
import { z } from 'zod';
import type { ReservedStoreOperation } from './scope-store-envelope.js';

declare const TextEncoder: new () => { encode(input: string): Uint8Array };

/** The two reserved operations that carry a settings document. A host sends them only for a release that takes a namespace. */
export const STORE_SETTINGS_OPERATIONS = ['substrat.read-settings', 'substrat.write-settings'] as const satisfies readonly ReservedStoreOperation[];

/**
 * The table a driver keeps its documents in, and carries in its dump under this reserved name, with
 * exactly these columns, one row per stored namespace, present, perhaps empty, in every chain (D-69).
 * A driver names no table of its own so.
 */
export const STORE_SETTINGS_TABLE = '_substrat_settings';
export const STORE_SETTINGS_COLUMNS = ['namespace', 'document'] as const;

/** The most UTF-8 bytes one document may have. */
export const STORE_SETTINGS_DOCUMENT_MAX_BYTES = 16 * 1024;
/** How deep a document's objects and arrays may nest, the top-level object counting as one. */
export const STORE_SETTINGS_MAX_DEPTH = 32;
/** The most namespaces one release may take. */
export const STORE_SETTINGS_MAX_NAMESPACES = 16;
/** The most UTF-8 bytes a driver's `status` sentence may have. */
export const STORE_SETTINGS_STATUS_MAX_BYTES = 1024;

/** A namespace: a fixed label, since it goes on the admin log. */
export const storeSettingsNamespace = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);

/** A document's revision: the sha256 of its UTF-8 bytes, in lowercase hex. */
export const storeSettingsRevision = z.string().regex(/^[0-9a-f]{64}$/);

const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;

export const storeReadSettingsInput = z.object({ namespace: storeSettingsNamespace });
export type StoreReadSettingsInput = z.infer<typeof storeReadSettingsInput>;

/**
 * What `substrat.read-settings` answers: the stored document and its revision, both `null` when the
 * object holds none, and the driver's `status`, a sentence on what the document started.
 */
const readSettingsShape = {
  document: z.string().nullable(),
  revision: storeSettingsRevision.nullable(),
  status: z
    .string()
    .refine((status) => utf8Bytes(status) <= STORE_SETTINGS_STATUS_MAX_BYTES, `a status is at most ${STORE_SETTINGS_STATUS_MAX_BYTES} bytes`)
    .optional(),
};
const BOTH_OR_NEITHER = 'a document and its revision are both null or both set';
const bothOrNeither = (answer: { document: string | null; revision: string | null }): boolean =>
  (answer.document === null) === (answer.revision === null);

export const storeReadSettingsResult = z.object(readSettingsShape).refine(bothOrNeither, BOTH_OR_NEITHER);
export type StoreReadSettingsResult = z.infer<typeof storeReadSettingsResult>;

/** `document: null` removes the namespace's document; `ifRevision: null` is a first write. */
export const storeWriteSettingsInput = z.object({
  namespace: storeSettingsNamespace,
  document: z.string().nullable(),
  ifRevision: storeSettingsRevision.nullable(),
});
export type StoreWriteSettingsInput = z.infer<typeof storeWriteSettingsInput>;

/** The revision stored after the write (`null` when none is), and whether the write changed it. */
export const storeWriteSettingsResult = z.object({
  revision: storeSettingsRevision.nullable(),
  changed: z.boolean(),
});
export type StoreWriteSettingsResult = z.infer<typeof storeWriteSettingsResult>;

/**
 * A driver's refusals of the two operations. None starts with `substrat.`, so the platform's caller
 * passes each through as the store's error at the store's status. A driver judges a write in this
 * order: the namespace, then a document byte for byte the stored one (`changed: false`), then
 * `ifRevision`, then the content.
 */
export const STORE_SETTINGS_REFUSAL = {
  /** A read or a write of a namespace the release does not take. */
  unknown: { code: 'settings_unknown', status: 404 },
  /** `ifRevision` is not the stored revision, and the document is not the stored one. Its body is {@link storeSettingsConflictBody}. */
  conflict: { code: 'settings_conflict', status: 409 },
  /** The driver will not take the document. Its body's `message` is the sentence the team is shown. */
  refused: { code: 'settings_refused', status: 422 },
} as const;

/** The body of a `settings_conflict`: the revision stored now, `null` when none is. */
export const storeSettingsConflictBody = z.object({ revision: storeSettingsRevision.nullable() });

/** One namespace of a store's settings list: its name, and what `substrat.read-settings` answered for it. */
export const storeSettingsEntry = z
  .object({ namespace: storeSettingsNamespace, ...readSettingsShape })
  .refine(bothOrNeither, BOTH_OR_NEITHER);
export type StoreSettingsEntry = z.infer<typeof storeSettingsEntry>;

/**
 * What `GET /tenants/:t/scopes/:s/stores/:binding/settings` answers (D-100): every namespace the
 * release the store runs takes, each with its document, revision and status, in the order the
 * release lists them. `[]` when the release takes none or records no settings fact at all.
 */
export const storeSettingsList = z.object({ namespaces: z.array(storeSettingsEntry).max(STORE_SETTINGS_MAX_NAMESPACES) });
export type StoreSettingsList = z.infer<typeof storeSettingsList>;

/**
 * The body of `PUT /tenants/:t/scopes/:s/stores/:binding/settings/:namespace`: the document, `null`
 * to remove it, and the revision the writer read, `null` for a first write. The namespace is the path's.
 */
export const storeSettingsWriteBody = z
  .object({
    document: z.string().nullable(),
    ifRevision: storeSettingsRevision.nullable(),
  })
  .strict();
export type StoreSettingsWriteBody = z.infer<typeof storeSettingsWriteBody>;

/**
 * How one signed write ended, as the admin log records it (D-100): the store `written` or kept the
 * document (`unchanged`), another write came first (`conflict`), the driver refused the document or the
 * namespace (`refused`), the object is fenced (`fenced`), or no answer came (`unanswered`: the call
 * failed on the way, or the answer broke the contract, so the store may hold the write or not).
 */
export const STORE_SETTINGS_WRITE_OUTCOMES = ['written', 'unchanged', 'conflict', 'refused', 'fenced', 'unanswered'] as const;
export type StoreSettingsWriteOutcome = (typeof STORE_SETTINGS_WRITE_OUTCOMES)[number];

/**
 * The admin-log row of one write the control plane signed (`setStoreSettings`, D-100). Every field is
 * bounded, a label, a digest or a length, because the log is kept without a window (K-70). It never
 * holds the document, and it is strict, so a host refuses a row that tries to.
 *
 * - `ifRevision`: the revision the writer read, `null` for a first write.
 * - `revisionAfter`: what the store said it holds after the call, `null` for none. Left out when the
 *   store did not say: a refusal, a fence, or no answer.
 * - `documentBytes`: the document's length in UTF-8 bytes, `null` for a write that removes it.
 */
export const storeSettingsWriteRecord = z
  .object({
    binding: z.string().regex(/^[A-Z][A-Z0-9_]*$/).max(64),
    namespace: storeSettingsNamespace,
    ifRevision: storeSettingsRevision.nullable(),
    outcome: z.enum(STORE_SETTINGS_WRITE_OUTCOMES),
    revisionAfter: storeSettingsRevision.nullable().optional(),
    documentBytes: z.number().int().min(0).max(STORE_SETTINGS_DOCUMENT_MAX_BYTES).nullable(),
  })
  .strict();
export type StoreSettingsWriteRecord = z.infer<typeof storeSettingsWriteRecord>;

/** A document's length in UTF-8 bytes, as the admin log records it. */
export function settingsDocumentBytes(text: string): number {
  return utf8Bytes(text);
}

/** Why a document is refused before it is signed, or that it passed. */
export type SettingsDocumentCheck = { readonly ok: true } | { readonly ok: false; readonly reason: string };

// A lone surrogate has no UTF-8 encoding, so a string holding one is not well-formed UTF-8.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const NOT_UTF8 = 'a settings document is well-formed UTF-8';
/** How many characters of a key a refusal quotes. */
const QUOTED_KEY_MAX = 64;

/**
 * Whether `text` is a document the platform may send (D-100's own rules): well-formed UTF-8 with no
 * byte order mark, at most {@link STORE_SETTINGS_DOCUMENT_MAX_BYTES} of it, parsing as JSON whose top
 * level is an object, naming no key twice in any object, and nesting no deeper than
 * {@link STORE_SETTINGS_MAX_DEPTH}. The kernel's caller, the control plane and the dashboard's editor
 * all run this one check, so they refuse the same text.
 */
export function checkSettingsDocument(text: string): SettingsDocumentCheck {
  if (typeof text !== 'string') return { ok: false, reason: 'a settings document is the text of a JSON object' };
  if (text.charCodeAt(0) === 0xfeff) return { ok: false, reason: 'a settings document starts with no byte order mark' };
  if (LONE_SURROGATE.test(text)) return { ok: false, reason: NOT_UTF8 };
  const bytes = utf8Bytes(text);
  if (bytes > STORE_SETTINGS_DOCUMENT_MAX_BYTES) {
    return { ok: false, reason: `a settings document is at most ${STORE_SETTINGS_DOCUMENT_MAX_BYTES} bytes of UTF-8, and this one is ${bytes}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'a settings document is JSON, and this text does not parse' };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'a settings document is a JSON object at its top level' };
  }
  return scanParsedJson(text);
}

/**
 * Why the `_substrat_settings` rows among `tables` may not be staged into a store, or `null` when they
 * may (D-100). The table has exactly the columns `namespace` and `document`, in that order, and every
 * row names a namespace {@link storeSettingsNamespace} admits and holds a document
 * {@link checkSettingsDocument} accepts: the rules a write of one document is held to. A restore, a
 * move and a copy carry the documents with the data, so they are held to the same rules, and a store
 * never takes by its data a document a write would have been refused. The answer reads after the
 * store's name: "holds a … row …".
 */
export function storeSettingsRowsRefusal(
  tables: readonly { readonly name: string; readonly columns: readonly string[]; readonly rows: readonly (readonly unknown[])[] }[],
): string | null {
  for (const table of tables) {
    if (table.name !== STORE_SETTINGS_TABLE) continue;
    if (table.columns.length !== STORE_SETTINGS_COLUMNS.length || table.columns.some((column, at) => column !== STORE_SETTINGS_COLUMNS[at])) {
      return `holds ${STORE_SETTINGS_TABLE} with the columns [${table.columns.join(', ')}], not [${STORE_SETTINGS_COLUMNS.join(', ')}]`;
    }
    for (const [namespace, document] of table.rows) {
      if (!storeSettingsNamespace.safeParse(namespace).success) {
        const named = typeof namespace === 'string' ? `the namespace ${quotedKey(namespace)}` : 'a namespace that is not text';
        return `holds a ${STORE_SETTINGS_TABLE} row for ${named}, and a namespace is a label [a-z][a-z0-9-]{0,31}`;
      }
      const checked = checkSettingsDocument(document as string);
      if (!checked.ok) return `holds a ${STORE_SETTINGS_TABLE} row for the namespace '${namespace as string}' whose document is refused: ${checked.reason}`;
    }
  }
  return null;
}

/** One open object or array, as the scan walks into it. */
type Frame = { readonly keys: Set<string>; expectKey: boolean } | null;

/**
 * The scan for what `JSON.parse` lets through, over text it has already accepted: a key named twice
 * in one object (`JSON.parse` keeps the last silently), nesting past the limit, and a lone surrogate
 * spelled as an escape (`"\ud800"`), which the text itself does not hold. The grammar is proven, so
 * this is a tokenizer only: a string is read to its closing quote, `{` and `[` open a level, `}` and
 * `]` close one, and in an object the first string after `{` or `,` is a key. A key, and any string
 * with an escape, is decoded as `JSON.parse` decodes it, so `"a"` and `"a"` are the same key.
 */
function scanParsedJson(text: string): SettingsDocumentCheck {
  const stack: Frame[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '"') {
      let end = i + 1;
      let escaped = false;
      while (text[end] !== '"') {
        if (text[end] === '\\') escaped = true;
        end += text[end] === '\\' ? 2 : 1;
      }
      const top = stack.at(-1);
      const isKey = top !== undefined && top !== null && top.expectKey;
      if (isKey || escaped) {
        const decoded = JSON.parse(text.slice(i, end + 1)) as string;
        if (escaped && LONE_SURROGATE.test(decoded)) return { ok: false, reason: NOT_UTF8 };
        if (isKey) {
          if (top.keys.has(decoded)) {
            return { ok: false, reason: `a settings document names no key twice in one object, and this one names ${quotedKey(decoded)} twice` };
          }
          top.keys.add(decoded);
          top.expectKey = false;
        }
      }
      i = end + 1;
      continue;
    }
    if (c === '{' || c === '[') {
      stack.push(c === '{' ? { keys: new Set(), expectKey: true } : null);
      if (stack.length > STORE_SETTINGS_MAX_DEPTH) {
        return { ok: false, reason: `a settings document nests no deeper than ${STORE_SETTINGS_MAX_DEPTH} levels` };
      }
    } else if (c === '}' || c === ']') {
      stack.pop();
    } else if (c === ',') {
      const top = stack.at(-1);
      if (top) top.expectKey = true;
    }
    i += 1;
  }
  return { ok: true };
}

/** A key as a refusal quotes it: its first {@link QUOTED_KEY_MAX} characters, so a long key does not make a long sentence. */
function quotedKey(key: string): string {
  const characters = [...key];
  return characters.length <= QUOTED_KEY_MAX ? JSON.stringify(key) : `${JSON.stringify(characters.slice(0, QUOTED_KEY_MAX).join(''))}…`;
}

/** A document's revision: the sha256 of its UTF-8 bytes, in lowercase hex. */
export async function settingsRevision(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>));
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
