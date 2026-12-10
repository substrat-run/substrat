# Re-running a read to keep a page current (the spike)

Evidence for [#4361](https://github.com/substrat-run/substrat/issues/4361) and
[rfc/live-client.md](../../docs/rfc/live-client.md). It asks three questions:

1. What does it cost a scope to run a page's read again and push the answer, against telling the page
   that something changed and letting it read again?
2. Which tables did a read depend on, and can that be known from the SQL text alone?
3. What does the socket side cost?

Only the findings are kept here (D-82). The experiment ran from commit `d84439b85` (full sha
`d84439b854ecd5f320f605d248647fccf616b5ae`), on the branch
`ao/substrat-795/live-rerun-probe-code`, which holds nothing else.

**The short answer.** Running a page's read again inside the scope costs 0.34 ms, and a permission check
alone 0.11 ms. So a scope that runs a read only to see whether the answer changed pays about three times
what an entity hint's check costs, and the request that follows costs the same read once more. A read's SQL
text names every table the read touches. A write's text does not: triggers and foreign keys reach tables it
does not name.

The first question assumed that answers might be sent over the socket. The design that came out of it sends
none ([live-client.md](../../docs/rfc/live-client.md) §2). The numbers are the same either way, and §8 there
adds them up.

## Method

Todo's own modules and generated entry, in local workerd (the vitest pool, compatibility date
2026-07-01), on an Apple M2 Pro that was busy with other work (load 10–15). One list with 500 items,
50 lists. "Inside" is the scope class's own `invoke` called 500 times from within the object, so it
carries everything an invocation carries today (input parse, guards, the transaction, output parse,
the consumer drain). Three runs; the numbers are the first two, the third was up to 30% slower
across the board.

**Read these as ratios, not as production figures.** No deployed object was used.

## 1. Running a read again

| Read | Inside the scope | One call over RPC | 200 calls at once, over RPC | Rows read | Answer |
|---|---|---|---|---|---|
| `todo/list-items`, empty list | 0.24 ms | 1.2 ms | 75–79 ms | 29 | 42 B |
| `todo/list-items`, 50 of 500, with `total` | 0.34 ms | 1.1 ms | 115 ms | 579 | 10.9 kB |
| `todo/list-items`, 200 of 500, with `total` | 0.57 ms | 1.4 ms | 230 ms | 729 | 43 kB |
| `todo/my-lists`, 50 lists, one check per list | 5.7 ms | 7.1 ms | 1,210–1,240 ms | 1,206 | 9.9 kB |

- A permission check costs about **0.11 ms** (`my-lists`: 5.7 ms for 50 checks).
- `total: true` reads every matching row: 500 of the 579 rows. The page itself reads 50.
- SHA-256 of the 10.9 kB answer: 0.006 ms. Serialising it: 0.01–0.03 ms. Neither matters.
- For comparison, one `todo/add-item` over RPC is 1.3–1.4 ms.
- The two RPC columns are measured in the caller, so they hold the coordinator and the hop as well as
  the scope. They are not scope time, and must not be compared with "Inside" as if they were.
- `my-lists` was asked for 50 of exactly 50 lists, so it had no next page. A list that hides rows and has
  one answers a sealed cursor with a random part: two runs over the same data then differ.

## 2. Which tables a statement touches

Every distinct statement the suites of Todo, Ticket0 and the SQLite host prepare, 3,397 of them. For
each: the table names found in its text by contracts' `tokenizeSql`, against the tables SQLite's own
plan opens (`EXPLAIN`, the `OpenRead`/`OpenWrite` root pages, trigger programs included).

| | Statements | Plan opens a table the text does not name |
|---|---|---|
| Reads | 2,362 | **0** |
| Writes | 1,035 | 86 |

The 86 are triggers (the state-move log, the attachment text index), foreign keys (a cascade, or a
parent looked up) and `sqlite_sequence`. So the tables a **write** may change are its named tables
closed over the schema's triggers and foreign keys, not its named tables alone. Virtual tables (182
statements) are opened by name and their shadow tables were not judged.

Three of the SQLite host's 3,086 run tests timed out with the census preload on (it `EXPLAIN`s every
statement). Their statements are still in the count.

## 3. Sockets

200 hibernatable sockets on one object, one message sent to each:

| Message | Time for all 200 |
|---|---|
| 200 B | 2.0–2.4 ms |
| 10 kB | 3.4–3.9 ms |
| 50 kB | 6.1–7.1 ms |

An attachment is refused above 16,384 bytes, its own encoding included (about 6 bytes).

## What was not measured

- Anything deployed: latency, the billed rows and duration, how long a wake takes.
- `Date.now()` does not advance during synchronous work in a deployed Worker, and it does locally
  ([Cloudflare's documentation](https://developers.cloudflare.com/workers/runtime-apis/performance/)).
  So code that paces itself by its own duration passes here and measures zero in production.
