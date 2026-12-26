import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EmittedModel } from '@substrat-run/contracts';
import {
  ConceptMarkerError,
  PermissionsFormatError,
  decisionsLog,
  entityDiagram,
  lifecycleDiagram,
  parsePermissions,
  permissionsSections,
  readRolesSection,
  syncConcept,
} from '../src/index.js';

const MODEL: EmittedModel = {
  entities: {
    list: {
      table: 'todo_lists',
      fields: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, done: { type: 'integer' } } },
      parents: ['owner'],
    },
    item: {
      table: 'todo_items',
      fields: {
        type: 'object',
        properties: { id: { type: 'string' }, list_id: { type: 'string' }, note: { anyOf: [{ type: 'string' }, { type: 'null' }] } },
      },
      parents: ['list'],
    },
  },
  lifecycles: {
    list: {
      field: 'state',
      initial: 'open',
      states: { open: { on: { 'todo/close': 'closed' } }, closed: { terminal: true } },
    },
  } as EmittedModel['lifecycles'],
};

const PERMISSIONS = `# Permission snapshot

## 1. Registry — every key

| Key | Description | Declared by |
| --- | --- | --- |
| \`list:create\` | Create lists of your own | \`x\` |
| \`list:manage\` | Rename and share a list | \`x\` |

## 2. Roles — as defined

| Role | Permissions |
| --- | --- |
| \`member\` | \`list:create\` |

## 3. Coverage

| Key | Held by |
| --- | --- |
| \`list:create\` | \`member\` |

## 4. Entity-narrowed grant shapes

| Entity type | Permissions granted per entity | Given |
| --- | --- | --- |
| \`list\` | \`list:manage\` | no — shared |
`;

const DOC = `# Concept

## 1. Purpose
Authored.

## 2. Roles
<!-- substrat:roles -->
stale
<!-- /substrat:roles -->

## 3. Entities
<!-- substrat:entities -->
<!-- /substrat:entities -->

## 4. Processes
<!-- substrat:processes -->
<!-- /substrat:processes -->

## 5. Decisions log
- 2026-01-01 first entry
`;

const inputs = { model: MODEL, permissionsMd: PERMISSIONS };

const FIXTURE_PATH = join(__dirname, 'fixtures', 'operations-tables.json');
/** The shared Operations-table fixture (#2384), read from disk so both packages' tests load one file. */
const OPERATIONS_FIXTURE = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as {
  readable: Record<string, { body: string; operations: number; unknownFor: string[] }>;
  malformed: Record<string, string>;
};
const READABLE_OPERATIONS = OPERATIONS_FIXTURE.readable;
const MALFORMED_OPERATIONS = OPERATIONS_FIXTURE.malformed;
const withOperations = (permissionsMd: string, body: string): string =>
  `${permissionsMd.trimEnd()}\n\n## 9. Operations — which key each checks\n${body}`;

