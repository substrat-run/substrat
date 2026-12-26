/**
 * The Zod→TypeScript printer, tested against schemas directly.
 *
 * This exists because `pnpm lint:client --check` cannot catch what is wrong here.
 * That gate re-emits and compares, so it catches a client that fell BEHIND its
 * model — the drift that left demos/todo unable to page or search for two
 * releases. It cannot catch a printer that has been confidently mis-spelling
 * `z.array(z.union([...]))` since the day it was written: the emitted file and the
 * re-emitted file agree perfectly, and both are wrong.
 *
 * So the assertions are exact strings, for the same reason `emit-sql.test.ts`
 * gives: what this emits reaches a browser as the only type an app has for its own
 * API, and a change in it should be impossible to make without seeing it here.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineAuthRoutes, defineEntities, defineOperations } from '@substrat-run/contracts';
import { ClientEmitError, methodName, renderClient, tsTypeOf } from '../src/index.js';

describe('printing a schema', () => {
  it('spells the primitives', () => {
    expect(tsTypeOf(z.string())).toBe('string');
    expect(tsTypeOf(z.number())).toBe('number');
    expect(tsTypeOf(z.boolean())).toBe('boolean');
    expect(tsTypeOf(z.bigint())).toBe('bigint');
    expect(tsTypeOf(z.unknown())).toBe('unknown');
    expect(tsTypeOf(z.object({ kind: z.never().optional() }))).toBe('{ kind?: never }');
  });

  it('ignores refinements — a checked string is still a string', () => {
    // `.email()` narrows what the SERVER accepts, not what TypeScript can say.
    expect(tsTypeOf(z.string().email())).toBe('string');
    expect(tsTypeOf(z.number().int().positive().max(200))).toBe('number');
  });

  it('looks through a brand', () => {
    // `moneyAmount` is `z.string().regex(…).brand<'MoneyAmount'>()`. A brand is a
    // type-level marker with no runtime wrapper, and the client cannot carry it.
    expect(tsTypeOf(z.string().regex(/^\d+$/).brand<'MoneyAmount'>())).toBe('string');
  });

  it('takes a pipe from its INPUT side, which is what a caller supplies', () => {
    expect(tsTypeOf(z.coerce.number())).toBe('number');
  });
});

describe('optionality', () => {
  it('spells an optional property `a?: T`, never `a?: T | undefined`', () => {
    // Both halves say the same thing, and printing both reads as though they might
    // differ. This regressed once during development and nothing else would catch it.
    expect(tsTypeOf(z.object({ limit: z.number().optional() }))).toBe('{ limit?: number }');
  });

  it('keeps `| null` on a property, because null is a value the server can send', () => {
    expect(tsTypeOf(z.object({ note: z.string().nullable() }))).toBe('{ note: string | null }');
    expect(tsTypeOf(z.object({ note: z.string().nullish() }))).toBe('{ note?: string | null }');
  });

  it('treats a defaulted field as optional TO THE CALLER', () => {
    // `startConditionReportInput.templateKey` is exactly this: the caller may omit it
    // and the handler fills it in, so a required property would be a lie.
    expect(tsTypeOf(z.object({ key: z.string().default('x') }))).toBe('{ key?: string }');
  });

  it('spells optionality with no key to hang it on as a union', () => {
    expect(tsTypeOf(z.array(z.string().optional()))).toBe('(string | undefined)[]');
  });
});

describe('composites', () => {
  it('parenthesises a union inside an array', () => {
    // `A | B[]` and `(A | B)[]` are different types, and the second is the one meant.
    expect(tsTypeOf(z.array(z.union([z.string(), z.number()])))).toBe('(string | number)[]');
  });

  it('parenthesises an object inside an array', () => {
    expect(tsTypeOf(z.array(z.object({ id: z.string() })))).toBe('{ id: string }[]');
  });

  it('spells a record', () => {
    expect(tsTypeOf(z.record(z.string(), z.number()))).toBe('Record<string, number>');
  });

  it('spells an enum and a literal as a union of literals', () => {
    expect(tsTypeOf(z.enum(['open', 'closed']))).toBe('"open" | "closed"');
    expect(tsTypeOf(z.literal('workorder'))).toBe('"workorder"');
    expect(tsTypeOf(z.literal(3))).toBe('3');
  });

  it('de-duplicates a union', () => {
    expect(tsTypeOf(z.union([z.string(), z.string(), z.number()]))).toBe('string | number');
  });

  it('spells a discriminated union as its arms', () => {
    const content = z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('checklist'), sections: z.array(z.string()) }),
      z.object({ kind: z.literal('document'), documentType: z.string() }),
    ]);
    expect(tsTypeOf(content)).toBe(
      '{ kind: "checklist"; sections: string[] } | { kind: "document"; documentType: string }',
    );
  });

  it('spells an empty object as Record<string, never>', () => {
    // `{}` in TypeScript means "anything but null", which is the opposite of the truth.
    expect(tsTypeOf(z.object({}))).toBe('Record<string, never>');
  });

  it('nests', () => {
    expect(tsTypeOf(z.object({ a: z.object({ b: z.array(z.boolean()) }) }))).toBe(
      '{ a: { b: boolean[] } }',
    );
  });
});

describe('naming a schema', () => {
  const item = z.object({ id: z.string(), text: z.string() });

  it('prints a named schema by IDENTITY, not by shape', () => {
    const named = new Map<unknown, string>([[item, 'Item']]);
    expect(tsTypeOf(item, named)).toBe('Item');
    expect(tsTypeOf(z.array(item), named)).toBe('Item[]');
    expect(tsTypeOf(z.object({ results: z.array(item) }), named)).toBe('{ results: Item[] }');
  });

  it('leaves a structurally identical schema inline', () => {
    // Two entities that happen to share a shape stay two names, and an inline object
    // that happens to match an entity stays inline — which is what the model said.
    const named = new Map<unknown, string>([[item, 'Item']]);
    const lookalike = z.object({ id: z.string(), text: z.string() });
    expect(tsTypeOf(lookalike, named)).toBe('{ id: string; text: string }');
  });
});

describe('refusing what it cannot spell', () => {
  it('raises rather than answering `unknown`', () => {
    // `z.preprocess` infers an input of `unknown` BY CONSTRUCTION — which is why
    // engine-protocol hand-writes `ProtocolTemplateContentInput` beside it. A
    // generator that answered `unknown` here would hand the app a green light over a
    // type it never checked.
    const preprocessed = z.preprocess((v) => v, z.object({ kind: z.string() }));
    expect(() => tsTypeOf(preprocessed)).toThrow(ClientEmitError);
  });

  it('names the field, so the diagnostic points at the model', () => {
    const preprocessed = z.preprocess((v) => v, z.string());
    expect(() => tsTypeOf(z.object({ content: preprocessed }))).toThrow(/schema\.content/);
  });
});

describe('naming a client method', () => {
  it('drops the vertical’s own prefix and camel-cases the rest', () => {
    expect(methodName('todo/create-list', 'todo')).toBe('createList');
    expect(methodName('bike-shop/start-condition-report', 'bike-shop')).toBe('startConditionReport');
  });

  it('KEEPS a composed engine’s prefix', () => {
    // Callout binds workorder/get, protocol/get and invoicing/get at three URLs. A
    // client with one `get()` would reach whichever bag was read last, and renaming an
    // engine's operation to suit a vertical's client is not a vertical's call.
    expect(methodName('workorder/get', 'callout')).toBe('workorderGet');
    expect(methodName('protocol/get', 'callout')).toBe('protocolGet');
    expect(methodName('invoicing/export', 'callout')).toBe('invoicingExport');
  });
});

// ---------------------------------------------------------------------------
// The whole client.
// ---------------------------------------------------------------------------

const entities = defineEntities({
  note: {
    table: 'demo_notes',
    fields: z.object({
      id: z.string(),
      body: z.string(),
      pinned: z.number(),
      created_at: z.string(),
    }),
  },
});

const operations = defineOperations(entities, ['note:write'] as const)({
  'demo/create-note': {
    summary: 'Write a note',
    permission: 'note:write',
    input: z.object({ body: z.string() }),
    output: entities.note.fields,
    http: { method: 'POST', path: '/notes' },
  },
  'demo/list-notes': {
    summary: 'The notes',
    permission: 'note:write',
    input: z.object({ limit: z.number().int().optional(), cursor: z.string().optional() }),
    output: entities.note.fields,
    paged: { sortKey: 'id', total: true },
    http: { method: 'GET', path: '/notes' },
  },
  'demo/pin-note': {
    summary: 'Pin a note',
    permission: 'note:write',
    input: z.object({ noteId: z.string(), pinned: z.boolean() }),
    output: entities.note.fields,
    http: { method: 'POST', path: '/notes/{noteId}/pin' },
  },
});

const config = {
  model: 'model.ts',
  entities: 'entities',
  operations: 'operations',
  out: 'api.generated.ts',
  name: 'Demo',
} as const;

const render = (ops: Record<string, unknown> = operations) =>
  renderClient('demos/demo', config, 'model.ts', entities, ops, {});

describe('rendering a client', () => {
  const out = render();

  it('prints a named recursive response through its lazy child', () => {
    interface Tree { label: string; children: Tree[] }
    const tree: z.ZodType<Tree> = z.object({ label: z.string(), children: z.array(z.lazy(() => tree)) });
    const printed = renderClient('demos/demo', { ...config, schemas: { Tree: 'tree' } }, 'model.ts', {}, {
      'demo/read-tree': {
        summary: 'Read a tree', input: z.object({}), output: z.object({ root: tree.nullable() }),
        http: { method: 'GET', path: '/tree' },
      },
    }, { tree });
    expect(printed).toContain('export interface Tree {\n  label: string;\n  children: Tree[];\n}');
    expect(printed).toContain('root: Tree | null');
  });

  it('declares an interface per entity, from its fields', () => {
    expect(out).toContain(
      'export interface Note {\n  id: string;\n  body: string;\n  pinned: number;\n  created_at: string;\n}',
    );
  });

  it('types a method from the operation’s own input and output', () => {
    expect(out).toContain('createNote(input: { body: string }): Promise<Note>;');
  });

  it('wraps a paged read, and only a paged read', () => {
    // `limit` is declared by the read, so only the platform's `order` is added to it.
    expect(out).toContain(
      'listNotes(input: { limit?: number; cursor?: string; order?: "asc" | "desc" }): Promise<Paged<Note>>;',
    );
    expect(out).toContain('export interface Paged<T>');
    expect(out).toContain('follow<T>(next: string): Promise<Paged<T>>;');
  });

  it('types `sort` as the declared sortable columns, and a read with no input of its own takes none', () => {
    const printed = render({
      'demo/notes': {
        summary: 'The notes',
        output: entities.note.fields,
        paged: { over: { entity: 'note', sortable: ['created_at', 'body'] } },
        http: { method: 'GET', path: '/notes' },
      },
    });
    expect(printed).toContain(
      'notes(input?: { limit?: number; order?: "asc" | "desc"; sort?: "created_at" | "body" }): Promise<Paged<Note>>;',
    );
    expect(printed).toContain('notes: (input?: Args) =>\n      page("/notes", "GET", undefined, input)');
  });

  it('carries the summary and the route into the doc comment', () => {
    expect(out).toContain('* `POST /notes/{noteId}/pin` — `demo/pin-note`');
  });

  it('sends a write’s remaining fields as a BODY and a read’s as a QUERY', () => {
    // Which side a field lands on is not cosmetic: it has to match what
    // `mountOperations` reads on the other end, which is the only reason this is
    // derivable at all.
    expect(out).toContain('send("/notes", "POST", input, undefined)');
    expect(out).toContain('send(`/notes/${encodeURIComponent(String(input.noteId))}/pin`, "POST", omit(input, ["noteId"]), undefined)');
    expect(out).toContain('page("/notes", "GET", undefined, input)');
  });

  it('emits no imports at all', () => {
    // The app is a separate Vite package that depends on neither contracts nor zod.
    expect(out).not.toMatch(/^\s*import\s/m);
  });

  it('names the producer and the source in a header', () => {
    expect(out.split('\n')[0]).toBe(
      '// GENERATED by tools/client-emit.mts from model.ts — do not edit by hand.',
    );
  });

  it('is deterministic — the same model renders the same bytes', () => {
    expect(render()).toBe(out);
  });

  it('#2170: repeats an array query field and hands back named headers, emitting neither runtime for a client that declares neither', () => {
    const printed = render({
      'demo/read-logs': {
        summary: 'Logs', input: z.object({ service: z.array(z.string()).optional() }), output: z.array(z.string()),
        http: { method: 'GET', path: '/logs' }, responseHeaders: ['x-incomplete'],
      },
    });
    expect(printed).toContain('readLogs(input: { service?: string[] }): Promise<{ body: string[]; headers: Headers }>;');
    expect(printed).toContain('withHeaders(["x-incomplete"], "/logs", "GET", undefined, input)');
    expect(printed).toContain('if (Array.isArray(v)) for (const each of v) params.append(k, String(each));');
    expect(out).not.toContain('Array.isArray(v)');
    expect(out).not.toContain('withHeaders');
  });

  it('a refusal whose body is not JSON (an edge’s HTML page) is still an ApiError carrying its status', async () => {
    const { stripTypeScriptTypes } = await import('node:module');
    const url = `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(out, { mode: 'transform' })).toString('base64')}`;
    const { createClient, ApiError } = (await import(url)) as {
      createClient(o: { fetch: typeof fetch }): { createNote(i: { body: string }): Promise<unknown> };
      ApiError: new (...a: never[]) => Error & { status: number };
    };
    const client = createClient({ fetch: async () => new Response('<html>502</html>', { status: 502, statusText: 'Bad Gateway' }) });
    const err = await client.createNote({ body: 'x' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 502, message: 'Bad Gateway' });
  });
});

describe('an operation declared to wait (D-90)', () => {
  const waiting = {
    ...operations,
    'demo/review-note': {
      summary: 'Review a note',
      permission: 'note:write',
      input: z.object({ noteId: z.string() }),
      output: entities.note.fields,
      http: { method: 'POST', path: '/notes/{noteId}/review' },
      waits: { job: 'review' },
    },
  };
  const printed = render(waiting);
  const note = { id: 'n1', body: 'b', pinned: 0, created_at: 't' };
  const runOf = (status: string) => ({ id: 'r1', job: 'review', status, startedAt: 't0', endedAt: status === 'running' ? null : 't1' });

  it('answers its result and the run’s end, and emits none of it for a client with no such operation', () => {
    expect(printed).toContain('reviewNote(input: { noteId: string }): Promise<Waited<Note>>;');
    expect(printed).toContain('waited(`/notes/${encodeURIComponent(String(input.noteId))}/review`, "POST", omit(input, ["noteId"]), undefined)');
    const plain = render();
    expect(plain).not.toContain('Waited');
    expect(plain).not.toContain('runPollMs');
  });

  it.each([
    ['a 200 as it came', [{ status: 200, body: { outcome: 'done', result: note, run: runOf('done') } }], 'done', []],
    [
      'a 202 by following its status address, on this client’s own origin, until the run ends',
      [
        { status: 202, body: { outcome: 'accepted', handle: 'r1', result: note }, location: 'https://api.example/api/runs/r1' },
        { status: 200, body: runOf('running') },
        { status: 200, body: runOf('failed') },
      ],
      'failed',
      ['/api/runs/r1', '/api/runs/r1'],
    ],
  ])('takes %s', async (_, answers, ended, followed) => {
    const { stripTypeScriptTypes } = await import('node:module');
    const url = `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(printed, { mode: 'transform' })).toString('base64')}`;
    const { createClient } = (await import(url)) as {
      createClient(o: { fetch: typeof fetch; runPollMs: number }): { reviewNote(i: { noteId: string }): Promise<unknown> };
    };
    const asked: string[] = [];
    const queue = [...answers];
    const client = createClient({
      runPollMs: 1,
      fetch: async (input) => {
        asked.push(String(input));
        const next = queue.shift() as { status: number; body: unknown; location?: string };
        return new Response(JSON.stringify(next.body), { status: next.status, headers: next.location ? { location: next.location } : {} });
      },
    });
    expect(await client.reviewNote({ noteId: 'n1' })).toEqual({ result: note, run: runOf(ended) });
    expect(asked).toEqual(['/api/notes/n1/review', ...followed]);
  });

  it('refuses one that is also concurrency-checked, which it cannot follow yet', () => {
    expect(() =>
      render({ 'demo/review-note': { ...waiting['demo/review-note'], concurrency: { over: 'note', idFrom: 'noteId' } } }),
    ).toThrow(/`waits` cannot be combined with a concurrency-checked operation/);
  });
});

describe('reads, as data (#4361)', () => {
  const guarded = {
    ...operations,
    'demo/get-note': { ...operations['demo/create-note'], http: { method: 'GET', path: '/notes/{id}' }, input: z.object({ id: z.string() }), concurrency: { over: 'note', idFrom: 'id' } },
  };

  it('names every GET and no write, and marks the ones a batch cannot carry', () => {
    const out = render(guarded);
    const block = out.slice(out.indexOf('export const reads = {'), out.indexOf('\n};', out.indexOf('export const reads = {')));
    expect(block).toContain('listNotes: read("demo/list-notes", "listNotes", { paged: true }),');
    // Its entity tag arms the next write, and a batched answer has no headers (#129).
    expect(block).toContain('getNote: read("demo/get-note", "getNote", { alone: true }),');
    expect(block).not.toContain('createNote');
  });

  it('emits none of it for a client that only writes', () => {
    const out = render({ 'demo/create-note': operations['demo/create-note'] });
    expect(out).not.toMatch(/ReadOf|askReads|const reads/);
  });
});

describe('what rendering refuses', () => {
  it('does NOT collide across modules — that is what the engine prefix is for', () => {
    const out = render({
      'demo/get': operations['demo/create-note'],
      'other/get': operations['demo/create-note'],
    });
    expect(out).toContain('get(input: { body: string }): Promise<Note>;');
    expect(out).toContain('otherGet(input: { body: string }): Promise<Note>;');
  });

  it('refuses two operations of the SAME module that share a method name', () => {
    // The one collision the prefix cannot resolve, and the only one left worth
    // refusing: two spellings of one name in one module reach the same call site.
    expect(() =>
      render({
        'demo/pin-note': operations['demo/pin-note'],
        'demo/pinNote': operations['demo/pin-note'],
      }),
    ).toThrow(/both name the client method `pinNote`/);
  });

  it('refuses a client over no bound operation at all', () => {
    expect(() => render({})).toThrow(/no operation declares an `http` binding/);
  });

  it.each(['demos/demo', 'acme.desk', '.'])('names the override to add so that adding it works, for an app called %s', (app) => {
    const unspellable = { 'demo/import': { ...operations['demo/create-note'], input: z.object({ content: z.preprocess((v) => v, z.string()) }) } };
    const spell = (types?: Record<string, string>) => renderClient(app, { ...config, ...(types ? { types } : {}) }, 'model.ts', entities, unspellable, {});
    let refusal = '';
    try {
      spell();
    } catch (e) {
      refusal = (e as Error).message;
    }
    const key = /"types": \{ "([^"]+)"/.exec(refusal)?.[1] ?? '';
    expect(key).toBe('demo/import.input.content');
    expect(spell({ [key]: 'string' })).toContain('import(input: { content: string })');
  });

  it('refuses an override that is never reached', () => {
    // A stale escape hatch reads as a live decision. It is the one kind of config
    // entry that is worse than absent.
    expect(() =>
      renderClient(
        'demos/demo',
        { ...config, types: { 'demo/create-note.input.nope': 'unknown' } },
        'model.ts',
        entities,
        operations,
        {},
      ),
    ).toThrow(/never reached/);
  });

  it('uses an override that IS reached, and records it in the artifact', () => {
    const withOverride = renderClient(
      'demos/demo',
      { ...config, types: { 'demo/create-note.input.body': 'string | string[]' } },
      'model.ts',
      entities,
      operations,
      {},
    );
    expect(withOverride).toContain('createNote(input: { body: string | string[] }): Promise<Note>;');
    // The decision belongs in the diff, not in a tool's memory.
    expect(withOverride).toContain('// HAND-STATED TYPES (substrat.client.types)');
    expect(withOverride).toContain('//   demo/create-note.input.body → string | string[]');
  });
});

describe('the session read, substrat.client.session (RFC live-client §11)', () => {
  const withSession = renderClient('demos/demo', { ...config, session: true }, 'model.ts', entities, operations, {});
  const load = async (respond: () => Response, rendered = withSession) => {
    const { stripTypeScriptTypes } = await import('node:module');
    const url = `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(rendered, { mode: 'transform' })).toString('base64')}`;
    const { createClient } = (await import(url)) as {
      createClient(o: { fetch: typeof fetch }): { me(): Promise<unknown> };
    };
    const asked: string[] = [];
    const client = createClient({ fetch: async (input) => (asked.push(String(input)), respond()) });
    return { client, asked };
  };

  it('answers the person, the unclaimed seat, or null for nobody, from GET /api/me; anything else throws', async () => {
    const signedIn = await load(() => Response.json({ principal: 'p1', display: 'Ada', role: 'owner' }));
    expect(await signedIn.client.me()).toEqual({ principal: 'p1', display: 'Ada', role: 'owner' });
    expect(signedIn.asked).toEqual(['/api/me']);
    const seat = await load(() => Response.json({ status: 'needs-setup', firstSignInOpen: true }));
    expect(await seat.client.me()).toEqual({ status: 'needs-setup', firstSignInOpen: true });
    expect(await (await load(() => new Response('', { status: 401 }))).client.me()).toBeNull();
    await expect((await load(() => Response.json({ error: 'down' }, { status: 500 }))).client.me()).rejects.toMatchObject({ status: 500, message: 'down' });
    expect(withSession).toContain('me<Extra extends object = Record<never, never>>(): Promise<(Session & Extra) | NeedsSetup | null>;');
  });

  it('with unbound (#4640, #4651): signed-out and no-access are answers, and a 401 from a route that has not opted in reads as signed-out', async () => {
    const unbound = renderClient('demos/demo', { ...config, session: { unbound: true } }, 'model.ts', entities, operations, {});
    const noAccess = { status: 'no-access', principal: null, display: 'Ada', email: 'ada@example.com', sites: [] };
    expect(await (await load(() => Response.json(noAccess), unbound)).client.me()).toEqual(noAccess);
    expect(await (await load(() => Response.json({ status: 'signed-out' }), unbound)).client.me()).toEqual({ status: 'signed-out' });
    expect(await (await load(() => new Response('', { status: 401 }), unbound)).client.me()).toEqual({ status: 'signed-out' });
    expect(unbound).toContain(
      'me<Extra extends object = Record<never, never>, Unbound extends object = Record<never, never>>(): Promise<(Session & Extra) | NeedsSetup | SignedOut | (NoAccess & Unbound)>;',
    );
    expect(unbound).toMatch(/export interface NoAccess \{\n  status: 'no-access';\n  principal: null;/);
    // Declaring plain `true` keeps today's types: no new member in a union an app narrows.
    expect(withSession).not.toMatch(/SignedOut|NoAccess/);
  });

  it('is emitted only when declared, and refuses a name it would take from the model', () => {
    expect(render()).not.toMatch(/\bme\b.*Promise|interface Session|NeedsSetup/);
    expect(() =>
      renderClient('demos/demo', { ...config, session: true }, 'model.ts', entities, { ...operations, 'demo/me': { ...operations['demo/create-note'], http: { method: 'GET', path: '/whoami' } } }, {}),
    ).toThrow(/'the session read, substrat.client.session' and 'demo\/me' both name the client method `me`/);
    const session = defineEntities({ session: { table: 'demo_sessions', fields: z.object({ id: z.string() }) } });
    expect(() => renderClient('demos/demo', { ...config, session: true }, 'model.ts', { ...entities, ...session }, operations, {})).toThrow(
      /substrat.client.session names the type `Session`, and entity session has that name too/,
    );
  });
});

describe('declared auth routes, substrat.client.authRoutes (#4651)', () => {
  const authRoutes = defineAuthRoutes({
    'claim-owner': {
      method: 'POST',
      path: '/claim-owner',
      summary: 'Claim the owner seat',
      input: z.object({ token: z.string() }),
      output: z.object({ ok: z.literal(true), principal: z.string() }),
    },
    'signup-state': {
      method: 'GET',
      path: '/signup/{site}',
      summary: 'Where a sign-up stands',
      input: z.object({ site: z.string(), step: z.string().optional() }),
      output: z.object({ state: z.enum(['open', 'closed']) }),
    },
  });
  const rendered = renderClient('demos/demo', { ...config, authRoutes: 'authRoutes' }, 'model.ts', entities, operations, {}, authRoutes);
  const load = async (respond: () => Response) => {
    const { stripTypeScriptTypes } = await import('node:module');
    const url = `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(rendered, { mode: 'transform' })).toString('base64')}`;
    const { createClient } = (await import(url)) as {
      createClient(o: { fetch: typeof fetch }): Record<string, (input: unknown) => Promise<unknown>>;
    };
    const asked: [string, string, string | undefined][] = [];
    const client = createClient({
      fetch: async (input, init) => (asked.push([String(input), init?.method ?? 'GET', init?.body as string | undefined]), respond()),
    });
    return { client, asked };
  };

  it('types a call to each, as the route declares it', () => {
    expect(rendered).toContain('claimOwner(input: { token: string }): Promise<{ ok: true; principal: string }>;');
    expect(rendered).toContain('signupState(input: { site: string; step?: string }): Promise<{ state: "open" | "closed" }>;');
    expect(rendered).toContain('`POST /claim-owner` — auth route `claim-owner`');
  });

  it('sends a write as a body and a read as its path and query, and is never batched as an operation', async () => {
    const write = await load(() => Response.json({ ok: true, principal: 'p1' }));
    expect(await write.client.claimOwner!({ token: 't0' })).toEqual({ ok: true, principal: 'p1' });
    expect(write.asked).toEqual([['/api/claim-owner', 'POST', JSON.stringify({ token: 't0' })]]);
    const read = await load(() => Response.json({ state: 'open' }));
    await read.client.signupState!({ site: 'a b', step: '2' });
    expect(read.asked[0]![0]).toBe('/api/signup/a%20b?step=2');
    expect(rendered).not.toMatch(/signupState: read\(/);
    await expect((await load(() => Response.json({ detail: 'dead link' }, { status: 400 }))).client.claimOwner!({ token: 'x' })).rejects.toMatchObject({
      status: 400,
      message: 'dead link',
    });
  });

  it("reads a refusal's `detail` before an app's own `error`", async () => {
    const both = await load(() => Response.json({ error: 'the twin', detail: 'the detail' }, { status: 400 }));
    await expect(both.client.claimOwner!({ token: 'x' })).rejects.toMatchObject({ message: 'the detail' });
  });

  it('refuses a route whose method name an operation already takes', () => {
    const clash = defineAuthRoutes({ 'create-note': { method: 'POST', path: '/notes2', summary: 's', output: z.object({}) } });
    expect(() => renderClient('demos/demo', { ...config, authRoutes: 'authRoutes' }, 'model.ts', entities, operations, {}, clash)).toThrow(
      /'demo\/create-note' and 'auth route create-note' both name the client method `createNote`/,
    );
  });
});
