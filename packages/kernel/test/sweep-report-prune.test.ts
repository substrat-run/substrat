/** #4282: which journal rows the prune deletes, and that its cost stays with the batch. */
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { pruneSweepReports, SWEEP_REPORT_PRUNE_BATCH, SWEEP_REPORT_RETENTION_DAYS } from '../src/sweep-report-prune.js';
import { ulidFloor } from '../src/ulid.js';

const NOW = '2026-06-30T00:00:00.000Z';
const daysAgo = (days: number, ms = 0) => new Date(Date.parse(NOW) - days * 86_400_000 + ms).toISOString();

function journal() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE _substrat_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE _substrat_platform_requests (id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, requested_at TEXT NOT NULL)`);
  const insert = db.prepare('INSERT INTO _substrat_platform_requests VALUES (?, ?, ?, ?)');
  const scanned: number[] = [];
  return {
    add: (id: string, at: string, kind = 'sweep-runs', status = 'done') => void insert.run(id, kind, status, at),
    ids: () => (db.prepare('SELECT id FROM _substrat_platform_requests ORDER BY id').all() as { id: string }[]).map((r) => r.id),
    scanned,
    sql: {
      all: (q: string, ...p: (string | number | null)[]) => {
        const rows = db.prepare(q).all(...p) as Record<string, unknown>[];
        if (q.includes('_substrat_platform_requests')) scanned.push(rows.length);
        return rows;
      },
      run: (q: string, ...p: (string | number | null)[]) => void db.prepare(q).run(...p),
    },
  };
}

/** An id minted at `at`: the walk is bounded by the time an id carries. */
const idAt = (at: string, n: number) => ulidFloor(Date.parse(at)).slice(0, 10) + String(n).padStart(16, '0');

/** Add a row minted at `at`, and answer its id. */
function mint(j: ReturnType<typeof journal>, at: string, n: number, kind?: string, status?: string): string {
  const id = idAt(at, n);
  j.add(id, at, kind, status);
  return id;
}

it('deletes only reports that landed and are past the retention', () => {
  const j = journal();
  mint(j, daysAgo(30), 1);
  const old = [
    mint(j, daysAgo(30), 2, 'sweep-runs', 'pending'),
    mint(j, daysAgo(30), 3, 'sweep-runs', 'failed'),
    mint(j, daysAgo(30), 4, 'send-email'),
    mint(j, daysAgo(30), 5, 'connector:x'),
  ];
  mint(j, daysAgo(SWEEP_REPORT_RETENTION_DAYS, -1), 6);
  const young = [mint(j, daysAgo(SWEEP_REPORT_RETENTION_DAYS), 7), mint(j, NOW, 8)];
  expect(pruneSweepReports(j.sql, NOW)).toBe(2);
  expect(j.ids()).toEqual([...old, ...young]);
  expect(SWEEP_REPORT_RETENTION_DAYS).toBe(7);
  expect(SWEEP_REPORT_PRUNE_BATCH).toBe(500);
});

it('keeps a row that says it is young under an old id', () => {
  const j = journal();
  mint(j, daysAgo(30), 1);
  j.add(idAt(daysAgo(20), 2), NOW);
  expect(pruneSweepReports(j.sql, NOW)).toBe(1);
  expect(j.ids()).toEqual([idAt(daysAgo(20), 2)]);
});

it('takes a backlog a batch at a time, and never looks at a row it kept twice', () => {
  const j = journal();
  const mail = [0, 1, 2, 3].map((n) => mint(j, daysAgo(30), n, 'send-email'));
  for (let n = 0; n < 4; n++) mint(j, daysAgo(20), n);
  const newest = mint(j, NOW, 0);
  const gone = [1, 2, 3, 4].map(() => pruneSweepReports(j.sql, NOW, 3));
  expect(gone).toEqual([0, 2, 2, 0]);
  expect(j.scanned).toEqual([3, 3, 2, 0]);
  expect(j.ids()).toEqual([...mail, newest]);
});

it('reads no row of the days it keeps, however many there are', () => {
  const j = journal();
  for (let n = 0; n < 10; n++) mint(j, daysAgo(1), n);
  expect(pruneSweepReports(j.sql, NOW, 3)).toBe(0);
  expect(j.scanned).toEqual([0]);
  // One report ages out: that one is read, and not the young rows after it.
  mint(j, daysAgo(8), 0);
  expect(pruneSweepReports(j.sql, NOW, 3)).toBe(1);
  expect(j.scanned).toEqual([0, 1]);
});