describe('syncConcept', () => {
  it('renders the three regions from the model and the permissions', () => {
    const out = syncConcept(DOC, inputs);
    expect(out).toContain('| `member` | `list:create` — Create lists of your own |');
    expect(out).toContain('| `list` | `list:manage` — Rename and share a list |');
    expect(out).toContain('erDiagram\n    e2 ||--o{ e1 : has\n    e3 ||--o{ e2 : has');
    expect(out).toContain('e1["item"] {');
    expect(out).toContain('        string id PK');
    expect(out).toContain('        number done');
    expect(out).toContain('        string note');
    expect(out).toContain('state "closed" as s1\n    state "open" as s2\n    [*] --> s2\n    s1 --> [*]\n    s2 --> s1 : todo/close');
    expect(out).not.toContain('stale');
  });

  it('is byte-identical on a second run, and leaves authored text alone', () => {
    const once = syncConcept(DOC, inputs);
    expect(syncConcept(once, inputs)).toBe(once);
    expect(once.startsWith('# Concept\n\n## 1. Purpose\nAuthored.\n')).toBe(true);
    expect(once.endsWith('## 5. Decisions log\n- 2026-01-01 first entry\n')).toBe(true);
  });

  it('does not depend on declaration order of entities, fields, roles, keys or grants', () => {
    const wide = `${PERMISSIONS}`
      .replace('| `member` | `list:create` |', '| `member` | `list:manage`, `list:create` |\n| `admin` | `list:manage`, `list:create` |')
      .replace('| `list` | `list:manage` |', '| `owner` | `list:create`, `list:manage` |\n| `list` | `list:manage` |');
    const reversedRoles = wide
      .replace('| `member` | `list:manage`, `list:create` |\n| `admin` | `list:manage`, `list:create` |', '| `admin` | `list:create`, `list:manage` |\n| `member` | `list:create`, `list:manage` |')
      .replace('| `owner` | `list:create`, `list:manage` |\n| `list` | `list:manage` |', '| `list` | `list:manage` |\n| `owner` | `list:manage`, `list:create` |');
    expect(reversedRoles).not.toBe(wide);
    const reversedModel: EmittedModel = {
      ...MODEL,
      entities: {
        item: {
          ...MODEL.entities.item!,
          fields: { type: 'object', properties: Object.fromEntries(Object.entries((MODEL.entities.item!.fields as { properties: object }).properties).reverse()) },
        },
        list: {
          ...MODEL.entities.list!,
          fields: { type: 'object', properties: Object.fromEntries(Object.entries((MODEL.entities.list!.fields as { properties: object }).properties).reverse()) },
        },
      },
    };
    expect(syncConcept(DOC, { model: reversedModel, permissionsMd: reversedRoles })).toBe(
      syncConcept(DOC, { model: MODEL, permissionsMd: wide }),
    );
    expect(syncConcept(DOC, { model: MODEL, permissionsMd: wide })).toContain('| `admin` | `list:create` — Create lists of your own<br>`list:manage`');
  });

  it('draws names Mermaid cannot take as ids through aliases', () => {
    // `in-progress` is a parse error as a bare state id, and a quote would end a label early. Each
    // is checked against mermaid 11's own parser when this was written; a string match here only
    // pins that no raw name reaches an id position.
    const odd: EmittedModel = {
      entities: {
        'my entity': { table: 't', fields: { type: 'object', properties: { id: { type: 'string' }, PK: { type: 'string' } } }, parents: ['own-er'] },
      },
      lifecycles: {
        'my entity': {
          field: 'state',
          initial: 'to-do',
          states: { 'to-do': { on: { 'a/go': 'in progress' } }, 'in progress': { on: { 'a/x': 'say "hi"' } }, 'say "hi"': {} },
        },
      } as EmittedModel['lifecycles'],
    };
    const out = syncConcept(DOC, { model: odd });
    expect(out).toContain('state "in progress" as s1');
    expect(out).toContain('state "say #quot;hi#quot;" as s2');
    expect(out).toContain('state "to-do" as s3');
    expect(out).toContain('[*] --> s3\n    s1 --> s2 : a/x');
    expect(out).toContain('e1["my entity"] {');
    expect(out).toContain('e2 ||--o{ e1 : has');
    expect(out).toContain('e2["own-er"] {');
    expect(out).toContain('string PK_ "PK"');
    expect(out).not.toMatch(/^ {4}(to-do|in-progress|own-er)\b/m);
  });

  it('gives colliding and non-ASCII field names distinct ids, with the real name as the comment', () => {
    const fields = ['with-dash', 'with_dash', 'PK', 'PK_', 'größe', '1st', 'id'];
    const m: EmittedModel = {
      entities: { t: { table: 't', fields: { type: 'object', properties: Object.fromEntries(fields.map((f) => [f, { type: 'string' }])) } } },
    };
    const out = syncConcept(DOC, { model: m });
    const attrs = [...out.matchAll(/^ {8}string (\S+)(?: PK)?(?: "(.*)")?$/gm)].map((x) => [x[1], x[2]]);
    expect(new Set(attrs.map((a) => a[0])).size).toBe(fields.length);
    expect(Object.fromEntries(attrs.map(([id, real]) => [real ?? id, id]))).toEqual({
      '1st': 'f_1st',
      PK: 'PK__2',
      PK_: 'PK_',
      id: 'id',
      'with-dash': 'with_dash_2',
      with_dash: 'with_dash',
      größe: 'gr__e',
    });
  });

  it('goes stale when the model changes — a new field changes the output', () => {
    const fresh = syncConcept(DOC, inputs);
    const grown: EmittedModel = {
      ...MODEL,
      entities: {
        ...MODEL.entities,
        list: {
          ...MODEL.entities.list!,
          fields: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, color: { type: 'string' } } },
        },
      },
    };
    expect(syncConcept(fresh, { ...inputs, model: grown })).not.toBe(fresh);
  });

  it('goes stale when a role gains a key', () => {
    const fresh = syncConcept(DOC, inputs);
    const widened = PERMISSIONS.replace('| `member` | `list:create` |', '| `member` | `list:create`, `list:manage` |');
    expect(syncConcept(fresh, { ...inputs, permissionsMd: widened })).not.toBe(fresh);
  });

  it('says so when there is nothing to draw', () => {
    const out = syncConcept(DOC, { model: { entities: {} } });
    expect(out).toContain('No `PERMISSIONS.md` beside');
    expect(out).toContain('No entities are declared');
    expect(out).toContain('No lifecycle is declared');
  });

  it('refuses a missing, doubled or unclosed marker rather than skipping it', () => {
    expect(() => syncConcept(DOC.replace('<!-- substrat:entities -->', ''), inputs)).toThrow(ConceptMarkerError);
    expect(() => syncConcept(DOC.replace('<!-- /substrat:processes -->', ''), inputs)).toThrow(/never closed/);
    expect(() => syncConcept(`${DOC}\n<!-- substrat:roles -->`, inputs)).toThrow(/more than once/);
  });
});

