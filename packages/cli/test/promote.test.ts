import { afterEach, describe, expect, it } from 'vitest';
import { FACET_SCOPES_NEED_CLASS_REASON, facetScopesWithoutClassRefusal, problemForStatus, type MigrationDiff, type PermissionRegistry } from '@substrat-run/contracts';
import { formatMigrationDiff, formatRegistryDiff, parseReviewToken, promote, PromotionWaiting, pushResultBody, reviewToken, safetyCopyLines, waitingLine, withoutCopyCommand } from '../src/promote.js';

/**
 * `substrat promote` refusing with the two diffs (#1677), not only the digests. The plane is
 * a fetch stub answering the four routes the CLI reads; the refusal texts are the adapters'
 * own, verbatim.
 */

const PERM_REFUSAL = 'promotion changes the permission surface (aaa111 → bbb222) — acknowledge it explicitly to promote';
const MIG_REFUSAL = 'promotion changes migrations (ccc333 → ddd444) — acknowledge it explicitly to promote';

const reg = (extra: { key: string; description: string }[] = [], roleExtra: string[] = []): PermissionRegistry => ({
  permissions: [{ key: 'desk:read', description: 'Read tickets', declaredBy: ['desk'] }, ...extra.map((p) => ({ ...p, declaredBy: ['desk'] }))],
  roles: [{ key: 'agent', permissions: ['desk:read', ...roleExtra], source: 'vertical' }],
  entityGrants: [],
}) as unknown as PermissionRegistry;

const ADD = { moduleId: 'desk', version: '0002-priority', sql: 'ALTER TABLE ticket\nADD COLUMN priority TEXT;' };
const diff = (over: Partial<MigrationDiff> = {}): MigrationDiff => ({
  baseline: 'version',
  added: [ADD],
  changed: [],
  total: 1,
  truncated: false,
  ...over,
});

const orig = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = orig;
});

