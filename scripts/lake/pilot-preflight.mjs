/**
 * #3472: the judge behind `scripts/lake-pilot-preflight.mjs` — what has to hold, for one tenant and
 * app, before the broker-to-lake pilot's controlled event is worth running, and who owes each step
 * that does not. No I/O, so the rules are tested on their own (`pilot-preflight.test.mjs`). The
 * protocol it precedes is `docs/architecture/broker-lake-pilot.md` (§2, preconditions; §3, the
 * controlled event); the check after the event is `pilot-judge.mjs`.
 *
 * It judges four staff reads the caller made, never anything it reads itself:
 *
 * - the readiness read (`GET /api/delivery-broker/retirement-readiness`, `limit`): each scope's
 *   broker mode, `platformBroker`, and the configured intents and lake paths;
 * - each primary scope's directory record (`GET /api/tenants/:t/scopes/:s`): `servingRef` and the
 *   bound version;
 * - each primary scope's comparison (`GET /api/delivery-broker/comparison`, since a window): how
 *   many events and intents it committed, which is how quiet it is;
 * - the serving version's flow (`GET /api/verticals/:app/versions/:id/flow`): the event types it
 *   declares, for the controlled event.
 *
 * Plus one read only an owner can make: the serving script's bindings from Cloudflare (§2,
 * precondition 5), handed in as a file. Without it the delivery-events binding is inferred from the
 * version's upload time against the deploy that first carried the stream setting, and an upload
 * after that deploy is `unread`, never assumed bound.
 *
 * Every item is `met`, `owed` (a step someone has to take, named) or `unread` (not decidable from the
 * reads given). The delivery-events binding is marked `forEvent: false`: the app's event reaches the
 * lake through the broker's lake receiver and the control plane's own outbox stream, so the binding
 * is needed for the pilot's `delivery-events` claim, not for the event's delivery by the broker.
 * Payload sealing is not an item at all: its switch is deployment-wide and a separate owner decision
 * (§3.1), and the pilot app emits nothing classified for it to seal.
 */

/** The binding the uploader puts on a pushed app for the broker's delivery events (#3798). */
export const DELIVERY_LAKE_BINDING = 'SUBSTRAT_BROKER_DELIVERY_LAKE';
/** How long the controlled event's trial runs (§4: commit, then checks to T0 + 21 min). */
export const TRIAL_MS = 30 * 60_000;
/**
 * A scope is quiet when its past rate predicts fewer than this many other events in the trial's half
 * hour: one stray event in four trials. The latency comparison needs a window with only the test
 * event, even when `--event` supplies its id to the lake read.
 */
export const QUIET_EXPECTED_MAX = 0.25;

const ULID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** The millisecond a ULID was minted at (its first ten characters), or undefined for anything else. */
export function ulidTime(id) {
  if (typeof id !== 'string' || !/^[0-9A-HJKMNP-TV-Z]{26}$/.test(id)) return undefined;
  let ms = 0;
  for (const ch of id.slice(0, 10)) ms = ms * 32 + ULID_ALPHABET.indexOf(ch);
  return ms;
}

/** A parsed bindings value: Cloudflare's envelope, its `result` array, or one `{name, type}` object. */
export function bindingsOf(raw) {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.result)
      ? raw.result
      : raw && typeof raw === 'object' && typeof raw.name === 'string' && typeof raw.type === 'string'
        ? [raw]
        : undefined;
  if (!list) return undefined;
  return list.filter((b) => b && typeof b.name === 'string' && typeof b.type === 'string').map((b) => ({ name: b.name, type: b.type }));
}

/**
 * The bindings file's text. Precondition 5's read pipes the response through
 * `jq -c '.result[] | select(.type == "pipelines") | {name, type}'`, which writes one object per line,
 * or nothing when the script binds no pipeline: so an empty file is no binding (`[]`), and
 * newline-delimited objects are read line by line. The unfiltered `curl` response (the envelope), a
 * bare array and a single object are read too. Undefined for anything else.
 */
export function parseBindings(text) {
  const trimmed = String(text).trim();
  if (trimmed === '') return [];
  try {
    return bindingsOf(JSON.parse(trimmed));
  } catch {
    /* not one JSON value: try one per line */
  }
  const out = [];
  for (const line of trimmed.split('\n')) {
    if (!line.trim()) continue;
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      return undefined;
    }
    const list = bindingsOf(value);
    if (!list) return undefined;
    out.push(...list);
  }
  return out;
}

