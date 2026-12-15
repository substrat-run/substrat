import { z } from 'zod';
import { ETAG_HEADER, IF_MATCH_HEADER } from './concurrency.js';
import { processRunStatus, WAIT_DEFAULT_SECONDS, WAIT_MAX_SECONDS } from './declared-wait.js';
import { IDEMPOTENCY_KEY_HEADER, IDEMPOTENCY_KEY_MAX_LENGTH } from './idempotency.js';
import {
  LIST_PAGE_DEFAULT,
  LIST_SORT_PARAM,
  LIST_PAGE_MAX,
  PAGE_LINK_HEADER,
  PAGE_TOTAL_HEADER,
} from './pagination.js';
import { oneSchemaShape } from './schema-shape.js';
import { RATE_LIMIT_HEADER, RATE_LIMIT_POLICY_HEADER, RETRY_AFTER_HEADER } from './rate-limit.js';
import {
  DOCUMENTED_ERROR_CODES,
  type ErrorCode,
  PROBLEM_CATALOG,
  problem,
} from './errors.js';

/**
 * The API-surface artifact (design/api-surface.md): a vertical exports an
 * OPERATION CATALOG — operation name → summary + the SAME Zod schemas its
 * handlers parse — and this builder renders it as an OpenAPI 3.1 document,
 * one path item per operation on the platform's `/api/op/{name}` convention.
 *
 * One schema object is both the runtime validator and the documented contract,
 * so the document cannot drift from the enforcement (decision 22 cashed in).
 * The same build runs in two places on purpose: the vertical serves it live at
 * `/openapi.json`, and `tools/api-diff.mts` writes it to a checked-in
 * `openapi.json` that CI re-emits with `--check` — so a surface change cannot
 * merge without appearing in the PR diff (the D-22 human checkpoint, given the
 * same mechanical home as the permission diff).
 *
 * Zod 4's native `z.toJSONSchema` emits JSON Schema draft 2020-12 — exactly
 * OpenAPI 3.1's schema dialect — so there is no conversion dependency and no
 * second schema language anywhere in the pipeline.
 */

interface ApiOperationFields {
  /** One line, imperative — what invoking this operation does. */
  summary: string;
  /** Optional longer prose (permissions nuance, state-machine rules). */
  description?: string;
  /** Scalar/OpenAPI tag the operation groups under (e.g. 'Leave'). */
  tag?: string;
  /** The request-body schema — the SAME object the handler parses. Omit = no body. */
  input?: z.ZodType;
  /** True when the handler also accepts no body at all (filter-style reads). */
  inputOptional?: boolean;
  /** The response schema, when the vertical declares one (adopted incrementally). */
  output?: z.ZodType;
  /**
   * Where this operation is actually served, when the model declares it.
   *
   * Absent, the document describes the platform's `/api/op/{name}` invoke
   * convention (api-surface.md §2.2) — which was the only shape available
   * before operations declared `http`. Present, the document describes the REST
   * route the server derives from that same declaration, so the document and
   * the router cannot describe different surfaces.
   */
  http?: { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; path: string };
  /**
   * Declared by a paged read (#811). `output` then carries the ENTRY schema, and this
   * builder emits the query parameters and the `{ entries, nextCursor }` envelope —
   * so the wrapper is written once here rather than restated by every list operation.
   */
  /**
   * Declared by an operation participating in optimistic concurrency (#129).
   *
   * Emits the `ETag` response header on every such operation, and on an UNSAFE
   * method additionally the `If-Match` request header plus a 412 response. Per
   * operation rather than document-wide, deliberately: `DOCUMENTED_ERROR_CODES`
   * excludes `precondition_failed` because *"documenting a failure that cannot
   * occur is worse than documenting none"*, and that stays true of every
   * operation which did not declare this.
   */
  concurrency?: { over: string; idFrom: string };
  /**
   * `false` when the operation declared out of request idempotency (#116).
   *
   * Present only as a refusal, matching the declaration: every other unsafe
   * operation honours `Idempotency-Key`, so the header is documented on all of
   * them and this is what removes it from the one that would refuse it. A header
   * documented where it is refused is worse than one documented nowhere — a
   * client reads it and builds a retry it does not have.
   */
  idempotency?: false;
  /**
   * Declared by an operation whose route waits for the process it starts (D-90, `declared-wait.ts`).
   * On a declared route the document then describes the two answers that route gives, the 200
   * `{ outcome: 'done', result, run }` and the 202 `{ outcome: 'accepted', handle, result }` with a
   * `Location`, the `Prefer` header that sets the wait, and once per document the
   * `GET /api/runs/{runId}` status address the 202 points at.
   */
  waits?: { job: string };
  /** Response headers the success carries beside its body (a declared route's `responseHeaders`). */
  responseHeaders?: readonly string[];
  /**
   * Called before sign-in, so the document-wide `security` does not apply: the operation
   * documents `security: []` (an invite preview, whose signed token is its own authority).
   */
  anonymous?: true;
  paged?: {
    /** Present on a handler-composed read: the ENTRY field the cursor walks. */
    sortKey?: string;
    order?: 'asc' | 'desc';
    total?: boolean;
    /**
     * Present on a kernel-composed read (#811): the entity and the vocabulary the
     * caller may choose from. `sortable[0]` is the default sort; each `filterable`
     * column becomes a documented query parameter.
     */
    over?: {
      entity: string;
      sortable: readonly string[];
      filterable?: readonly string[];
    };
  };
}