describe('parsePermissions / decisionsLog', () => {
  it('reads roles, grant shapes and descriptions', () => {
    const v = parsePermissions(PERMISSIONS);
    expect(v.roles).toEqual([{ role: 'member', keys: ['list:create'] }]);
    expect(v.entityGrants).toEqual([{ entityType: 'list', keys: ['list:manage'] }]);
    expect(v.descriptions.get('list:manage')).toBe('Rename and share a list');
  });

  it('finds the grant shapes by title, not number: schedules and no grants is not a grant table', () => {
    // permission-diff numbers every section after §3 by which ones the vertical has, so here §4 is
    // the schedules. Read by the literal "## 4." this rendered them as an entity-grant row.
    const withSchedules = PERMISSIONS.replace(
      /## 4\. Entity-narrowed grant shapes[\s\S]*$/,
      '## 4. Scheduled work — the system principal\'s grants\n\n| Operation | Cadence | System principal | Permissions |\n| --- | --- | --- | --- |\n| `todo/purge` — purges | every 60 min | `system:x` | `list:manage` |\n',
    );
    const v = parsePermissions(withSchedules);
    expect(v.entityGrants).toEqual([]);
    expect(v.roles).toEqual([{ role: 'member', keys: ['list:create'] }]);
    expect(syncConcept(DOC, { model: MODEL, permissionsMd: withSchedules })).not.toContain('Shared one record at a time');
  });

  it('finds the grant shapes when they come later, and still reads the roles before them', () => {
    const later = PERMISSIONS.replace('## 4. Entity-narrowed', '## 6. Entity-narrowed');
    expect(parsePermissions(later).entityGrants).toEqual([{ entityType: 'list', keys: ['list:manage'] }]);
  });

  it('refuses a file whose registry or roles section is gone, but not an empty permission surface', () => {
    expect(() => parsePermissions(PERMISSIONS.replace('## 2. Roles', '## 2. People'))).toThrow(PermissionsFormatError);
    expect(() => parsePermissions('# P\n\n## No permission surface\n')).not.toThrow();
  });

  it('finds the decisions log section, numbered or not', () => {
    expect(decisionsLog(DOC)).toBe('- 2026-01-01 first entry\n');
    expect(decisionsLog('# x\n\n## Decisions log\nA\n## Next\nB')).toBe('A');
    expect(decisionsLog('# x')).toBeUndefined();
  });
});

