# Substrat, end to end

This is the book. The rest of these docs are a reference — you arrive with a question,
find the page that answers it, and leave. That works well once you know the shape of the
system, and badly before. Nothing in a reference tells you how the pieces *join*: which
thing calls which, what happens between the moment a request lands and the moment a row
is written, who retries what when it fails.

So this section is the other thing. Fifteen chapters, meant to be read in order, front to
back, in a long afternoon. It assumes nothing except that you have written server software
before. It repeats very little — where a reference page already says a thing well, this
book links to it and moves on.

## What you will know at the end

::: info Target architecture
The book describes the platform as it runs. Four things it walks through are being replaced: the
shared secret between the router and an app, the control plane as the one that drains every scope,
the pass that runs every fifteen minutes, and the one directory object that holds every tenant's
rows. Much of what replaces them is built and switched off, and the chapters say which. The chapters say so where they describe them.
[Where the platform is going](https://github.com/substrat-run/substrat/blob/main/docs/target-architecture.md)
says, part by part, what is decided and what is built.
:::

- What the words mean: the five concepts, scope, module, app, store and dependency, and the
  words around them: tenant, door, plugin, the spine, consumer, executor, connector, platform
  intent, job, delivery broker, request id.
- What a scope is, why every one of them is its own database, and what that buys.
- The complete path of one HTTP request, from hostname to SQL and back, with every hop
  named, including the door that decides who a signed-in person is in this app.
- What a handler can reach, what it cannot, and why each ban exists. Also why plain SQL with
  no query builder is safe enough, why timestamps are text, and what a slow `await` blocks. And
where work too heavy for a worker goes: a job, run in a container the platform supplies.
- How an event gets from `ctx.emit` to a consumer in another module, what happens when
  the consumer throws, and which failures retry and which do not. Also how a platform intent
  gets run in seconds instead of at the next sweep, and the delivery broker that is to own every
  message after commit.
- How permission checks are answered without a network call.
- Why published modules never call each other, and what they do instead.
- How notifications turn an occasion into durable email or a daily digest, and how the
  assistant module separates conversation history, a running model and approval of a change.
- Where the line between a module and another app falls, and what crosses it: peer calls and
  exported events, a plugin that takes its people from another app, a call made as the
  signed-in person, and an app that creates tenants.
- What the platform supplies for screens, and what it deliberately does not.
- What `substrat push` actually does, who builds the release, and what happens to data across a
  version change, including a migration that would lose it. What a breaking change to an app
  other tenants install becomes, and what an environment beside production is.
- What the two background clocks are, what each sweeps, and why both are alarms rather
  than crons.
- What the platform records about a running app, from sampled traffic to exact event history,
  how one request id joins a response, its log lines, its events and the records it touched, and
  how one trace id follows it across apps.
- Which log is the audit log for which question, and how events leave their scope for a lake
  you can query with SQL, and what an app holds about one person.
- How an app meters and bills its own customers, how the platform meters a tenant and prices
  what it costs, and what is not counted yet.
- What breaks in production, where you look, and what the lifecycle states mean.

## How to read it

Straight through. Each chapter ends where the next begins, and later chapters lean on
earlier ones — chapter 5 assumes chapter 4's picture of a handler, chapter 11 assumes
chapter 5's outbox, chapter 8 leans on chapters 3 and 6, and chapters 12 to 14 assume
chapters 4 and 5. If a word stops you, the glossary is
at the end of chapter 1. The **Next** link at the foot of every page is the intended path.

Two chapters are worth reading even out of order, because they are the ones the
reference genuinely does not cover anywhere: [The life of one
event](/book/05-one-event) and [The two clocks](/book/11-the-two-clocks).

## Read it in one file

The whole book is also published as a single document, three ways:

- **[book.epub](/book.epub)** — a real EPUB 3, with a cover and a table of contents. The
  link downloads the file; open it from there in Apple Books, Kobo, or anything else that
  reads EPUB, and it remembers where you got to and lets you set the type the way you like
  it. On a phone that is one step more than tapping a link — see below.
- **[book.txt](/book.txt)** — every chapter concatenated, plain markdown. Good for
  printing, for `pandoc`, or for handing to a model in one shot.
- **<a href="/book/read.html" target="_self">book/read.html</a>** — the same thing as one
  scrolling, printable web page.

All three are generated from these chapters at build time, so they cannot fall behind.
The EPUB and printable HTML include the diagrams; the text edition describes those
same figures in words.

::: tip Reading it on a phone
There is no URL that opens Books directly — iOS decides that from the file itself. Tapping
**book.epub** in Safari downloads it; opening it from Files then offers Books, which syncs
it to your other devices. On a Mac, double-clicking the download does the same thing in one
step.
:::

If you want the *reference* in one file instead — every page on this site, not just the
book — that is [llms-full.txt](/llms-full.txt), and the index agents read first is
[llms.txt](/llms.txt).

## What changed in this edition

**Fourth edition, 7 December 2026.** This edition reviews the three complete weeks
[16–22 November](/changelog/2026-w47), [23–29 November](/changelog/2026-w48) and
[30 November–6 December](/changelog/2026-w49), and what merged on 7 December. No chapter is
new and none moved, so every address from the third edition still works.

**The words changed.** The platform now describes itself with five concepts: scope, module,
app, store and dependency. What earlier editions called a *vertical* is an **app**, an *engine*
is a **published module**, a store's *kind* is its **driver**, and a *first-party* connector is a
**platform connector**. The book uses the new words throughout, and the glossary at the end of
chapter 1 is rewritten around them. The code, package names and page addresses keep the old
words, so chapter 7's address still says *engines-and-verticals*. The question the third edition
left open, whether a module and a vertical need two words, is answered by that change.

| If you read the previous edition | Where to return |
|---|---|
| The five concepts and the rewritten glossary | [Chapter 1](/book/01-why-a-substrate) |
| Scope types, a parent scope and the home scope; a store call's proof; no store shared between apps | [Chapter 2](/book/02-tenants-and-scopes) |
| The router's routes read from the edge, with a lifecycle delivered to the deployment; geo headers and `traceparent`; the generated worker entry and self sign-up | [Chapter 3](/book/03-one-request) |
| Jobs, container passes and their one public read, and processes; `ctx.storeProof` and `ctx.personProfile` | [Chapter 4](/book/04-inside-an-operation) |
| One call contract for every connector; connections keyed on the account; mail-in limits; the delivery broker, built and off by default; `asyncapi.json` | [Chapter 5](/book/05-one-event) |
| Roles per scope type; the directory split, behind switches | [Chapter 6](/book/06-permissions-and-identity) |
| The new words for engines and verticals; an approved assistant call as a process; modules taking the kernel as a peer | [Chapter 7](/book/07-engines-and-verticals) |
| Dependencies; a queued peer call's three outcomes; the person contract's profile and erasure; contracts other people publish, as a design | [Chapter 8](/book/08-apps-made-of-apps) |
| Environments beside production; a breaking change as a new major; previews on request and smaller forks; a promote's reconcile on wake; builds refused when an emitted file differs | [Chapter 10](/book/10-one-deploy) |
| Work due by event from the scope's own alarm; the pass becoming a check, and which parts of that are switched off | [Chapter 11](/book/11-the-two-clocks) |
| One trace across every hop and *Follow its trace*; trace rates per app | [Chapter 12](/book/12-seeing-what-happened) |
| Subject access; erasure reaching dependent apps and broker messages; the directory's logs in the lake | [Chapter 13](/book/13-audit-and-the-lake) |
| The daily cost rollup, the markup schedule, the second account of model calls, prices on the Billing page | [Chapter 14](/book/14-metering-and-billing) |

Chapter 9 gains the event contract on `/api/docs` and a line on words in your own language, and
chapter 15 adds symptoms for the new failure shapes and refreshes what is not solved.

## A note on honesty

Substrat is 0.x. Several things in this book are described as built because they are,
and a few are described as not built because they are not. Where a mechanism has a known
gap, the chapter says so in the place you would otherwise assume it was covered, rather
than in a footnote. [What Substrat doesn't have (yet)](/guide/what-substrat-lacks) is the
concentrated version of that.