/** `listId` → `list_id`: path parameters and columns sit either side of this seam. */
function snakeCase(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

/**
 * What the cursor walks, whichever half of `paged` a read declared: the entry
 * field a handler-composed read names, or the default (first) sortable column of
 * a kernel-composed one.
 */
function sortKeyOf(paged: NonNullable<ApiOperationDoc['paged']>): string {
  return paged.sortKey ?? paged.over?.sortable[0] ?? 'the list\'s sort key';
}

/** operation name (module-namespaced, e.g. 'hr/create-employee') → its doc. */
/**
 * One operation's documentation: its fields, and its success status as ONE of `status` (when it
 * is not 200 — a declared route's `201` for a create) or `statuses` (every one, when a declared
 * route answers more than one, `[200, 202]`; #2170). Never both, as `RouteShape` has it.
 */
export type ApiOperationDoc = ApiOperationFields &
  (
    | { status?: 200 | 201 | 202; statuses?: never }
    | { statuses: readonly (200 | 201 | 202)[]; status?: never }
  );

export type ApiCatalog = Record<string, ApiOperationDoc>;

export interface ApiDocumentInfo {
  title: string;
  /** Deterministic — the module manifest's version, never a timestamp. */
  version: string;
  description?: string;
}

/**
 * How a caller authenticates, when it is not a vertical's default (its session cookie, or the
 * issuer's bearer token). `schemes` becomes `components.securitySchemes`, `requirement` the
 * document-wide `security` — the dashboard, for one, takes its session cookie and nothing else.
 */
export interface ApiDocumentSecurity {
  schemes: Record<string, unknown>;
  requirement: Record<string, string[]>[];
}

const VERTICAL_SECURITY: ApiDocumentSecurity = {
  schemes: {
    // The primary path: the vertical's own session cookie. Same-origin
    // try-it (the /api/docs page) rides it automatically — the browser
    // attaches it, so there is nothing to paste.
    session: {
      type: 'apiKey',
      in: 'cookie',
      name: 'sb_session',
      description:
        "The app's session cookie. Instances on the Better-Auth provider use its cookie instead; same-origin requests carry either automatically.",
    },
    // The API-client path: OIDC-configured instances also accept the
    // issuer's own bearer token (vertical-auth's resolve fallback).
    bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
  },
  requirement: [{ session: [] }, { bearer: [] }],
};

/** Where the one problem schema lives in the document, referenced from every failure. */
const PROBLEM_SCHEMA_REF = '#/components/schemas/Problem';
/** A process run's status (D-90), documented once when any declared route waits. */
const RUN_STATUS_SCHEMA_REF = '#/components/schemas/RunStatus';

/**
 * Prose per status. Generated descriptions would read like a type listing; these say
 * what the caller should conclude, which is the half a schema cannot carry.
 */
const ERROR_STATUS_PROSE: Readonly<Record<number, string>> = {
  400: 'Validation failed — the input did not parse against the operation schema.',
  401: 'No session — sign in (or present a bearer token) first.',
  403: 'Refused — the caller lacks the permission this operation checks, or policy forbids it.',
  404: 'Unknown operation, or an entity named in the input does not exist.',
  409: 'Conflicts with current state — an illegal transition, a name already taken, or a record that is immutable now.',
  429: 'Too many requests for this credential or client address. Wait `Retry-After` seconds, then retry.',
  500: 'Internal error. The body carries no `detail`, deliberately — an unreviewed message is not disclosed on a multi-tenant surface.',
  503: 'The deployment cannot serve this — a required platform facility is unconfigured.',
};

/** Component name per documented status — `403` → `#/components/responses/Forbidden`. */
const ERROR_RESPONSE_NAME: Readonly<Record<number, string>> = {
  400: 'ValidationFailed',
  401: 'Unauthenticated',
  403: 'Forbidden',
  404: 'NotFound',
  409: 'Conflict',
  429: 'RateLimited',
  500: 'InternalError',
  503: 'Unavailable',
};

/**
 * The failure half of every operation, derived from the error taxonomy (#113).
 *
 * Bodies are `application/problem+json` (RFC 9457). Both the schema AND the responses
 * themselves live in `components` and are referenced, which is what keeps the
 * checked-in artifact readable: a vertical with 27 operations gains three lines per
 * failure rather than a fully inlined body per failure per operation. `api-diff`'s
 * document is a review artifact, so its signal-to-noise is a real constraint.
 *
 * Every operation currently documents the same set. Narrowing it per operation — a
 * `409` only where a conflict is actually reachable — wants the model layer to own
 * the declaration, and is deferred with it (error-model RFC §6 Q1).
 */
const DOCUMENTED_STATUSES: readonly number[] = [
  ...new Set(DOCUMENTED_ERROR_CODES.map((code) => PROBLEM_CATALOG[code].status)),
].sort((a, b) => a - b);

const ERROR_RESPONSES: Readonly<Record<string, unknown>> = Object.fromEntries(
  DOCUMENTED_STATUSES.map((status) => [
    String(status),
    { $ref: `#/components/responses/${ERROR_RESPONSE_NAME[status]}` },
  ]),
);

/**
 * What a failure carries besides its body, per documented status. Only the 429 has any
 * (#130): the header a client backs off by, foremost.
 */
const ERROR_RESPONSE_HEADERS: Readonly<Record<number, Readonly<Record<string, unknown>>>> = {
  429: {
    [RETRY_AFTER_HEADER]: {
      description: 'Seconds to wait before retrying.',
      schema: { type: 'integer', minimum: 0 },
    },
    [RATE_LIMIT_HEADER]: {
      description: 'The budget that refused: `"<bucket>";r=0;t=<seconds until it resets>`.',
      schema: { type: 'string' },
    },
    [RATE_LIMIT_POLICY_HEADER]: {
      description: 'Every budget the request was counted against: `"<bucket>";q=<limit>;w=<window seconds>`, comma-separated.',
      schema: { type: 'string' },
    },
  },
};

/** The definitions those references point at, written once per document. */
const ERROR_RESPONSE_COMPONENTS: Readonly<Record<string, unknown>> = Object.fromEntries(
  DOCUMENTED_STATUSES.map((status) => {
    const codes = DOCUMENTED_ERROR_CODES.filter((code) => PROBLEM_CATALOG[code].status === status);
    const codeList = codes.map((code) => `\`${code}\``).join(' or ');
    return [
      ERROR_RESPONSE_NAME[status] as string,
      {
        description: `${ERROR_STATUS_PROSE[status]} Carries \`code\`: ${codeList}.`,
        ...(ERROR_RESPONSE_HEADERS[status] ? { headers: ERROR_RESPONSE_HEADERS[status] } : {}),
        content: { 'application/problem+json': { schema: { $ref: PROBLEM_SCHEMA_REF } } },
      },
    ];
  }),
);

/**
 * A Zod schema as a document schema.
 *
 * The per-schema `$schema` key is dropped: OpenAPI 3.1's document-wide dialect IS draft
 * 2020-12, so repeating it on every request body is pure noise.
 *
 * A recursive schema (`z.lazy`) refers to itself, and Zod writes that as `#/$defs/…` when the
 * recursion sits inside the schema, or as `#` when the schema itself is the recursive one. Inside
 * an OpenAPI document `#` is the document root, so either ref resolves to the wrong thing or to
 * nothing. The definitions (and a self-referring root) are hoisted into `components.schemas`
 * (`sink`) under `owner`-scoped names, and every ref is rewritten to point there.
 */
const jsonSchema = (
  schema: z.ZodType,
  io: 'input' | 'output',
  owner: string,
  sink: Record<string, unknown>,
): Record<string, unknown> => {
  const { $schema: _, $defs, ...rest } = oneSchemaShape(
    z.toJSONSchema(schema, { io, target: 'draft-2020-12' }),
  ) as Record<string, unknown> & { $defs?: Record<string, unknown> };
  const root = `${owner}.${io}`;
  let selfReferring = false;
  const rewrite = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(rewrite);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => {
        if (key !== '$ref' || typeof inner !== 'string') return [key, rewrite(inner)];
        if (inner === '#') {
          selfReferring = true;
          return [key, `#/components/schemas/${root}`];
        }
        return inner.startsWith('#/$defs/')
          ? [key, `#/components/schemas/${root}.${inner.slice('#/$defs/'.length)}`]
          : [key, inner];
      }),
    );
  };
  for (const [key, def] of Object.entries($defs ?? {})) sink[`${root}.${key}`] = rewrite(def);
  const body = rewrite(rest) as Record<string, unknown>;
  if (!selfReferring) return body;
  sink[root] = body;
  return { $ref: `#/components/schemas/${root}` };
};