function plane(o: {
  refusal: string | null;
  migrations: MigrationDiff | null;
  serving?: string | null;
  failRegistry?: boolean;
  /** The two registries the plane serves (serving v1, incoming v2), when not the default pair. */
  registries?: { v1: PermissionRegistry; v2: PermissionRegistry };
  /** #1705 PR 3: the listing an export-break refusal carries in its body. */
  exportBreaks?: { affected: { scopeId: string; vertical: string; type: string; schemaVersion: number; incoming: number | null }[] };
  /** #2333: the problem's `reason`, answered as a 412 the way the gate's review refusals are. */
  reason?: string;
  /** #2333: the binding the migrations read answers beside its diff. */
  review?: { base: string | null; digest: string };
  /** The promote bodies sent. */
  bodies?: unknown[];
  /** More of the refusal's problem body (K-79: the installs a skip refusal names). */
  extra?: Record<string, unknown>;
}) {
  const seen: string[] = [];
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    seen.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`);
    if (url.pathname.endsWith('/promote')) {
      o.bodies?.push(JSON.parse(String(init?.body)));
      return o.refusal
        ? Response.json(
            { error: o.refusal, ...(o.exportBreaks ? { exportBreaks: o.exportBreaks } : {}), ...(o.reason ? { reason: o.reason } : {}), ...o.extra },
            { status: o.reason ? 412 : 409 },
          )
        : Response.json({ channel: 'prod', versionId: 'v2' });
    }
    if (url.pathname.endsWith('/channels')) {
      return Response.json({ entries: o.serving === null ? [] : [{ channel: 'prod', versionId: o.serving ?? 'v1' }], nextCursor: null });
    }
    if (url.pathname.endsWith('/registry')) {
      if (o.failRegistry) return Response.json({ error: 'boom' }, { status: 500 });
      if (o.registries) return Response.json({ registry: url.pathname.includes('/v1/') ? o.registries.v1 : o.registries.v2 });
      return Response.json({ registry: url.pathname.includes('/v1/') ? reg() : reg([{ key: 'desk:admin', description: 'Administer' }], ['desk:admin']) });
    }
    if (url.pathname.endsWith('/migrations')) return Response.json({ migrations: o.migrations, ...(o.review ? { review: o.review } : {}) });
    return new Response('unexpected', { status: 599 });
  }) as typeof fetch;
  return seen;
}

const withExportsRow = (type: string) =>
  ({ ...reg(), exports: [{ type, schemaVersion: 1, readPermission: 'desk:read', declaredBy: ['desk'] }] }) as unknown as PermissionRegistry;

const run = () => promote({ controlPlaneUrl: 'http://cp/api', header: {}, slug: 'desk', channel: 'prod', versionId: 'v2' });
const refusalOf = async () => (await run().then(() => null, (e: Error) => e))!.message;

describe('substrat promote — a refusal prints both diffs (#1677)', () => {
  it('a permission refusal: the digest line, then the permission diff and the migrations with their SQL', async () => {
    const seen = plane({ refusal: PERM_REFUSAL, migrations: diff() });
    const text = await refusalOf();
    expect(text).toContain('aaa111 → bbb222');
    expect(text).toContain('prod serves v1; promoting v2.');
    expect(text).toMatch(/permission changes:\n {2}\+ desk:admin {2}Administer\n {2}role agent: \+desk:admin/);
    expect(text).toMatch(/migration changes:\n {2}\+ desk 0002-priority\n {6}ALTER TABLE ticket\n {6}ADD COLUMN priority TEXT;/);
    // #1754 is fixed (#1949): the registry refuses a SQL-only change, so no note says otherwise.
    expect(text).not.toContain('does not yet require');
    // The diff was taken against what prod SERVES, over the owner routes.
    expect(seen).toContain('GET /api/verticals/desk/versions/v2/migrations?base=v1');
  });

  it('a permission refusal for an EXPORTS-only change prints what moved, and never "none"', async () => {
    plane({ refusal: PERM_REFUSAL, migrations: diff(), registries: { v1: withExportsRow('desk.a'), v2: withExportsRow('desk.b') } });
    const text = await refusalOf();
    expect(text).toMatch(/permission changes:\n {2}changed, not itemised here: exports/);
    expect(text).not.toMatch(/permission changes:\n {2}none/);
  });

  it('a migration refusal with no SQL carried says so, naming the digest', async () => {
    plane({ refusal: MIG_REFUSAL, migrations: null });
    const text = await refusalOf();
    expect(text).toContain('SQL not available for this version — the migration digest changed');
    expect(text).toMatch(/pushed by a CLI older than migrations in the manifest, or its migrations were over the size/);
  });

  it('a diff that cannot be read is said so, and the refusal is still what is thrown', async () => {
    plane({ refusal: PERM_REFUSAL, migrations: diff(), failRegistry: true });
    const text = await refusalOf();
    expect(text).toContain('aaa111 → bbb222');
    expect(text).toContain('the diffs could not be read');
  });

  it('any other failure is left as it was — no diff reads', async () => {
    const seen = plane({ refusal: 'version v2 is pending, not admitted — it cannot be promoted', migrations: diff() });
    const text = await refusalOf();
    expect(text).not.toContain('permission changes:');
    expect(text).not.toContain('waiting for a person');
    expect(seen).toEqual(['POST /api/verticals/desk/channels/prod/promote']);
  });

  it('a promote that succeeds reads nothing else', async () => {
    const seen = plane({ refusal: null, migrations: diff() });
    await expect(run()).resolves.toMatchObject({ versionId: 'v2' });
    expect(seen).toHaveLength(1);
  });
});

describe('substrat promote — installs a promote left behind (marked copy)', () => {
  const left = [{ scopeId: 's9', reason: 'the copy its script serves holds only a mark; its data is not lost' }];
  const stranded =
    'promoted and served, but an app still on its own version was not moved onto the serving script: x. Promote again with the export-break acknowledgement to move it';
  const refusing = () => {
    globalThis.fetch = (async () =>
      Response.json(
        { type: 'https://substrat.net/errors/conflict', title: 'Conflict', status: 409, code: 'conflict', detail: stranded, error: stranded, installsNotMoved: left },
        { status: 409, headers: { 'content-type': 'application/problem+json' } },
      )) as typeof fetch;
  };

  it('a 409 after the serve prints each install it left behind, in the words of a live promote', async () => {
    refusing();
    const text = await refusalOf();
    expect(text).toContain(safetyCopyLines({ installsNotMoved: left })[0]);
  });

  it('a structured promote\'s wait carries them too', async () => {
    refusing();
    const e = (await promote({ controlPlaneUrl: 'http://cp/api', header: {}, slug: 'desk', channel: 'prod', versionId: 'v2', structuredReview: true }).catch((x: unknown) => x)) as PromotionWaiting;
    expect(e).toBeInstanceOf(PromotionWaiting);
    expect(e.message).toContain('did NOT move install s9');
  });

  it('push --json names them under installsNotMoved, and leaves the key out when there are none', () => {
    expect(JSON.parse(pushResultBody('live', 'v2', [], null, left))).toMatchObject({ outcome: 'live', installsNotMoved: left });
    expect(JSON.parse(pushResultBody('live', 'v2', [], null))).not.toHaveProperty('installsNotMoved');
  });
});

describe('substrat promote — a version without the supervisor class, refused while installs live in facets (Track B)', () => {
  const said = facetScopesWithoutClassRefusal({ inFacets: 2, unread: 0 })!;
  const refusing = () => {
    const seen: string[] = [];
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      seen.push(`${init?.method ?? 'GET'} ${new URL(input).pathname}`);
      return Response.json(
        { type: 'https://substrat.net/errors/conflict', title: 'Conflict', status: 409, code: 'conflict', detail: said, error: said, reason: FACET_SCOPES_NEED_CLASS_REASON },
        { status: 409, headers: { 'content-type': 'application/problem+json' } },
      );
    }) as typeof fetch;
    return seen;
  };

  it('prints the plane\'s sentence as it is, reads no diff, and is a failure, not a wait for a person, under --json too', async () => {
    const seen = refusing();
    const text = await refusalOf();
    expect(text).toBe(`promote failed (409 conflict): ${said}`);
    expect(text).toContain('A version without the class cannot serve scopes that live in facets');
    expect(text).toContain('moving them back out of their facets is done by platform staff');
    expect(seen).toEqual(['POST /api/verticals/desk/channels/prod/promote']);
    refusing();
    const structured = await promote({ controlPlaneUrl: 'http://cp/api', header: {}, slug: 'desk', channel: 'prod', versionId: 'v2', structuredReview: true })
      .then(() => null, (e: Error) => e);
    expect(structured).not.toBeInstanceOf(PromotionWaiting);
    expect(structured?.message).toContain(said);
  });
});

describe('substrat promote — a refusal waiting on a person says where it is answered (#3194)', () => {
  it('ends with the Substrat pane and --review-only, after the --ack line that still works', async () => {
    plane({ refusal: MIG_REFUSAL, migrations: diff(), review: { base: 'v1', digest: 'a'.repeat(64) } });
    const lines = (await refusalOf()).split('\n');
    expect(lines.at(-1)).toBe(waitingLine('desk'));
    expect(lines.at(-1)).toContain('Substrat pane (/substrat in Claude)');
    expect(lines.at(-1)).toContain('`substrat promote desk --review-only`');
    expect(lines).toContain(`to acknowledge exactly what is shown above, re-run with the --ack-* flags it needs and --review v1:${'a'.repeat(64)}`);
  });

  it('a slug that is not plain is quoted in the command it names', () => {
    expect(waitingLine('desk`; rm -rf ~')).toContain('substrat promote "desk`; rm -rf ~" --review-only');
  });
});

