# Brute-force similarity inside a scope

Evidence for [#2500](https://github.com/substrat-run/substrat/issues/2500), the spike
[K-57](../../docs/decisions/K-057-a-semantic-index-is-scope-local-a-semantic-read-is-declared-eventual-an-external-index-only-as-a-store-driver.md)
asks for before a semantic index is built: brute-force similarity over a table at 1k, 10k and 100k
chunks per scope, which decides whether the first shape is an in-scope table or a scope-store driver.
Only the findings are kept here. The experiment code is not: it ran from commit `f948ed884` of the
pull request that added this file, whose commits hold it, and [Method](#method) below says what it did.

**The short answer.** An in-scope table is the first shape. A query reads every row of the index
once, so its cost grows with the chunk count and nothing else: about 6 ms at 1k chunks, 24 ms at
10k and 200 ms at 100k for 1024-dimension float32 vectors in local workerd, and 100,000 rows read
at 100k. That is well inside what a scope can serve at the sizes a first vertical has. What sets the
ceiling is not the arithmetic but the rest of the object: a Durable Object runs one call at a time,
so every other call to the scope waits for the whole query, and 100k chunks take 463 MB of the
scope's storage. A read must stream its rows (a materialized read of 100k chunks holds 391 MB, three
times an isolate's 128 MB), and a scope past some tens of thousands of chunks is where a store
driver starts to pay. [What it means](#what-it-means) proposes the numbers.

## Method

One Durable Object class in local workerd (miniflare 4.20260730.0, workerd 1.20260730.1), driven
from Node over `dispatchFetch`, and the same table and query on better-sqlite3 13.2.0 in Node 22 for
the pure adapter. Both run on one developer machine (Apple silicon), so the times are a lower bound
for production, not a forecast of it.

- **The table.** `chunks (id INTEGER PRIMARY KEY, entity TEXT, kind TEXT, vec BLOB)`, with an index
  on `(kind, id)`. Ten `kind` values round robin stand for a column a read could narrow by (an entity
  type, or what the caller may read).
- **The vectors.** Made up: a deterministic generator, normalized, so both hosts fill the same ones.
  No model is called. Three shapes: 1024 dimensions as float32 (the dimension of the embedding model
  the platform's catalogue proposes as its default, #4723), the same quantized to int8, and 384
  dimensions as float32.
- **The fill.** `n` rows in batches of 500, each batch one transaction (`transactionSync` in the
  object).
- **The query.** Top 10 by dot product over every row, streaming the cursor: one row held at a time,
  plus the ten best. Run five times; the median is reported. The narrowed query reads one `kind`
  (10 % of the rows) through the index.
- **The rebuild.** Every row deleted, then the fill again. The model calls a real rebuild makes are
  counted below, not made.
- **Measured.** Time from Node around each call (inside workerd, `Date.now()` does not move while
  code runs, so in-object timing reads zero); `cursor.rowsRead` and `rowsWritten` from the object;
  `databaseSize` for storage; and what a `toArray()` of the whole index holds. A no-op round trip to
  the object took a median of 1.5 ms, included in every workerd time.

The two hosts agree: every shape's top three are the same rows on both, and int8 returns the same
three as float32 at every size (at 100k, two of them in swapped order).

## Results

### Durable Object SQLite (local workerd)

| Shape | Chunks | Query (median) | Rows read | Narrowed to 10 % | Storage | Per chunk | Fill | Rebuild (rows written) | `toArray()` holds |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1024 float32 | 1,000 | 6.0 ms | 1,000 | 1.1 ms | 4.6 MB | 4,637 B | 43 ms | 41 ms (3,000) | 3.9 MB |
| 1024 float32 | 10,000 | 24.0 ms | 10,000 | 4.4 ms | 46 MB | 4,626 B | 365 ms | 347 ms (30,000) | 39 MB |
| 1024 float32 | 100,000 | 198.7 ms | 100,000 | 31.0 ms | 463 MB | 4,626 B | 3.7 s | 3.7 s (300,000) | 391 MB |
| 1024 int8 | 1,000 | 5.6 ms | 1,000 | 1.0 ms | 1.4 MB | 1,397 B | 35 ms | 34 ms (3,000) | 1.0 MB |
| 1024 int8 | 10,000 | 15.9 ms | 10,000 | 3.1 ms | 14 MB | 1,386 B | 327 ms | 315 ms (30,000) | 9.8 MB |
| 1024 int8 | 100,000 | 143.5 ms | 100,000 | 21.7 ms | 138 MB | 1,385 B | 3.2 s | 3.1 s (300,000) | 98 MB |
| 384 float32 | 1,000 | 2.7 ms | 1,000 | 0.9 ms | 2.1 MB | 2,077 B | 20 ms | 20 ms (3,000) | 1.5 MB |
| 384 float32 | 10,000 | 13.9 ms | 10,000 | 2.8 ms | 21 MB | 2,069 B | 189 ms | 159 ms (30,000) | 15 MB |
| 384 float32 | 100,000 | 114.5 ms | 100,000 | 19.0 ms | 207 MB | 2,069 B | 1.7 s | 1.8 s (300,000) | 147 MB |

The narrowed query read `n / 10 + 1` rows. A fill writes two rows per chunk (the row and its index
entry), and a rebuild writes three (the delete, then both again).

### better-sqlite3 (the pure adapter's engine)

| Shape | Chunks | Query (median) | Narrowed to 10 % | File | Rebuild | Heap growth over five queries |
|---|---:|---:|---:|---:|---:|---:|
| 1024 float32 | 1,000 | 2.5 ms | 0.4 ms | 4.6 MB | 21 ms | 0.2 MB |
| 1024 float32 | 10,000 | 28.4 ms | 2.3 ms | 46 MB | 145 ms | 0.3 MB |
| 1024 float32 | 100,000 | 289.6 ms | 36.5 ms | 463 MB | 1.6 s | 0.1 MB |
| 1024 int8 | 1,000 | 5.0 ms | 0.3 ms | 1.4 MB | 22 ms | 0.3 MB |
| 1024 int8 | 10,000 | 28.9 ms | 2.9 ms | 14 MB | 187 ms | 5.6 MB |
| 1024 int8 | 100,000 | 245.2 ms | 34.6 ms | 138 MB | 1.8 s | 2.9 MB |
| 384 float32 | 1,000 | 1.5 ms | 0.2 ms | 2.1 MB | 9 ms | 12.9 MB |
| 384 float32 | 10,000 | 13.2 ms | 1.0 ms | 21 MB | 71 ms | 3.4 MB |
| 384 float32 | 100,000 | 168.2 ms | 20.5 ms | 207 MB | 743 ms | 4.8 MB |

The heap does not grow with the chunk count: a streamed read holds one row. The small figures are
the collector's timing, not the index.

### A rebuild's model calls

Neither run calls a model, so the rows written above are the storage half of a rebuild. The other
half is one embedding per chunk: 100,000 chunks are 100,000 embeddings, which at a batch of 100 per
call is 1,000 model calls, each metered as D-59's provider rows and D-101's budget would meter it.
The writes are cheap beside them (a 500-row batch took about 18 ms in the object). What a rebuild
costs is the model calls, and how long it takes is how fast the embedder answers and how the job is
paced, not the table.

## What it means

1. **Start with an in-scope table.** At 10k chunks a full query is tens of milliseconds and 10,000
   rows read on both hosts. No extension is needed, and the table sits inside the scope's erase,
   export, wipe and residency paths, as K-57 wants.
2. **Stream the read, always.** The cursor has to be iterated, never materialized: a `toArray()` of
   100k 1024-dimension chunks is 391 MB, three times an isolate's 128 MB, and one of 30k (about 117 MB) is already at it. Local
   workerd does not enforce that limit, so the spike could only measure what such a read would hold;
   a streamed read held nothing that grew with the index on either host.
3. **The ceiling is the object, not the query.** A Durable Object runs one call at a time, so a 200 ms
   query at 100k chunks is 200 ms during which the scope answers nothing else, slower on production
   hardware than here. Proposed: the in-scope table serves up to **50,000 chunks** per scope (about
   100 ms here at 1024 float32), and a scope past it moves its index to a store driver, which K-57
   already allows. The figure is a proposal for #2500, not a measurement of a limit.
4. **Narrowing pays in proportion.** Reading one `kind` through an index read 10 % of the rows and
   took about 15 % of the time. If the read filters for the caller (open in #2500), a filter the
   table can index (an entity type, or the entity ids the caller may read) makes it cheaper, not
   dearer.
5. **int8 is a later choice, not the first.** It cuts storage to 30 % and the 100k query by about a
   quarter, and returned the same top three here. Made-up vectors cannot say what it does to recall
   on real text, so float32 is the first shape and quantization is measured on real embeddings when
   a scope grows.
6. **A rebuild is the embedder's cost.** Writing 100k rows again took under 4 s; the model calls are
   the bill and the pace. A restore or fork that refills an index re-embeds every chunk, so it has
   to run as a paced background job that reports the scope as unindexed meanwhile, which K-57's
   freshness figures are for.

## What was not measured

- Production hardware, a deployed object's CPU limit, or contention from other calls to the same
  scope. All times are one machine, one caller.
- Recall on real text: the vectors are random, so they show cost, not quality.
- The memory limit of a production isolate, which local workerd does not enforce.
- A store driver. The spike measures the in-scope table only; a driver is the shape past the
  ceiling, and its own spike belongs to the scope that first reaches it.