/** PERMISSIONS with §1 as the emitter writes it once some key is reserved: a last cell, `yes` or `—`. */
const withColumn = (md: string, mark: (key: string) => string) =>
  md
    .replace(
      '| Key | Description | Declared by |\n| --- | --- | --- |',
      '| Key | Description | Declared by | Reserved to a system principal |\n| --- | --- | --- | --- |',
    )
    .replace(/^(\| `(list:[a-z]+)` \| [^\n]+ \| `x` \|)$/gm, (_, row: string, key: string) => `${row} ${mark(key)} |`);

describe('parsePermissions — the registry’s reservation column', () => {
  it('reads which keys are reserved, and the descriptions as before', () => {
    const v = parsePermissions(withColumn(PERMISSIONS, (k) => (k === 'list:manage' ? 'yes' : '—')));
    expect([...v.reserved]).toEqual(['list:manage']);
    expect(v.registryUnreadable).toBeUndefined();
    expect(v.descriptions.get('list:manage')).toBe('Rename and share a list');
  });

  it('its twin: no column is nothing reserved, never unreadable', () => {
    const v = parsePermissions(PERMISSIONS);
    expect([...v.reserved]).toEqual([]);
    expect(v.registryUnreadable).toBeUndefined();
  });

  it('takes the reservation from the last cell, so a pipe in a description cannot move it', () => {
    const piped = withColumn(PERMISSIONS, (k) => (k === 'list:manage' ? 'yes' : '—')).replace('Rename and share a list', 'Rename \\| share a list');
    const v = parsePermissions(piped);
    expect([...v.reserved]).toEqual(['list:manage']);
    expect(v.descriptions.get('list:manage')).toBe('Rename | share a list');
  });

  it('a header or a reservation cell it cannot read is unreadable, never nothing reserved, and concept.md refuses it', () => {
    for (const md of [
      withColumn(PERMISSIONS, (k) => (k === 'list:manage' ? 'maybe' : '—')),
      PERMISSIONS.replace('| Key | Description | Declared by |', '| Key | Description | Declared by | Holder |'),
    ]) {
      const v = parsePermissions(md);
      expect(v.registryUnreadable).toEqual(expect.any(String));
      expect(v.descriptions.size).toBe(0);
      expect(v.reserved.size).toBe(0);
      expect(() => syncConcept(DOC, { model: MODEL, permissionsMd: md })).toThrow(PermissionsFormatError);
    }
  });
});