describe('substrat promote — both refusal kinds survive together (#1677 × #1705 PR 3)', () => {
  const EXPORT_REFUSAL =
    'promotion drops or re-versions 1 exported event type(s) that 1 installed app(s) in 1 tenant(s) import — their edges would stop delivering it. Acknowledge it explicitly (exportBreak) to promote';
  const exportBreaks = { affected: [{ scopeId: 's1', vertical: 'acme/board', type: 'crm.a', schemaVersion: 1, incoming: null }] };

  it('an export-break refusal prints its listing, and reads no digest diff', async () => {
    const seen = plane({ refusal: EXPORT_REFUSAL, migrations: diff(), exportBreaks });
    const text = await refusalOf();
    expect(text).toContain('acme/board (scope s1) imports crm.a v1 — this version no longer exports it');
    expect(text).toContain('--ack-export-break');
    expect(text.split('\n').at(-1)).toBe(waitingLine('desk'));
    expect(text).not.toContain('permission changes:');
    expect(seen).toEqual(['POST /api/verticals/desk/channels/prod/promote']);
  });

  it('a digest refusal whose body also lists breaks prints the listing AND both diffs', async () => {
    plane({ refusal: PERM_REFUSAL, migrations: diff(), exportBreaks });
    const text = await refusalOf();
    expect(text).toContain('acme/board (scope s1) imports crm.a v1');
    expect(text).toContain('permission changes:');
    expect(text).toMatch(/migration changes:\n {2}\+ desk 0002-priority/);
  });
});