/**
 * The response headers a paged read carries (#829) — documented, because a walk a
 * client cannot discover is a walk that does not exist.
 *
 * `Link` is RFC 8288 and hands over a URL to FOLLOW, so the filters and the page
 * size travel with it and a client never reassembles a query string. Its absence
 * is how the walk ends.
 */
function pageResponseHeaders(withTotal: boolean): Record<string, unknown> {
  return {
    [PAGE_LINK_HEADER]: {
      description:
        'RFC 8288 link to the next page, e.g. `<https://…/customers?limit=20&cursor=01J8Z…>; ' +
        'rel="next"`. Follow it verbatim — it carries this request\'s filters and page ' +
        'size. Absent when the walk is over, so a client stops rather than fetching an ' +
        'empty page.',
      schema: { type: 'string' },
    },
    ...(withTotal
      ? {
          [PAGE_TOTAL_HEADER]: {
            description:
              'Rows matching this request\'s filter — the same `WHERE` the page ran under, ' +
              'never the whole table. A snapshot: rows written mid-walk can make it ' +
              'disagree with the rows eventually seen.',
            schema: { type: 'integer', minimum: 0 },
          },
        }
      : {}),
  };
}

/**
 * The `ETag` a guarded operation answers with (#129) — documented, because a tag a
 * client cannot discover is a precondition it will never send.
 *
 * Worth stating on the READ as loudly as on the write: the read is where a client
 * acquires the tag, so an undocumented one there makes the whole mechanism
 * unreachable however well the write is described.
 */