function quietOf(comparison, windowMs, scopeId) {
  if (!comparison || typeof comparison !== 'object' || comparison.truncated === true) return undefined;
  // A comparison that does not echo the scope asked for applied no filter (a broker from before the
  // filtered read): its counts are the whole app's, not this scope's.
  if (comparison.filter?.scopeId !== scopeId) return undefined;
  const events = Number(comparison.event?.compared);
  const intents = Number(comparison.intent?.compared);
  if (!Number.isFinite(events)) return undefined;
  const expected = (events * TRIAL_MS) / windowMs;
  return { events, intents: Number.isFinite(intents) ? intents : null, expectedInTrial: Math.round(expected * 1000) / 1000, quiet: expected < QUIET_EXPECTED_MAX };
}

/**
 * The quietest primary, active scope of the install (or the one asked for), with its record and
 * quietness. Fewest events wins, then fewest intents; a scope whose comparison is unread loses to any
 * read one.
 */
export function pickScope({ readiness, records = {}, comparisons = {}, windowMs, scopeId }) {
  const rows = Array.isArray(readiness?.scopes) ? readiness.scopes : [];
  const candidates = rows.filter((r) => (scopeId ? r.scopeId === scopeId : r.primary === true && r.status === 'active'));
  const ranked = candidates
    .map((row) => ({ row, record: records[row.scopeId], quiet: quietOf(comparisons[row.scopeId], windowMs, row.scopeId) }))
    .sort((a, b) => {
      if (!a.quiet !== !b.quiet) return a.quiet ? -1 : 1;
      if (!a.quiet) return 0;
      return a.quiet.events - b.quiet.events || (a.quiet.intents ?? 0) - (b.quiet.intents ?? 0);
    });
  return { chosen: ranked[0], considered: ranked.length, skipped: rows.length - candidates.length };
}

/**
 * The preflight's verdict. `streamSince` is when production's control plane first carried the
 * delivery-events stream setting for this app (an upload before it cannot hold the binding);
 * `bindings` is the owner's read of the serving script's bindings, when there is one.
 */