describe('the diff formatters', () => {
  it('formatRegistryDiff: added, removed, re-worded, role and grant shapes; "none" when equal', () => {
    const from = { ...reg([{ key: 'desk:old', description: 'Old' }]), entityGrants: [{ entityType: 'ticket', permissions: ['desk:read'] }] } as unknown as PermissionRegistry;
    const to = {
      ...reg([{ key: 'desk:new', description: 'New' }]),
      permissions: [
        { key: 'desk:read', description: 'Read every ticket', declaredBy: ['desk'] },
        { key: 'desk:new', description: 'New', declaredBy: ['desk'] },
      ],
      entityGrants: [],
    } as unknown as PermissionRegistry;
    expect(formatRegistryDiff(from, to, true)).toEqual([
      '+ desk:new  New',
      '~ desk:read  “Read tickets” → “Read every ticket”',
      '- desk:old  Old',
      'grant shape ticket (removed): -desk:read',
    ]);
    expect(formatRegistryDiff(reg(), reg(), false)).toEqual(['none']);
    expect(formatRegistryDiff(null, reg(), true)[0]).toMatch(/serving version carries no permission registry/);
  });

  it('formatRegistryDiff: a lifted reservation and a role holder move are lines of their own, beside any other change (#2430)', () => {
    const at = (reserved: boolean, holder?: 'system') =>
      ({
        ...reg(),
        permissions: [
          { key: 'desk:run', description: 'Run', declaredBy: ['desk'], ...(reserved ? { holder: 'system' } : {}) },
          { key: 'desk:read', description: 'Read tickets', declaredBy: ['desk'] },
        ],
        roles: [{ key: 'host', permissions: ['desk:run'], source: 'vertical', ...(holder ? { holder } : {}) }],
      }) as unknown as PermissionRegistry;
    expect(formatRegistryDiff(at(true, 'system'), at(false), true)).toEqual([
      '! desk:run is no longer reserved to a system principal: a person\'s role may now hold it',
      'role host:',
      '  now a role a person can hold, no longer held by a system principal',
    ]);
    // A key that arrives reserved is marked where it is added.
    const without = { ...reg(), permissions: [{ key: 'desk:read', description: 'Read tickets', declaredBy: ['desk'] }] } as unknown as PermissionRegistry;
    expect(formatRegistryDiff(without, at(true), true)[0]).toBe('+ desk:run  Run  (reserved to a system principal)');
    // A role that arrives system-held is marked so, never read as a person's role holding a reserved key.
    expect(formatRegistryDiff({ ...without, roles: [] } as PermissionRegistry, at(true, 'system'), true)).toEqual([
      '+ desk:run  Run  (reserved to a system principal)',
      'role host (new): +desk:run',
      '  held by a system principal (holder: system), not a role a person can hold',
    ]);
  });

  it('formatRegistryDiff: a retired shape key says who loses it, a direct grant on the entity included (#2082)', () => {
    const shaped = (permissions: string[], retired?: string[]) =>
      ({ ...reg(), entityGrants: [{ entityType: 'ticket', permissions, bootstrap: true, ...(retired ? { retired } : {}) }] }) as unknown as PermissionRegistry;
    expect(formatRegistryDiff(shaped(['desk:read', 'desk:write']), shaped(['desk:read'], ['desk:write']), true)).toEqual([
      'grant shape ticket: -desk:write',
      '  existing holders lose desk:write, including any direct grant of desk:write on the same entity',
    ]);
  });

  it('formatRegistryDiff: another app acting for a person here is itemised by actor, keys and channels (#3161)', () => {
    const delegating = (delegations: unknown[]) => ({ ...reg(), delegations }) as unknown as PermissionRegistry;
    const todo = (permissions: string[], channels?: string[]) => ({ actor: 'todo', permissions, ...(channels ? { channels } : {}), declaredBy: ['desk'] });
    expect(formatRegistryDiff(reg(), delegating([todo(['desk:read'], ['peer'])]), true)).toEqual([
      "+ delegation todo may now act for a person here with desk:read over peer (a ceiling over the person's own keys, never a grant)",
    ]);
    expect(formatRegistryDiff(delegating([todo(['desk:read'])]), delegating([todo(['desk:read', 'desk:new'], ['mcp', 'peer'])]), true)).toEqual([
      "~ delegation todo acting for a person here: now also with desk:new; now also over peer (a ceiling over the person's own keys, never a grant)",
    ]);
    expect(formatRegistryDiff(delegating([todo(['desk:read'])]), reg(), true)).toEqual(['- delegation todo may no longer act for a person here']);
  });

  it('formatRegistryDiff: an offered contract is itemised by operations and keys, since an app bound for it acts here (app contracts §6)', () => {
    const offering = (operations: string[], permissions: string[]) =>
      ({ ...reg(), offers: [{ contract: '@desk/tickets@1', operations, permissions, declaredBy: ['desk'] }] }) as unknown as PermissionRegistry;
    expect(formatRegistryDiff(reg(), offering(['desk/list'], ['desk:read']), true)).toEqual([
      '+ offer @desk/tickets@1 is now offered: an app a tenant binds for it may call desk/list here, holding desk:read',
    ]);
    expect(formatRegistryDiff(offering(['desk/list'], ['desk:read']), offering(['desk/list', 'desk/new'], ['desk:new', 'desk:read']), true)).toEqual([
      '~ offer an app bound for @desk/tickets@1: now also calls desk/new; now also holds desk:new',
    ]);
    expect(formatRegistryDiff(offering(['desk/list'], ['desk:read']), reg(), true)).toEqual([
      '- offer @desk/tickets@1 is no longer offered: an app bound for it may no longer call here',
    ]);
  });

  it('formatRegistryDiff: an offer that names no operation says the app may call nothing, and prints an operation name\'s controls as marks', () => {
    const offering = (operations: string[]) =>
      ({ ...reg(), offers: [{ contract: '@desk/tickets@1', operations, permissions: [], declaredBy: ['desk'] }] }) as unknown as PermissionRegistry;
    expect(formatRegistryDiff(reg(), offering([]), true)).toEqual([
      '+ offer @desk/tickets@1 is now offered: an app a tenant binds for it may call nothing here, holding no key',
    ]);
    expect(formatRegistryDiff(reg(), offering(['desk/list\u001b[2J\nFAKE']), true)).toEqual([
      '+ offer @desk/tickets@1 is now offered: an app a tenant binds for it may call desk/list<U+001B>[2J<U+000A>FAKE here, holding no key',
    ]);
  });

  // Copilot on #1766: the digest hashes the whole registry, the diff itemises keys, roles and
  // grant shapes. A change in anything else must never print as "none".
  const withExports = (type: string) =>
    ({ ...reg(), exports: [{ type, schemaVersion: 1, readPermission: 'desk:read', declaredBy: ['desk'] }] }) as unknown as PermissionRegistry;

  it('an exports-only change is named, never "none"', () => {
    expect(formatRegistryDiff(withExports('desk.a'), withExports('desk.b'), true)).toEqual([
      "changed, not itemised here: exports — compare the two versions' registries",
    ]);
    // Named even when the permission digest is not what refused (it may have been acknowledged).
    expect(formatRegistryDiff(reg(), withExports('desk.a'), false)).toEqual([
      "changed, not itemised here: exports — compare the two versions' registries",
    ]);
  });

  it('which module declares a key, and a role\'s source, are named too', () => {
    const moved = { ...reg(), permissions: [{ key: 'desk:read', description: 'Read tickets', declaredBy: ['other'] }] } as unknown as PermissionRegistry;
    expect(formatRegistryDiff(reg(), moved, true)).toEqual(["changed, not itemised here: permissions — compare the two versions' registries"]);
    const sourced = { ...reg(), roles: [{ key: 'agent', permissions: ['desk:read'], source: 'engine' }] } as unknown as PermissionRegistry;
    expect(formatRegistryDiff(reg(), sourced, true)).toEqual(["changed, not itemised here: roles — compare the two versions' registries"]);
  });

  it('a permission-digest refusal with nothing to tell apart still says the digest changed', () => {
    expect(formatRegistryDiff(reg(), reg(), true)[0]).toMatch(/the permission digest changed/);
    expect(formatRegistryDiff(reg(), reg(), true)).not.toContain('none');
  });

  it('formatMigrationDiff: edited ones first and marked, the unavailable baseline and a cut list said plainly', () => {
    const out = formatMigrationDiff(
      diff({ baseline: 'unavailable', changed: [{ moduleId: 'desk', version: '0001', sql: null }], total: 9, truncated: true }),
      true,
    );
    // A cut list cannot say whether an entry left out of it discards data, so it says so first.
    expect(out[0]).toMatch(/^! this list is cut, so it cannot show whether/);
    expect(out[1]).toMatch(/predates carried migrations/);
    expect(out[2]).toMatch(/^~ \(edited after shipping.*\) desk 0001$/);
    expect(out[3]).toMatch(/SQL left out/);
    expect(out.at(-1)).toBe('(2 of 9 shown; read the rest in the repository)');
    expect(formatMigrationDiff(diff({ added: [], total: 0 }), false)).toEqual(['no SQL migration added or edited']);
  });

  it('formatMigrationDiff: each declared move and discard under its migration, counted first, every pusher string quoted (#2322)', () => {
    const out = formatMigrationDiff(
      diff({
        added: [
          { moduleId: 'desk', version: '0002', sql: 'DROP TABLE legacy;', discards: { legacy: 'unused since 2024\n+ desk 0003\u001b[2J\u202Ekeep' }, moves: { 'a.b': 'c.d' } },
          { moduleId: 'desk', version: '0003', sql: 'SELECT 1;' },
        ],
        changed: [{ moduleId: 'desk', version: '0001', sql: 'SELECT 0;', edited: 'declarations', discards: { t: 'why' } }],
        total: 3,
      }),
      false,
    );
    expect(out[0]).toBe("! this promote deliberately discards data in 2 places; each reason is the migration author's own");
    expect(out[1]).toMatch(/^~ \(declarations edited after shipping; .*\) desk 0001$/);
    expect(out[2]).toBe('    discards "t": "why"');
    const i = out.indexOf('+ desk 0002');
    // The newline, the ESC and the override are escapes on ONE line: nothing forges "+ desk 0003".
    expect(out[i + 1]).toBe('    discards "legacy": "unused since 2024\\n+ desk 0003<U+001B>[2J<U+202E>keep"');
    expect(out[i + 2]).toBe('    moves "a.b" → "c.d" (verified at apply)');
    expect(out[i + 3]).toBe('    DROP TABLE legacy;');
    expect(out.filter((l) => l === '+ desk 0003')).toHaveLength(1);
    // A migration declaring nothing prints no declaration line, and a set with no discard no count.
    expect(out[out.indexOf('+ desk 0003') + 1]).toBe('    SELECT 1;');
    expect(formatMigrationDiff(diff({ added: [{ moduleId: 'd', version: '1', sql: 's', moves: { a: 'b' } }], total: 1 }), false)[0]).toBe('+ d 1');
    const leftOut = formatMigrationDiff(diff({ added: [{ moduleId: 'd', version: '1', sql: null, declarationsLeftOut: true }], total: 1, truncated: true }), false);
    expect(leftOut[0]).toMatch(/^! this list is cut, so it cannot show whether a migration left out of it discards data/);
    expect(leftOut[2]).toMatch(/declares moves or discards, left out/);
  });

  it('names the scope types a migration and a permission change are made for (#2993 part 4), and nothing without types', () => {
    const types = [
      { name: 'home', modules: ['clinic'], roles: [], stores: [], children: ['record'], accepts: ['direct'] },
      { name: 'record', modules: ['desk'], roles: [], stores: [], children: [], accepts: ['parent'] },
    ];
    expect(formatMigrationDiff(diff(), false, types)[0]).toBe('+ desk 0002-priority  (scope type: record)');
    expect(formatMigrationDiff(diff(), false)[0]).toBe('+ desk 0002-priority');
    const typed = { ...reg(), scopeTypes: types } as unknown as PermissionRegistry;
    expect(formatRegistryDiff(reg(), typed, true)).toEqual([
      "+ new scope type 'home': runs clinic; may hold record as children; is reached direct",
      "+ new scope type 'record': runs desk; is reached parent",
    ]);
  });

  it('formatMigrationDiff: no pusher string reaches the terminal raw — reason, target, id and SQL alike (#2322 r1)', () => {
    const c = (...p: number[]) => String.fromCodePoint(...p);
    // ESC, CR, BEL, DEL, CSI (C1), a bidi override, a zero-width space and a line separator.
    const hostile = c(0x1b) + '[2J' + c(0x0d, 0x07, 0x7f, 0x9b, 0x202e, 0x200b, 0x2028);
    const shown = '<U+001B>[2J<U+000D><U+0007><U+007F><U+009B><U+202E><U+200B><U+2028>';
    const out = formatMigrationDiff(
      diff({
        added: [{ moduleId: `desk${hostile}`, version: `0002${hostile}`, sql: `SELECT 1;${hostile}\nSELECT 2;`, discards: { [`t${hostile}`]: `why${hostile}` }, moves: { [`a${hostile}`]: `b${hostile}` } }],
        total: 1,
      }),
      false,
    );
    expect(out).toContain(`+ "desk${shown}" "0002${shown}"`);
    expect(out).toContain(`    discards "t${shown}": "why${shown}"`);
    expect(out).toContain(`    moves "a${shown}" → "b${shown}" (verified at apply)`);
    expect(out).toContain(`    SELECT 1;${shown}`);
    expect(out).toContain('    SELECT 2;');
    for (const line of out) expect(line, line).not.toMatch(/[\p{Cc}\p{Cf}\u2028\u2029]/u);
  });

  it('formatMigrationDiff: a version with a newline cannot forge an entry above the real one (#2322 r2)', () => {
    const version = '0007\n+ helpdesk 0008-harmless\n    SELECT 1;\nfake';
    const out = formatMigrationDiff(
      diff({ added: [{ moduleId: 'helpdesk', version, sql: 'DROP TABLE x;', discards: { x: 'why' } }], total: 1 }),
      false,
    );
    const at = out.findIndex((l) => l.startsWith('+ '));
    expect(out[at]).toBe('+ helpdesk "0007\\n+ helpdesk 0008-harmless\\n    SELECT 1;\\nfake"');
    expect(out.slice(at + 1)).toEqual(['    discards "x": "why"', '    DROP TABLE x;']);
    expect(out.filter((l) => l.startsWith('+ '))).toHaveLength(1);
    // Tab, zero-width and bidi too, all inside the one quoted header token (#2322 r3).
    const odd = `0007\n+ x\t${String.fromCodePoint(0x200b, 0x202e)}y`;
    const oddOut = formatMigrationDiff(diff({ added: [{ moduleId: 'helpdesk', version: odd, sql: 's' }], total: 1 }), false);
    expect(oddOut[0]).toBe('+ helpdesk "0007\\n+ x\\t<U+200B><U+202E>y"');
    expect(oddOut).toHaveLength(2);
    // A plain id prints bare, as before.
    expect(formatMigrationDiff(diff({ added: [{ moduleId: '@acme/desk', version: '0001-init', sql: 's' }], total: 1 }), false)[0]).toBe('+ @acme/desk 0001-init');
  });

  it('formatMigrationDiff: CRLF SQL prints its lines, and a lone CR still shows (#2322 r2)', () => {
    const out = formatMigrationDiff(diff({ added: [{ moduleId: 'd', version: '1', sql: 'SELECT 1;\r\nSELECT 2;\rX' }], total: 1 }), false);
    expect(out).toEqual(['+ d 1', '    SELECT 1;', '    SELECT 2;<U+000D>X']);
  });

  it('formatMigrationDiff: a long or many-line reason is cut where the review cuts it, saying where the rest is (#2322 r1)', () => {
    const many = Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n');
    const out = formatMigrationDiff(diff({ added: [{ moduleId: 'd', version: '1', sql: 's', discards: { t: many } }], total: 1 }), false);
    const line = out.find((l) => l.startsWith('    discards'))!;
    expect(line).toContain('line 5"…');
    expect(line).not.toContain('line 6');
    expect(line).toMatch(/\(cut; the whole reason is in the dashboard.s promote dialog and the migration.s source\)$/);
    const short = formatMigrationDiff(diff({ added: [{ moduleId: 'd', version: '1', sql: 's', discards: { t: 'why' } }], total: 1 }), false);
    expect(short).toContain('    discards "t": "why"');
  });

  it('formatMigrationDiff: says "at least" when the answer is cut (#2322 r1)', () => {
    const out = formatMigrationDiff(diff({ added: [{ moduleId: 'd', version: '1', sql: 's', discards: { t: 'why' } }], total: 300, truncated: true }), false);
    expect(out[0]).toBe("! this promote deliberately discards data in at least 1 place; each reason is the migration author's own");
  });
});