function etagResponseHeader(): Record<string, unknown> {
  return {
    [ETAG_HEADER]: {
      description:
        "The entity's current version. Send it back as `If-Match` on the next write to " +
        'that entity and the write is refused with 412 if anything changed in between. ' +
        'Opaque — compare it, never parse it.',
      schema: { type: 'string' },
    },
  };
}

/**
 * Render a catalog as an OpenAPI 3.1 document (a plain JSON-able object).
 * Pure and deterministic: same catalog in, byte-identical document out — that
 * is what lets the checked-in artifact double as a drift check.
 */
export function buildOpenApiDocument(
  info: ApiDocumentInfo,
  catalog: ApiCatalog,
  security: ApiDocumentSecurity = VERTICAL_SECURITY,
): Record<string, unknown> {
  const paths: Record<string, unknown> = {};
  /** The definitions recursive schemas hoist out of their operations (see `jsonSchema`). */
  const hoisted: Record<string, unknown> = {};
  /** Whether any declared route waits (D-90): the status address is documented once, then. */
  let anyWaits = false;
  for (const [name, op] of Object.entries(catalog)) {
    const url = op.http ? `/api${op.http.path}` : `/api/op/${name}`;
    const verb = op.http ? op.http.method.toLowerCase() : 'post';
    const operationId = name.replace(/[^a-zA-Z0-9]+/g, '-');
    const inputShape = op.input
      ? (jsonSchema(op.input, 'input', operationId, hoisted) as {
          properties?: Record<string, Record<string, unknown>>;
          required?: string[];
        })
      : undefined;
    // `{listId}` in the path is a path PARAMETER, and OpenAPI requires it
    // declared or the document is invalid — a renderer will not infer it.
    //
    // Its schema is the input property it fills (#1870): `mountOperations` writes the
    // path value over that field and then parses the input, so a `pattern` or
    // `minLength` the field declares IS enforced on the path — and a document saying
    // only `string` understates what the route accepts. A path segment is always text,
    // so a field that is not a plain string keeps `string` rather than advertising a
    // type the segment cannot carry.
    const params: Record<string, unknown>[] = [...url.matchAll(/\{(\w+)\}/g)].map((m) => {
      const name = m[1] as string;
      const declared = inputShape?.properties?.[name];
      return {
        name,
        in: 'path',
        required: true,
        schema: declared?.['type'] === 'string' ? declared : { type: 'string' },
      };
    });
    // A paged read advertises the walk itself (#811). Written here rather than by each
    // operation: the convention is the platform's, so restating it twelve times per
    // vertical is twelve chances to state it differently.
    if (op.paged) {
      params.push(
        {
          name: 'limit',
          in: 'query',
          required: false,
          description: `Page size. Defaults to ${LIST_PAGE_DEFAULT}, capped at ${LIST_PAGE_MAX}.`,
          schema: { type: 'integer', minimum: 1, maximum: LIST_PAGE_MAX, default: LIST_PAGE_DEFAULT },
        },
        {
          name: 'cursor',
          in: 'query',
          required: false,
          description:
            `The previous page's \`nextCursor\`. Keyset over \`${sortKeyOf(op.paged)}\` — ` +
            'exclusive, so no row is repeated. Follow the `Link` header rather than ' +
            'assembling this yourself: a cursor is only valid for the sort that issued it.',
          schema: { type: 'string' },
        },
        {
          name: 'order',
          in: 'query',
          required: false,
          description: 'Walk direction.',
          schema: { type: 'string', enum: ['asc', 'desc'], default: op.paged.order ?? 'asc' },
        },
      );
      // The declared sort vocabulary (#811). Emitted as an enum, so a generated
      // client offers the choices rather than inviting a free string the server
      // will refuse.
      const sortable = op.paged.over?.sortable;
      if (sortable && sortable.length > 1) {
        params.push({
          name: LIST_SORT_PARAM,
          in: 'query',
          required: false,
          description: 'Which declared column to walk.',
          schema: { type: 'string', enum: [...sortable], default: sortable[0] },
        });
      }
      // The declared filters. Equality only, deliberately — see `PagedOver`.
      //
      // A filter the ROUTE already pins is not documented: `GET /lists/{listId}/shares`
      // narrows by `list_id` from the path, so also advertising `?list_id=` would be
      // the same fact stated twice, and would invite a client to send a value the
      // handler overrides. Same rule the builder already applies to a `const` input
      // field, matched across the snake_case/camelCase seam the columns and the path
      // sit on either side of.
      const pinnedByPath = new Set(params.map((p) => snakeCase(p['name'] as string)));
      for (const column of op.paged.over?.filterable ?? []) {
        if (pinnedByPath.has(column)) continue;
        params.push({
          name: column,
          in: 'query',
          required: false,
          description: `Only entries whose \`${column}\` equals this.`,
          schema: { type: 'string' },
        });
      }
    }
    // #129: the precondition header, on an UNSAFE method only. On a `GET`,
    // `If-Match` means a conditional READ in HTTP and the mount deliberately does
    // not forward it — documenting it there would advertise a behaviour the server
    // does not implement.
    if (op.concurrency && op.http && op.http.method !== 'GET') {
      params.push({
        name: IF_MATCH_HEADER,
        in: 'header',
        required: false,
        description:
          'The `ETag` you received when you read this entity. The write is refused with ' +
          '412 if the entity changed since — re-read and re-apply rather than retrying ' +
          'with the new tag, which would overwrite whatever caused the refusal. `*` ' +
          'means "it must already exist".',
        schema: { type: 'string' },
      });
    }
    // #116: the retry token, on an UNSAFE method and unless the operation declared
    // out. Documented on every such operation rather than per declaration, because
    // that IS the surface — there is nothing to opt into, and a client that has to
    // discover which writes are retryable will assume none of them are.
    if (op.http && op.http.method !== 'GET' && op.idempotency !== false) {
      params.push({
        name: IDEMPOTENCY_KEY_HEADER,
        in: 'header',
        required: false,
        description:
          'A token of your choosing identifying this request. Send the SAME token when ' +
          'retrying and the original response is replayed instead of the work being done ' +
          'again; the reply carries `Idempotency-Replayed: true` when it was. Reusing a ' +
          'token for a different request is refused with 409. Remembered for 24 hours.',
        schema: { type: 'string', maxLength: IDEMPOTENCY_KEY_MAX_LENGTH },
      });
    }
    // D-90: how long a route declared to wait waits, the caller's to say. Only on a declared
    // route, the one the host mounts the wait on; the `/api/op/{name}` convention answers at once.
    const waits = op.waits !== undefined && op.http !== undefined;
    if (waits) {
      anyWaits = true;
      params.push({
        name: 'Prefer',
        in: 'header',
        required: false,
        description:
          `How long to wait for the process this call starts (RFC 7240): \`wait=N\` seconds, at most ` +
          `${WAIT_MAX_SECONDS}, or \`respond-async\` for no wait. ${WAIT_DEFAULT_SECONDS} seconds when ` +
          'absent. A process that has not ended by then is answered 202, to be followed at its ' +
          '`Location`.',
        schema: { type: 'string' },
      });
    }
    // A GET or DELETE carries its input in the QUERY STRING, and the document has to
    // say so (#830). It used to emit every input field as a `requestBody` regardless of
    // verb, so a paged read documented `limit`/`cursor` twice — once as the parameters
    // this builder adds, once inside a JSON body — and documented `q`, `status` and the
    // rest ONLY as body properties. A client generated from that could not discover the
    // filters at all, and the one calling convention that works (`?q=…&limit=100`) did
    // not appear anywhere in the document.
    //
    // The split is not a new declaration: `mountOperations` already decides it, and
    // decides it by VERB — `takesBody = POST | PUT | PATCH`, everything else reads
    // `c.req.query()`. Mirroring that rule here is what keeps the document and the router
    // describing one surface, which is the whole point of deriving both from the model.
    const takesBody = verb === 'post' || verb === 'put' || verb === 'patch';
    if (!takesBody && inputShape) {
      const named = new Set(params.map((p) => p['name'] as string));
      const shape = inputShape;
      const required = new Set(shape.required ?? []);
      for (const [field, fieldSchema] of Object.entries(shape.properties ?? {})) {
        // Already stated: a path parameter, or one of the paged trio the input restates
        // (`limit`/`cursor` are declared by the operation AND added above). Emitting it
        // twice is the wart #823 acknowledged; deduping by name is the whole fix.
        if (named.has(field)) continue;
        // A single-valued literal is SUPPLIED BY THE ROUTE, not chosen by the caller —
        // `mountOperations` pins it and overrides whatever arrived. Documenting it as a
        // query parameter would invite a client to send a value that cannot matter.
        if ('const' in fieldSchema) continue;
        params.push({
          name: field,
          in: 'query',
          required: required.has(field),
          schema: fieldSchema,
        });
      }
    }
    const success = {
      description: op.paged
        ? op.paged.total
          ? 'One page of results. The walk is in the response headers.'
          : 'One page of results. The walk is in the response headers.'
        : 'The operation result.',
      // A page's BODY is the entries, and the walk rides in headers (#829).
      // Wrapping the body renamed a live endpoint's response, which made
      // adopting paging a breaking change for consumers a vertical cannot see —
      // and could not be done at all for the list reads whose published shape
      // was a bare array. In headers the body is what it always was.
      ...(op.paged || op.concurrency || op.responseHeaders?.length
        ? {
            headers: {
              ...(op.paged ? pageResponseHeaders(op.paged.total === true) : {}),
              ...(op.concurrency ? etagResponseHeader() : {}),
              ...Object.fromEntries(
                (op.responseHeaders ?? []).map((name) => [name, { schema: { type: 'string' } }]),
              ),
            },
          }
        : {}),
      ...(op.output
        ? {
            content: {
              'application/json': {
                schema: jsonSchema(
                  op.paged ? z.array(op.output) : op.output,
                  'output',
                  operationId,
                  hoisted,
                ),
              },
            },
          }
        : {}),
    };
    // D-90: a route declared to wait answers its result inside the outcome, beside the run.
    const result = waits && op.output ? jsonSchema(op.output, 'output', operationId, hoisted) : {};
    const answered = waits
      ? {
          '200': {
            description: 'The process this call started has ended, or the call started none (`run` is then null).',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    outcome: { const: 'done' },
                    result,
                    run: { oneOf: [{ $ref: RUN_STATUS_SCHEMA_REF }, { type: 'null' }] },
                  },
                  required: ['outcome', 'result', 'run'],
                  additionalProperties: false,
                },
              },
            },
          },
          '202': {
            description:
              'The process has not ended within the wait. `result` is the call’s own, committed ' +
              'already; follow the run at `Location` until its `status` is no longer `running`.',
            headers: { Location: { description: 'The run’s status address.', schema: { type: 'string' } } },
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { outcome: { const: 'accepted' }, handle: { type: 'string' }, result },
                  required: ['outcome', 'handle', 'result'],
                  additionalProperties: false,
                },
              },
            },
          },
        }
      : Object.fromEntries((op.statuses ?? [op.status ?? 200]).map((status) => [String(status), success]));
    const existing = (paths[url] ?? {}) as Record<string, unknown>;
    paths[url] = {
      ...existing,
      [verb]: {
        operationId,
        summary: op.summary,
        ...(params.length > 0 ? { parameters: params } : {}),
        ...(op.description ? { description: op.description } : {}),
        ...(op.tag ? { tags: [op.tag] } : {}),
        ...(op.anonymous ? { security: [] } : {}),
        // Only for a verb that carries one. A `requestBody` on a GET describes a call
        // nobody can make: the mount never reads a body there, so a client that sent one
        // would be ignored (#830).
        ...(op.input && takesBody
          ? {
              requestBody: {
                required: !op.inputOptional,
                content: { 'application/json': { schema: jsonSchema(op.input, 'input', operationId, hoisted) } },
              },
            }
          : {}),
        responses: {
          ...answered,
          ...ERROR_RESPONSES,
          // #129: the 412 joins the documented set for THIS operation only —
          // `precondition_failed` is excluded from `DOCUMENTED_ERROR_CODES`
          // precisely so it appears where it can occur and nowhere else.
          ...(op.concurrency && op.http && op.http.method !== 'GET'
            ? {
                '412': {
                  description:
                    'The entity changed since the `ETag` you sent as `If-Match`. Carries ' +
                    '`code`: `precondition_failed`.',
                  content: { 'application/problem+json': { schema: { $ref: PROBLEM_SCHEMA_REF } } },
                },
              }
            : {}),
        },
      },
    };
  }
  if (anyWaits) {
    paths['/api/runs/{runId}'] = {
      get: {
        operationId: 'run-status',
        summary: 'Read a process run a call declared to wait started',
        description:
          'Readable by the person who started the run, and by whoever holds the job’s start key on ' +
          'the entity it holds; to anyone else the run does not exist (404).',
        parameters: [{ name: 'runId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': {
            description: 'Where the run is.',
            content: { 'application/json': { schema: { $ref: RUN_STATUS_SCHEMA_REF } } },
          },
          ...ERROR_RESPONSES,
        },
      },
    };
  }
  return {
    openapi: '3.1.0',
    info,
    paths,
    components: {
      // One problem schema, referenced by every failure response above — the same
      // object `toProblem` builds and validates, so the documented failure shape
      // cannot drift from the emitted one.
      schemas: {
        Problem: jsonSchema(problem, 'output', 'Problem', hoisted),
        ...(anyWaits ? { RunStatus: jsonSchema(processRunStatus, 'output', 'RunStatus', hoisted) } : {}),
        ...hoisted,
      },
      responses: ERROR_RESPONSE_COMPONENTS,
      securitySchemes: security.schemes,
    },
    security: security.requirement,
  };
}