export function judgePreflight({ tenantId, app, readiness, records, comparisons, flow, bindings, streamSince, windowMs, eventType, scopeId }) {
  const { chosen, considered, skipped } = pickScope({ readiness, records, comparisons, windowMs, scopeId });
  const items = [];
  const item = (id, state, who, says, extra = {}) => items.push({ id, state, who, says, ...extra });
  const lit = `${tenantId}:${app}`;

  if (!chosen) {
    item('scope', 'owed', 'owner', scopeId
      ? `scope ${scopeId} is not one of the app's scopes in this tenant`
      : `no active primary scope of ${app} in tenant ${tenantId}: install the app, or name the tenant that has it`);
    return { outcome: 'owed', facts: { tenantId, app, considered, skipped }, items, steps: stepsOf(items) };
  }

  const { row, record, quiet } = chosen;
  const versionId = record?.verticalVersionId ?? null;
  const uploadedMs = ulidTime(versionId ?? undefined);
  const facts = {
    tenantId,
    app,
    scopeId: row.scopeId,
    considered,
    skipped,
    servingRef: record?.servingRef ?? null,
    versionId,
    versionUploadedAt: uploadedMs === undefined ? null : new Date(uploadedMs).toISOString(),
    broker: { mode: row.mode, platformBroker: row.platformBroker, intents: row.configured?.intents ?? null, lake: row.configured?.lake ?? null },
    binding: DELIVERY_LAKE_BINDING,
    quiet: quiet ?? null,
    declaredEvents: Array.isArray(flow?.declaredEvents) ? flow.declaredEvents.filter((e) => e.direction === 'emits').map((e) => e.type) : null,
  };

  if (!record) item('record', 'unread', 'checker', `the scope's directory record was not read: no servingRef or version`);

  if (row.mode === 'live') item('live', 'met', 'owner', `the broker is live for ${lit}`);
  else item('live', 'owed', 'owner', `the broker is ${row.mode} for the scope: serve a version of the app that hands everything to the broker`);

  const intents = row.configured?.intents;
  if (intents?.path === 'broker') item('intents', 'met', 'owner', 'intents are configured to the broker');
  else item('intents', 'owed', 'owner', `intents go to the ${intents?.path ?? 'unknown'} path${intents?.why ? ` (${intents.why})` : ''}${row.mode === 'live' ? '' : ', which a live scope changes'}`);

  if (row.platformBroker === true) item('platform-broker', 'met', 'owner', 'the serving version carries the platform broker');
  else if (row.platformBroker === 'unread') item('platform-broker', 'unread', 'checker', `the serving version's platformBroker was not read`);
  else item('platform-broker', 'owed', 'owner', 'the serving version has no platform broker: serve the app again after a release that supplies one');

  const lake = row.configured?.lake;
  if (lake?.path === 'broker') item('lake', 'met', 'owner', `the scope's lake is the broker's`);
  else item('lake', 'owed', 'owner', `the scope's lake is the ${lake?.path ?? 'unknown'} path${lake?.why ? ` (${lake.why})` : ''}: ${lakeRemedy(lake?.why, lit)}`);

  const sinceMs = streamSince === undefined ? undefined : Date.parse(streamSince);
  if (Array.isArray(bindings)) {
    const pipes = bindings.filter((b) => b.type === 'pipelines' && b.name === DELIVERY_LAKE_BINDING);
    if (pipes.length === 1) item('delivery-binding', 'met', 'owner', `${facts.servingRef ?? 'the serving script'} binds ${DELIVERY_LAKE_BINDING} (pipelines)`, { forEvent: false });
    else item('delivery-binding', 'owed', 'owner', `${facts.servingRef ?? 'the serving script'} does not bind ${DELIVERY_LAKE_BINDING}: serve the app again`, { forEvent: false });
  } else if (uploadedMs !== undefined && sinceMs !== undefined && !Number.isNaN(sinceMs) && uploadedMs < sinceMs) {
    item('delivery-binding', 'owed', 'owner',
      `the serving version was uploaded ${facts.versionUploadedAt}, before the stream setting reached production (${new Date(sinceMs).toISOString()}): serve the app again`,
      { forEvent: false });
  } else {
    item('delivery-binding', 'unread', 'owner', `whether ${facts.servingRef ?? 'the serving script'} binds ${DELIVERY_LAKE_BINDING} is the owner's read (§2, precondition 5); pass it with --bindings`, { forEvent: false });
  }

  if (!quiet) item('quiet', 'unread', 'checker', `the scope's comparison was not read (or was truncated): how quiet it is is unknown`);
  else if (quiet.quiet) item('quiet', 'met', 'checker', `${quiet.events} event(s) in the window, ~${quiet.expectedInTrial} expected in the trial's half hour`);
  else item('quiet', 'owed', 'owner', `${quiet.events} event(s) in the window, ~${quiet.expectedInTrial} expected in the trial's half hour: pick a quieter scope or a quieter time`);

  if (eventType === undefined) {
    item('event', 'unread', 'owner', facts.declaredEvents
      ? `choose the controlled event (one operation, one event, a record made for the trial) and pass --event-type; declared: ${facts.declaredEvents.join(', ')}`
      : `the serving version's declared events were not read`);
  } else if (!facts.declaredEvents) item('event', 'unread', 'checker', `the serving version's declared events were not read, so ${eventType} is not checked`);
  else if (facts.declaredEvents.includes(eventType)) item('event', 'met', 'owner', `${eventType} is declared by the serving version`);
  else item('event', 'owed', 'owner', `${eventType} is not an event the serving version declares`);

  const outcome = items.some((i) => i.state === 'owed') ? 'owed' : items.some((i) => i.state === 'unread') ? 'unread' : 'ready';
  return { outcome, facts, items, steps: stepsOf(items) };
}

/**
 * What moves the scope's lake to the broker, by the readiness read's reason
 * (`apps/control-plane/src/delivery-retirement-readiness.ts`, `DrainReason`). Only
 * `lake-not-switched` is the lake switch; the others are another switch, a serve or the deployment.
 */
export function lakeRemedy(why, lit) {
  switch (why) {
    case 'lake-not-switched':
      return `add ${lit} to DELIVERY_BROKER_LAKE`;
    case 'lake-not-shipped-from-drain-object':
      return 'the switch is set, but this control-plane deployment cannot ship a scope\'s lake from its drain object: its deployment configuration, not the switch';
    case 'not-switched':
    case 'shadow-only':
      return 'follows the scope being live, above';
    case 'pushed-before-broker':
    case 'no-platform-broker':
      return 'serve the app again after a release that supplies the platform broker';
    case 'hands-off-nothing':
      return 'this scope hands off nothing (not an install): choose a primary scope';
    default:
      return `the readiness read's reason ${why ?? '(none)'} decides; see delivery-retirement-readiness.ts`;
  }
}

/** The owed and unread items as the order they are taken in: switches, serve, then the reads. */
function stepsOf(items) {
  const order = ['scope', 'record', 'live', 'intents', 'lake', 'platform-broker', 'delivery-binding', 'quiet', 'event'];
  return items
    .filter((i) => i.state !== 'met')
    .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
    .map((i) => ({ id: i.id, who: i.who, state: i.state, forEvent: i.forEvent !== false, says: i.says }));
}

/** 0 ready, 1 a step is owed, 2 only reads are missing. */
export function preflightExitCode(outcome) {
  return outcome === 'ready' ? 0 : outcome === 'owed' ? 1 : 2;
}