describe('substrat promote — the acknowledgement answers the review it printed (#2333)', () => {
  const D1 = 'a'.repeat(64);
  const D2 = 'b'.repeat(64);
  const STALE = 'the promote review is stale: it was read against version v0, and prod now points at version v1. Read the review again and acknowledge what it shows now';
  const UNBOUND = 'Acknowledging a permission or migration change requires a review. Upgrade the Substrat CLI to version 0.45.0 or later, read the current promote review, and retry with --review.';

  it('a digest refusal prints the token the migrations read answered beside the diff it prints', async () => {
    const seen = plane({ refusal: MIG_REFUSAL, migrations: diff(), review: { base: 'v1', digest: D1 } });
    const text = await refusalOf();
    expect(text).toMatch(/migration changes:\n {2}\+ desk 0002-priority/);
    expect(text).toContain(`--review v1:${D1}`);
    // One read gave both: there is no second migrations read the token could have come from.
    expect(seen.filter((l) => l.includes('/migrations'))).toEqual(['GET /api/verticals/desk/versions/v2/migrations?base=v1']);
  });

  it('a stale review is answered by the diffs as they stand now, and the new token', async () => {
    plane({ refusal: STALE, reason: 'promote_review_stale', migrations: diff(), review: { base: 'v1', digest: D2 } });
    const text = await refusalOf();
    expect(text).toContain('the promote review is stale');
    expect(text).toContain('prod serves v1; promoting v2.');
    expect(text).toContain('permission changes:');
    expect(text).toContain(`--review v1:${D2}`);
  });

  it('an unbound acknowledgement prints the upgrade version and the current review token', async () => {
    plane({ refusal: UNBOUND, reason: 'promote_review_unbound', migrations: diff(), review: { base: 'v1', digest: D1 } });
    const text = await refusalOf();
    expect(text).toContain('Upgrade the Substrat CLI to version 0.45.0 or later');
    expect(text).toMatch(/migration changes:\n {2}\+ desk 0002-priority/);
    expect(text).toContain(`--review v1:${D1}`);
  });

  it('a permission-only unbound acknowledgement does not claim migrations changed', async () => {
    plane({ refusal: UNBOUND, reason: 'promote_review_unbound', migrations: diff({ added: [], total: 0 }), review: { base: 'v1', digest: D1 } });
    const text = await refusalOf();
    expect(text).toContain('Upgrade the Substrat CLI to version 0.45.0 or later');
    expect(text).toContain('permission changes:\n  + desk:admin');
    expect(text).toContain('no SQL migration added or edited');
    expect(text).not.toContain('The migration digest changed');
    expect(text).not.toContain('the migration digest changed');
    expect(text).toContain(`--review v1:${D1}`);
  });

  it('a review sentence with no reason is any other failure — no diff reads', async () => {
    const seen = plane({ refusal: STALE, migrations: diff() });
    await refusalOf();
    expect(seen).toEqual(['POST /api/verticals/desk/channels/prod/promote']);
  });

  it('a control plane that hands out no token is said so, never printed as one', async () => {
    plane({ refusal: MIG_REFUSAL, migrations: diff() });
    const text = await refusalOf();
    expect(text).toContain('hands out no review token');
    expect(text).not.toContain('--review v1');
  });

  it('a base id that is not plain is quoted, so it cannot forge a line', async () => {
    plane({ refusal: MIG_REFUSAL, migrations: diff(), serving: 'v1\n+ forged', review: { base: 'v1\n+ forged', digest: D1 } });
    const text = await refusalOf();
    expect(text).toContain(`--review "v1\\n+ forged:${D1}"`);
    expect(text).not.toMatch(/^\+ forged/m);
  });

  it('sends the binding it was given', async () => {
    const bodies: unknown[] = [];
    plane({ refusal: null, migrations: diff(), bodies });
    const review = { base: 'v1', digest: D1 };
    await promote({ controlPlaneUrl: 'http://cp/api', header: {}, slug: 'desk', channel: 'prod', versionId: 'v2', acknowledge: { migrationChange: true, review } });
    expect(bodies).toEqual([{ versionId: 'v2', acknowledge: { migrationChange: true, review } }]);
  });

  it('the token round-trips, a first promote included, and anything else is refused', () => {
    for (const review of [{ base: 'v1', digest: D1 }, { base: null, digest: D2 }, { base: 'a:b', digest: D1 }]) {
      expect(parseReviewToken(reviewToken(review))).toEqual(review);
    }
    for (const bad of ['', D1, `v1:${D1.slice(1)}`, `v1:${D1.toUpperCase()}`, `:${D1}`, 'v1:']) {
      expect(parseReviewToken(bad)).toBeNull();
    }
  });
});