describe('parsePermissions — system-held roles (§2a, K-55)', () => {
  /**
   * PERMISSIONS as `lint:permissions` writes it once a role is declared `holder: 'system'`: a key
   * reserved in §1, held by §2a's role under the person roles. The emitter's own output is read back
   * in `tools/reserved-keys.test.mts`.
   */
  const SYSTEM = withColumn(
    PERMISSIONS.replace('| `list:manage` | Rename and share a list | `x` |', '$&\n| `list:reap` | Reap abandoned lists | `x` |'),
    (k) => (k === 'list:reap' ? 'yes' : '—'),
  ).replace(
    '| `member` | `list:create` |\n',
    "$&\n### 2a. System-held roles — a platform host's standing principal\n\n| Role | Permissions |\n| --- | --- |\n| `reaper` | `list:reap` |\n",
  );

  it('reads the person roles alone, and the system-held role apart from them', () => {
    const v = parsePermissions(SYSTEM);
    // Read as one table, §2a's header was a role named `Role` and its rule one named `---`.
    expect(v.roles).toEqual([{ role: 'member', keys: ['list:create'] }]);
    expect(v.systemRoles).toEqual([{ role: 'reaper', keys: ['list:reap'] }]);
    expect([...v.reserved]).toEqual(['list:reap']);
    expect(v.entityGrants).toEqual([{ entityType: 'list', keys: ['list:manage'] }]);
  });

  it('its twin: a file without §2a, older than it or with no system-held role, has none and the same roles', () => {
    expect(parsePermissions(PERMISSIONS).systemRoles).toEqual([]);
    expect(parsePermissions(PERMISSIONS).roles).toEqual(parsePermissions(SYSTEM).roles);
  });

  it('concept.md shows the system-held role in its own table, never among the roles a person is given', () => {
    const region = [
      '| Role | What they can do |',
      '| --- | --- |',
      '| `member` | `list:create` — Create lists of your own |',
      '',
      'Held by a platform host, never given to a person:',
      '',
      '| Role | What it can do |',
      '| --- | --- |',
      '| `reaper` | `list:reap` — Reap abandoned lists |',
      '',
      'Shared one record at a time, without a role:',
      '',
      '| Record | What the person it is shared with can do |',
      '| --- | --- |',
      '| `list` | `list:manage` — Rename and share a list |',
    ];
    expect(syncConcept(DOC, { model: MODEL, permissionsMd: SYSTEM })).toContain(
      `<!-- substrat:roles -->\n\n${region.join('\n')}\n\n<!-- /substrat:roles -->`,
    );
    expect(syncConcept(DOC, inputs)).not.toContain('Held by a platform host');
  });

  it('with only system-held roles, concept.md says no role a person can be given is defined — not that none is', () => {
    const only = SYSTEM.replace('| `member` | `list:create` |\n', '');
    expect(parsePermissions(only).roles).toEqual([]);
    const out = syncConcept(DOC, { model: MODEL, permissionsMd: only });
    expect(out).toContain(
      '<!-- substrat:roles -->\n\n_No role a person can be given is defined._\n\nHeld by a platform host, never given to a person:\n\n| Role | What it can do |',
    );
    expect(out).not.toContain('_No roles are defined._');
    // Its twin: no role of either kind is still "no roles".
    expect(syncConcept(DOC, { model: MODEL, permissionsMd: PERMISSIONS.replace('| `member` | `list:create` |\n', '') })).toContain(
      '<!-- substrat:roles -->\n\n_No roles are defined._\n',
    );
  });

  it('a Roles sub-section it does not know is returned by title, and adds no role', () => {
    const extra = SYSTEM.replace('## 3. Coverage', '### 2b. Delegated roles\n\n| Role | Permissions |\n| --- | --- |\n| `deputy` | `list:create` |\n\n## 3. Coverage');
    const v = parsePermissions(extra);
    expect(v.roles.map((r) => r.role)).toEqual(['member']);
    expect(v.systemRoles.map((r) => r.role)).toEqual(['reaper']);
    const roles = permissionsSections(extra).find((s) => s.title.startsWith('Roles'))!;
    expect(readRolesSection(roles).unknown.map((s) => s.title)).toEqual(['Delegated roles']);
  });

  it('a file that opens on its first section, with no title above it, still has that section', () => {
    const bare = PERMISSIONS.replace('# Permission snapshot\n\n', '');
    expect(bare.startsWith('## 1. Registry')).toBe(true);
    expect(parsePermissions(bare).descriptions.get('list:create')).toBe('Create lists of your own');
  });

  it('a sub-section under any section is never read as more rows of that section’s table', () => {
    const v = parsePermissions(`${PERMISSIONS}\n### 4a. Retired shapes\n\n| Entity type | Permissions |\n| --- | --- |\n| \`old\` | \`list:create\` |\n`);
    expect(v.entityGrants).toEqual([{ entityType: 'list', keys: ['list:manage'] }]);
  });
});