/**
 * The API catalog, derived from the declared operations.
 *
 * Every field `ApiOperationDoc` needs — summary, input, output — is already on
 * the operation, declared once and compile-checked there. Writing the catalog by
 * hand is the same duplication as writing the route table by hand, and drifts
 * the same way: Meridian's catalog is 226 lines and Manyfold's 184, all of it
 * restating what the model says.
 *
 * **Why not Hono's OpenAPI support.** It would make the document a function of
 * the route registration rather than of the model, and route registration is
 * itself derived from the model — so the document would be derived from a
 * derivation, one step further from the thing a human approved. It also needs
 * the Zod schemas passed in anyway, which is the part we already have. The
 * usual reason to reach for it is that it gives you validation middleware for
 * free; we do not need that, because `input` IS the schema the handler parses.
 *
 * `tag` and `description` are prose, so they are supplied — the same split as
 * permission descriptions in `manifestOperations`.
 */
export function apiCatalogFrom(
  operations: Readonly<Record<string, object>>,
  prose: Readonly<Record<string, { tag?: string; description?: string }>> = {},
): ApiCatalog {
  const catalog: ApiCatalog = {};
  for (const name of Object.keys(operations).sort()) {
    const op = operations[name] as {
      summary?: unknown;
      input?: z.ZodType;
      inputOptional?: boolean;
      output?: z.ZodType;
    };
    if (typeof op?.summary !== 'string') continue;
    const extra = prose[name] ?? {};
    catalog[name] = {
      summary: op.summary,
      ...(extra.tag ? { tag: extra.tag } : {}),
      ...(extra.description ? { description: extra.description } : {}),
      ...(op.input ? { input: op.input } : {}),
      ...(op.inputOptional ? { inputOptional: true } : {}),
      ...(op.output ? { output: op.output } : {}),
      ...((op as { http?: ApiOperationDoc['http'] }).http
        ? { http: (op as { http: NonNullable<ApiOperationDoc['http']> }).http }
        : {}),
      ...((op as { paged?: ApiOperationDoc['paged'] }).paged
        ? { paged: (op as { paged: NonNullable<ApiOperationDoc['paged']> }).paged }
        : {}),
      ...((op as { concurrency?: ApiOperationDoc['concurrency'] }).concurrency
        ? {
            concurrency: (op as { concurrency: NonNullable<ApiOperationDoc['concurrency']> })
              .concurrency,
          }
        : {}),
      ...((op as { waits?: ApiOperationDoc['waits'] }).waits
        ? { waits: { job: (op as { waits: NonNullable<ApiOperationDoc['waits']> }).waits.job } }
        : {}),
      ...((op as { idempotency?: unknown }).idempotency === false
        ? { idempotency: false as const }
        : {}),
    };
  }
  return catalog;
}