describe('substrat promote — a safety copy that failed (K-79)', () => {
  const REFUSED = 'nothing was changed: the safety copy of install s1 could not be taken (the copy holds no tables). Try again';

  it('prints a waiver bound to an empty channel on a first release', async () => {
    const digest = 'a'.repeat(64);
    const seen = plane({ serving: null, refusal: REFUSED, reason: 'pre_promote_copy_failed', migrations: null, review: { base: null, digest } });
    expect(await refusalOf()).toContain(`--review -:${digest} --without-copy`);
    expect(seen.at(-1)).toMatch(/\/migrations$/);
  });

  it('drops unbound acknowledgements when prod moves between the failed copy and the review read', async () => {
    const digest = 'b'.repeat(64);
    const acknowledge = { migrationChange: true, permissionChange: true, exportBreak: true, entitlementChange: true };
    const bodies: unknown[] = [];
    const state = {
      serving: 'v4', refusal: REFUSED, reason: 'pre_promote_copy_failed', migrations: diff(),
      review: { base: 'v5', digest }, bodies,
    };
    const seen = plane(state);
    const request = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const response = await request(input, init);
      if (init?.method === 'POST') state.serving = 'v5';
      return response;
    };
    const result = promote({ controlPlaneUrl: 'http://cp/api', header: {}, slug: 'desk', channel: 'prod', versionId: 'v4', acknowledge });
    await expect(result).rejects.toThrow(`substrat promote desk --version v4 --review v5:${digest} --without-copy`);
    expect(bodies).toEqual([{ versionId: 'v4', acknowledge }]);
    expect(seen.at(-1)).toContain('/versions/v4/migrations?base=v5');
  });

  it('prints why, and the same promote without the copy; no diff is read, since none is in question', async () => {
    const bodies: unknown[] = [];
    const seen = plane({ refusal: REFUSED, migrations: diff(), reason: 'pre_promote_copy_failed', bodies });
    const digest = 'a'.repeat(64);
    const acknowledge = { migrationChange: true, exportBreak: true, review: { base: 'v1', digest } };
    const refused = promote({ controlPlaneUrl: 'https://cp.test', header: {}, slug: 'desk', channel: 'prod', versionId: 'v2', acknowledge });
    await expect(refused).rejects.toThrow(REFUSED);
    await expect(refused).rejects.toThrow(
      `to release it without a copy:\n  substrat promote desk --version v2 --ack-migrations --ack-export-break --review v1:${digest} --without-copy`,
    );
    // It waits on nobody's reading of a diff, so it does not point at the pane that shows them.
    await expect(refused).rejects.not.toThrow('waiting for a person');
    expect(seen).toHaveLength(1);
  });

  // K-79 (amended): a copy that would be skipped names every install, and the command a person runs.
  it('a skipped copy lists every install and prints the promote naming them, never --without-copy alone', async () => {
    const digest = 'c'.repeat(64);
    const copySkipped = [{ scopeId: 's1', reason: 'its script serves a copy that was moved' }, { scopeId: 's2', reason: 'the same' }];
    plane({ refusal: 'nothing was changed: no safety copy can be taken of 2 installs', reason: 'pre_promote_copy_skipped', migrations: diff(), review: { base: 'v1', digest }, extra: { copySkipped } });
    const text = await promote({ controlPlaneUrl: 'https://cp.test', header: {}, slug: 'desk', channel: 'prod', versionId: 'v2', acknowledge: { migrationChange: true } })
      .then(() => '', (e: Error) => e.message);
    expect(text).toContain('no safety copy of install s1: its script serves a copy that was moved');
    expect(text).toContain('no safety copy of install s2');
    expect(text).toContain(`substrat promote desk --version v2 --ack-migrations --review v1:${digest} --copy-skipped s1,s2`);
    expect(text).not.toContain('--without-copy');
  });

  it('installs that get no copy at all are counted, and the promote naming both counts is printed', async () => {
    const digest = 'd'.repeat(64);
    plane({ refusal: 'nothing was changed: no safety copy is taken of 7 installs in 3 teams', reason: 'pre_promote_no_copy', migrations: diff(), review: { base: 'v1', digest }, extra: { noCopy: { installs: 7, teams: 3 } } });
    const text = await promote({ controlPlaneUrl: 'https://cp.test', header: {}, slug: 'desk', channel: 'prod', versionId: 'v2', acknowledge: { migrationChange: true } })
      .then(() => '', (e: Error) => e.message);
    expect(text).toContain(`substrat promote desk --version v2 --ack-migrations --review v1:${digest} --no-copy 7:3`);
    expect(text).not.toContain('--without-copy');
  });

  describe('a promote whose answer is lost says what prod says, and never more', () => {
    /** The promote dies as `die` says; the channel list answers `prod`, or fails on null. */
    const lost = async (die: () => Response, prod: string | null, acknowledge = {}, major = {}, servingVersionId?: string) => {
      globalThis.fetch = (async (input: string) => {
        if (new URL(input).pathname.endsWith('/promote')) return die();
        return prod === null ? new Response('gone', { status: 500 }) : Response.json({ entries: [{ channel: 'prod', versionId: prod, servingVersionId }], nextCursor: null });
      }) as typeof fetch;
      return promote({ controlPlaneUrl: 'https://cp.test', header: {}, slug: 'desk', channel: 'prod', versionId: 'v2', acknowledge, ...major })
        .then(() => 'released', (e: Error) => e.message);
    };
    const killed = () => new Response('error code: 1102', { status: 503 });
    const dropped = () => { throw new TypeError('fetch failed'); };

    it.each([['a killed request', killed, '503'], ['a dropped connection', dropped, 'fetch failed']])(
      '%s leaves the outcome unknown', async (_, die, cause) => {
        const text = await lost(die, 'v1', { migrationChange: true });
        expect(text).toContain(cause);
        expect(text).toContain('outcome of this request is unknown. prod names v1.');
        expect(text).toContain('substrat versions desk');
        expect(text).not.toContain('--without-copy');
      });

    it.each(['v2', 'v3'])('reports the current pointer %s even if the request was superseded', async (pointer) => {
      const text = await lost(killed, pointer, { migrationChange: true });
      expect(text).toContain(`outcome of this request is unknown. prod names ${pointer}.`);
      expect(text).not.toMatch(/has not been released|--without-copy|Promote it again/);
    });

    it('reports the live version separately when a later serve stalled', async () => {
      expect(await lost(killed, 'v3', {}, {}, 'v2')).toContain('prod names v3. Currently serving v2.');
    });

    it('looks up the pointer after a reset mid-body', async () => {
      const reset = () => new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{'));
          controller.error(new TypeError('stream reset'));
        },
      }));
      const text = await lost(reset, 'v3');
      expect(text).toContain('stream reset');
      expect(text).toContain('prod names v3');
    });

    it('reports an unreadable channel without guessing the outcome', async () => {
      expect(await lost(killed, null)).toContain('outcome of this request is unknown. prod could not be read.');
    });

    it.each([502, 503])('a %i the control plane wrote itself, with no code, is left as it was', async (status) => {
      const own = () => Response.json(problemForStatus(status, 'Nothing was promoted; retry the promote'), { status });
      expect(await lost(own, 'v1', { migrationChange: true })).toMatch(/^promote failed \(\d+\): Nothing was promoted; retry the promote$/);
    });

    it('a release into an earlier major, which prod never shows, is not judged by prod', async () => {
      for (const prod of ['v1', 'v2']) {
        const text = await lost(killed, prod, { migrationChange: true }, { earlierMajor: 1 });
        expect(text).toContain('whether this version was released into major 1 is not known');
        expect(text).not.toMatch(/has not been released|names this version|--without-copy/);
      }
    });

    it('a listed app’s new major is judged by prod, with no word of a copy it never takes', async () => {
      const text = await lost(killed, 'v1', { migrationChange: true }, { earlierMajorEndsAt: '2027-06-01T00:00:00.000Z' });
      expect(text).toContain('prod names v1');
      expect(text).not.toContain('--without-copy');
    });
  });

  it('a release says which copies it took and when each ends', () => {
    expect(safetyCopyLines({
      safetyCopies: [
        { kind: 'backup', scopeId: 's1', capturedAt: '2026-12-11T10:00:00.000Z', expiresAt: '2027-01-10T10:00:00.000Z' },
        { kind: 'snapshot', scopeId: 's2', snapshotScopeId: 'f2', expiresAt: '2027-01-10T10:00:00.000Z' },
      ],
    })).toEqual([
      '  copied install s1 before the release: backup 2026-12-11T10:00:00.000Z, kept until 2027-01-10',
      '  copied install s2 before the release: snapshot f2, kept until 2027-01-10',
    ]);
    const backup = { kind: 'backup' as const, scopeId: 's1', capturedAt: '2026-12-11T10:00:00.000Z', expiresAt: '2027-01-10T10:00:00.000Z' };
    expect(safetyCopyLines({ safetyCopies: [{ ...backup, leftOut: ['notes_upper'] }, { ...backup, leftOut: [] }, { ...backup, leftOut: 'not known' }] }).map((l) => l.split('2027-01-10')[1])).toEqual([
      '. A restore of it does not put back: notes_upper',
      '',
      '. It does not say which indexes, triggers and views the app has, so a restore puts none back',
    ]);
    expect(safetyCopyLines({})).toEqual([]);
  });

  it('a release says in numbers what it copied in other teams and which it did not copy', () => {
    expect(safetyCopyLines({ otherTeamsCopied: { installs: 3, teams: 2 }, heldInstalls: { suspended: 1, archived: 4, otherTeams: 2 } })).toEqual([
      '  copied 3 install(s) in 2 other team(s) before the release',
      '  7 installs are suspended or archived and were not copied by this release (1 suspended, 4 archived, 2 in other teams). Each is copied before it is ' +
        'made active again. If the app is built with @substrat-run/adapter-cloudflare older than 0.308.0, it may be migrated before that, without a copy',
    ]);
    expect(safetyCopyLines({ heldInstalls: { suspended: 0, archived: 1, otherTeams: 0 } })[0]).toMatch(/^ {2}1 install is suspended or archived and was not copied by this release \(1 archived\)\. It is copied/);
    expect(safetyCopyLines({ heldInstalls: { suspended: 0, archived: 0, otherTeams: 1 } })[0]).toContain('(1 in other teams)');
  });

  it('an install both uncopied and not moved is not said to run the migration', () => {
    const marked = { scopeId: 's4', reason: 'the copy its script serves holds only a mark' };
    const lines = safetyCopyLines({ safetyCopiesSkipped: [marked], installsNotMoved: [marked] });
    expect(lines[0]).toContain('It was not moved onto the new version either, so the migration has not run on it');
    expect(lines[0]).not.toContain('runs on it');
  });

  it('a release names each install it did not copy, why, and that the migration runs on it without a copy', () => {
    expect(safetyCopyLines({
      safetyCopies: [{ kind: 'backup', scopeId: 's1', capturedAt: '2026-12-11T10:00:00.000Z', expiresAt: '2027-01-10T10:00:00.000Z' }],
      safetyCopiesSkipped: [{ scopeId: 's2', reason: 'its script serves a copy that was moved into the scope\'s facet and wiped, which holds none of its data' }],
      installsNotMoved: [{ scopeId: 's3', reason: 'the copy its script serves was moved into the scope\'s facet and holds only that mark; its data is not lost, it is held where it went' }],
    })).toEqual([
      '  copied install s1 before the release: backup 2026-12-11T10:00:00.000Z, kept until 2027-01-10',
      '  did NOT copy install s2 before the release: its script serves a copy that was moved into the scope\'s facet and wiped, ' +
        'which holds none of its data. The migration runs on it without a copy',
      '  did NOT move install s3 onto the new version: the copy its script serves was moved into the scope\'s facet and holds only that mark; ' +
        'its data is not lost, it is held where it went. The release is live, and the installs that could move did. ' +
        'It keeps running on the version it had, and shows that emptied copy until it is fixed. Platform staff see it on an ops row (promote.serve, adopt-skipped); a later promote moves it once its script serves where its data is',
    ]);
  });
});

describe('substrat promote — the command printed for a release that takes no copy (K-79)', () => {
  // A release that meets both refusals: the command for one carries what was given for the other.
  it('echoes the acknowledgement already given for the other refusal', () => {
    const opts = { slug: 'acme/board', versionId: 'v2' };
    expect(withoutCopyCommand({ ...opts, acknowledge: { copySkipped: ['s1'] } }, undefined, { installs: 2, teams: 1 }))
      .toBe('substrat promote acme/board --version v2 --copy-skipped s1 --no-copy 2:1');
    expect(withoutCopyCommand({ ...opts, acknowledge: { noCopy: { installs: 2, teams: 1 } } }, ['s1']))
      .toBe('substrat promote acme/board --version v2 --copy-skipped s1 --no-copy 2:1');
  });
});