describe('parsePermissions — the Operations section (#2384)', () => {
  const OPS = [
    '## 5. Operations — which key each checks',
    '',
    '| Operation | Key | Checked on | Declared by |',
    '| --- | --- | --- | --- |',
    '| `todo/rename` | `list:manage` | one `list`, id from `listId` | `@acme/todo` |',
    '| `todo/mine` | `list:read`, `list:manage` | each row, by a proof walk | `@acme/todo` |',
    '| `todo/raw` | — checked in code, not declared — | — | `@acme/todo` |',
    '| `todo/accept` | — none — | nothing: the invite is the authority | `@acme/todo` |',
    '| `todo/old` | — not readable: bound by a kernel that does not carry declarations — | — | `@acme/todo` |',
    '',
  ].join('\n');

  it('reads each operation’s declared keys and what they narrow to', () => {
    const v = parsePermissions(`${PERMISSIONS}\n${OPS}`);
    expect(Object.fromEntries(v.operations ?? [])).toEqual({
      'todo/rename': { keys: ['list:manage'], checkedOn: 'one `list`, id from `listId`', declared: true },
      'todo/mine': { keys: ['list:read', 'list:manage'], checkedOn: 'each row, by a proof walk', declared: true },
      // The cell is prose: its comma is not a list, and it names no key.
      'todo/raw': { keys: [], checkedOn: '—', declared: false },
      'todo/accept': { keys: [], checkedOn: 'nothing: the invite is the authority', declared: true },
      // `todo/old` is absent: "not readable" says nothing about what it checks, so it is not "not declared".
    });
  });

  it('its twin: a file with no Operations section has no `operations` — absent, never "none"', () => {
    expect(parsePermissions(PERMISSIONS).operations).toBeUndefined();
  });
});

describe('parsePermissions — the Operations table, judged as the classifier judges it (#2384)', () => {
  for (const [shape, { body, operations, unknownFor }] of Object.entries(READABLE_OPERATIONS)) {
    it(`readable: ${shape}`, () => {
      const v = parsePermissions(withOperations(PERMISSIONS, body));
      expect(v.operationsUnreadable).toBeUndefined();
      expect(v.operations?.size).toBe(operations);
      expect(v.operationsUnknownFor).toEqual(unknownFor);
    });
  }
  for (const [shape, body] of Object.entries(MALFORMED_OPERATIONS)) {
    it(`unreadable, and says so: ${shape}`, () => {
      const v = parsePermissions(withOperations(PERMISSIONS, body));
      expect(v.operationsUnreadable).toEqual(expect.any(String));
      expect(v.operations).toBeUndefined();
    });
  }
});

describe('entityDiagram / lifecycleDiagram', () => {
  it('draws an edge an event consumer performs, labelled as the event (#3824)', () => {
    const out = lifecycleDiagram('job', {
      field: 'state',
      initial: 'queued',
      states: { queued: { onEvent: { 'job.run-ended': 'done' } }, done: { terminal: true } },
    });
    expect(out).toContain('s2 --> s1 : event job.run-ended');
    // a state with an edge out is not drawn as an ending
    expect(out).not.toContain('s2 --> [*]');
    expect(out).toContain('s1 --> [*]');
  });


  it('are the generated regions themselves, so `substrat plan` draws what concept.md draws', () => {
    const synced = syncConcept(DOC, inputs);
    expect(synced).toContain(`<!-- substrat:entities -->\n\n${entityDiagram(MODEL)}\n\n<!-- /substrat:entities -->`);
    expect(synced).toContain(lifecycleDiagram('list', MODEL.lifecycles!.list!));
  });
});
