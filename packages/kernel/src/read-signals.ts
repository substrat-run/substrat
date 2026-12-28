/**
 * The signal socket's words and limits (#4361 row 6, RFC live-client §4 and §8).
 *
 * A page opens one socket per scope at `GET /api/reads` with an upgrade, and names the reads it shows
 * (`watch`) and the token of each answer it holds (`have`). The scope tells it which read to ask for
 * again (`stale`) and how far it may trust the socket for each (`watching`). No data crosses it: every
 * answer is still an ordinary `POST /api/reads`.
 *
 * Messages after the handshake go to the scope object and never pass the app's worker, so the worker
 * hands the object its read table at the handshake (`ReadTable`): which reads a page may watch and how
 * each one's input is shaped. `shapeReadInput` is that shaping, used by the batch route and by the
 * object alike, so a watched read is run exactly as the page's next ask will run it.
 */
import { LIST_SORT_PARAM, listPageQuery, substratError, z } from '@substrat-run/contracts';
import type { LiveMark } from './read-filter.js';

/** The exchange's number, the same as the batch's (`READS_VERSION` in vertical-host). */
export const READ_SIGNALS_VERSION = 1;

export interface ReadSignalLimits {
  /** Watches on one socket. Past it a watch is told `poll`. */
  readonly watches: number;
  /** Bytes of one watch's input, as JSON. Past it the watch is told `poll`. */
  readonly inputBytes: number;
  /** Bytes of a socket's whole watch list as kept with it. Past it a new watch is told `poll`. */
  readonly listBytes: number;
  /** Bytes of one message from a page. Past it the socket is closed. */
  readonly messageBytes: number;
  /** How long a socket lives. The page opens another one. */
  readonly lifeMs: number;
  /** The shortest time between two passes: commits before a pass share it. */
  readonly passEveryMs: number;
  /** Sockets one person may hold on one scope. */
  readonly socketsPerPerson: number;
  /** A turn, counted in rows read. A read that costs more is not run on a commit. */
  readonly turnRows: number;
  /** Rows a person's own asks may SHOW in a minute: new watches and a `have` that needs a run (#4580). */
  readonly personRowsPerMinute: number;
  /**
   * Rows a person's own asks may make the scope LOOK AT in a minute (#4580), counted by the host, never
   * from an answer's size. The bound on what a person costs the scope: a page that counts its `total`
   * looks at the whole list and shows a page, a smaller page or an answer that is no list shows less,
   * and an error shows one. Set above the §8 load of one person on a large list, about 400 000 a round.
   */
  readonly personRowsReadPerMinute: number;
}

export const READ_SIGNAL_LIMITS: ReadSignalLimits = {
  watches: 32,
  inputBytes: 2_048,
  listBytes: 12_288,
  messageBytes: 32_768,
  lifeMs: 300_000,
  passEveryMs: 250,
  socketsPerPerson: 8,
  turnRows: 2_000,
  personRowsPerMinute: 500_000,
  personRowsReadPerMinute: 4_000_000,
};

/**
 * The setting that turns signals on in a scope (RFC live-client §4): the uploader binds it, with
 * `READ_SIGNALS_ON`, on every app's script unless the control plane's `VERTICAL_READ_SIGNALS` is `off` or
 * names other apps, and `substrat serve` on every app it serves (K-78). Unset (a platform worker's own
 * scopes, or an app the setting left out), the socket answers `501` and pages poll.
 */
export const READ_SIGNALS_BINDING = 'SUBSTRAT_READ_SIGNALS';
export const READ_SIGNALS_ON = 'on';

/**
 * How the scope closes a signal socket, and what the page does next. A close code is all a browser
 * sees of a refused handshake, so each one says what to do.
 */
export const READ_SIGNAL_CLOSE = {
  /** The socket's time is up, or the scope moved or was rewound: open another one. */
  again: 4000,
  /** Signals are off here, or the scope is suspended: poll. */
  poll: 4001,
  /** The page speaks another `v`: keep what is shown, and reload when the person may. */
  reload: 4002,
  /** The person holds the most sockets allowed on this scope: poll. */
  tooMany: 4429,
} as const;

/** How one declared read's input is shaped, as the app's worker declares it. */
export interface ReadShape {
  readonly paged: boolean;
  readonly takesInput: boolean;
  /** Fields the model pins to one value, which no caller may set. */
  readonly pinned?: Readonly<Record<string, unknown>>;
  /** The entitlement the read's module needs, where it needs one. Set by the host, never the app. */
  readonly entitlement?: string;
}

/** The reads a page may watch on a socket, by operation. A read missing here is told `poll`. */
export type ReadTable = Readonly<Record<string, ReadShape>>;

const readShape = z.object({
  paged: z.boolean(),
  takesInput: z.boolean(),
  pinned: z.record(z.string(), z.unknown()).optional(),
  entitlement: z.string().min(1).optional(),
}).strict();

export const readTableSchema = z.record(z.string().min(1).max(200), readShape);

/** The input a read is run with: the page's, with the pinned fields over it, and a paged read's page trio parsed. */
export function shapeReadInput(shape: Pick<ReadShape, 'paged' | 'takesInput' | 'pinned'>, sent: Readonly<Record<string, unknown>> | undefined): unknown {
  const input = { ...sent, ...shape.pinned };
  if (!shape.paged) return shape.takesInput ? withoutRowCursors(input) : undefined;
  if (input['cursor'] !== undefined) {
    throw substratError('validation_failed', 'a read asked for in a batch takes `pages`, never a cursor');
  }
  // The page trio comes from the platform, with the one schema the routes parse it with (#811).
  const page = listPageQuery.parse({ limit: input['limit'], order: input['order'] });
  const { order: _order, ...rest } = input;
  return withoutRowCursors({
    ...rest,
    limit: page.limit,
    ...(page.order === undefined ? {} : { order: page.order }),
    ...(input[LIST_SORT_PARAM] === undefined ? {} : { sort: input[LIST_SORT_PARAM] }),
  });
}

/** `rowCursors` is the platform's own field on a page's answer, never an input. */
function withoutRowCursors(input: Record<string, unknown>): Record<string, unknown> {
  if (!('rowCursors' in input)) return input;
  const { rowCursors: _internal, ...rest } = input;
  return rest;
}

const watchItem = z.object({
  id: z.string().min(1).max(64),
  operation: z.string().min(1).max(200),
  input: z.record(z.string(), z.unknown()).optional(),
  pages: z.number().int().min(1).max(50).optional(),
  have: z.string().min(1).max(128).optional(),
});

/** What a page says. Unknown fields are ignored, so a later version may add some. */
export const pageSignalSchema = z.object({
  v: z.number().int(),
  watch: z.array(watchItem).max(64).optional(),
  unwatch: z.array(z.string().min(1).max(64)).max(64).optional(),
  have: z.array(z.object({ id: z.string().min(1).max(64), token: z.string().min(1).max(128) })).max(64).optional(),
});

export type PageSignal = z.infer<typeof pageSignalSchema>;
export type WatchRequest = z.infer<typeof watchItem>;

/** What the scope says. */
export type ScopeSignal =
  | { readonly v: typeof READ_SIGNALS_VERSION; readonly watching: readonly { readonly id: string; readonly live: LiveMark }[] }
  | { readonly v: typeof READ_SIGNALS_VERSION; readonly stale: readonly string[] };
