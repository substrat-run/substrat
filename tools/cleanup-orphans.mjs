#!/usr/bin/env node
/**
 * Orphan cleanup — reclaim what deletion flows leave behind (dry-run by default).
 *
 * Deletion on the platform is deliberately tombstone-shaped: delete-org flips
 * statuses (`tenants.status = 'deleting'`, `scopes.status = 'archived'`,
 * `hostnames.status = 'failed'`) and only the snapshot reaper hard-deletes
 * anything. That keeps the audit trail, but three kinds of debris accumulate:
 *
 *   1. HOSTNAME rows whose scope is archived, gone, or under a deleting tenant —
 *      routing config that can never serve again. Removed via the audited
 *      `DELETE /hostnames/:hostname` (unbindHostname).
 *   2. FORK scopes (snapshots/previews) the cron sweep never reaps: their parent
 *      is archived or gone, their tenant is deleting, or their expiry passed but
 *      the sweep hasn't caught up. Reaped via the orchestrated
 *      `DELETE /tenants/:t/scopes/:s` — fork-only below the seam, so a
 *      mislabeled row fails closed there.
 *   3. WfP DISPATCH SCRIPTS nothing references: deploy is upload-then-record
 *      (api.ts), so a failed record leaves a namespace script nothing references.
 *      Referenced means named by a version (`deploymentRef`), an app (`servingRef`,
 *      earlier majors), a scope (`servingRef`) or a named environment (its own
 *      script, earlier majors); tools/dispatch-scripts.mjs decides (#4206: serving
 *      scripts were once listed here). If any app's environments cannot be read,
 *      none is called orphaned. Removed via the Cloudflare API (needs
 *      CLOUDFLARE_API_TOKEN). `--namespace` must be the namespace of the control
 *      plane `--cp` names: the TEST and production namespaces share one account, and
 *      every script of the other one is unreferenced by this directory.
 *
 *   4. D-85 PASS-BOX CONTAINER APPLICATIONS (opt-in, `--pass-applications`): the
 *      uploader makes one per uploaded script and never deletes one. Reported as
 *      active, apparently orphaned or unknown, and each active one as retired (only
 *      retired version scripts bind it) or kept, with the reason
 *      (tools/pass-applications.mjs says how each is decided). REPORT-ONLY BY
 *      DEFAULT: `--apply` alone deletes none and counts none. They are deleted only
 *      when `--reap-pass-applications <level>` is set too, and only up to that level:
 *      `orphaned` reaps the apparently orphaned ones (no script binds them), and
 *      `retired` reaps those and the retired ones. An unknown one is never reaped.
 *      Every namespace in the account is read, and a partial script list of ANY of
 *      them makes the reap refuse: an unread script may bind an application. On an
 *      account two control planes share, the other's namespace can be too large for
 *      the single-page list, so the reap refuses there, by design, until it pages.
 *
 * What it deliberately does NOT touch: tenant tombstones, archived primary
 * scopes and their DO storage, revoked tuples/entitlements — those are the
 * audit evidence the tombstone policy (K-21) exists to keep. They are REPORTED
 * (so a human can decide) but never deleted here.
 *
 * Auth + URL resolve like the substrat CLI (packages/cli/src/config.ts):
 *   URL:   --cp → SUBSTRAT_CP_URL → ~/.substrat/config.json
 *   auth:  SUBSTRAT_SERVICE_TOKEN → stored browser session → stored service token
 * The directory routes are staff-only, so run `substrat login` first.
 *
 * Usage:
 *   node tools/cleanup-orphans.mjs                 # dry run: report, delete nothing
 *   node tools/cleanup-orphans.mjs --apply         # actually delete
 *   --cp <url>            control-plane base URL (e.g. https://console.substrat.net)
 *   --namespace <name>    WfP dispatch namespace (default substrat-verticals)
 *   --skip-hostnames / --skip-forks / --skip-wfp   skip a phase
 *   --pass-applications   also report D-85 pass-box applications (needs CLOUDFLARE_API_TOKEN
 *                         with Containers Read and Workers Scripts Read)
 *   --reap-pass-applications <orphaned|retired>
 *                         the setting that lets `--apply` delete pass-box applications, up to
 *                         that level (implies --pass-applications; deleting needs Containers Edit).
 *                         Unset, they are reported and never deleted. `retired` is not safe against a
 *                         preview a person later binds to such a version by naming it: it uploads
 *                         nothing, and its passes fail at start until that script is uploaded again,
 *                         unless the control plane restores it on that bind (#4107), as one holding
 *                         the platform's Cloudflare credential does.
 *                         With the setting at either level, --apply also restores an application that is
 *                         missing while a live scope needs it, so a restore that failed is repaired on retry.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { orphanDispatchScripts } from './dispatch-scripts.mjs';
import {
  LIST_PAGE_SIZE,
  REAP_LEVELS,
  classifyPassApplications,
  deletePassApplications,
  readPassApplicationInventory,
  restorePassApplications,
  retiredPassApplications,
  wholeList,
} from './pass-applications.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const APPLY = flag('--apply');
// The setting that lets --apply delete pass-box applications (phase 4). Unset, it reports them only.
const REAP_PASSES = flag('--reap-pass-applications') ? opt('--reap-pass-applications') : null;
if (REAP_PASSES !== null && !REAP_LEVELS.includes(REAP_PASSES)) {
  console.error(`--reap-pass-applications takes one of ${REAP_LEVELS.join(', ')}; it was given '${REAP_PASSES ?? ''}'`);
  process.exit(1);
}

// -- control-plane client (the CLI's resolve order, config.ts) ---------------

function loadCliConfig() {
  try {
    return JSON.parse(readFileSync(join(homedir(), '.substrat', 'config.json'), 'utf8'));
  } catch {
    return {};
  }
}

const cfg = loadCliConfig();
// The stored CLI URL already ends in /api (push.ts appends routes directly);
// a bare origin passed via --cp does not. Normalize to the origin either way.
const cpUrl = (opt('--cp') ?? process.env.SUBSTRAT_CP_URL ?? cfg.controlPlaneUrl)
  ?.replace(/\/$/, '')
  .replace(/\/api$/, '');
if (!cpUrl) {
  console.error('no control-plane URL — pass --cp, set SUBSTRAT_CP_URL, or run `substrat login`');
  process.exit(1);
}
const authHeader = process.env.SUBSTRAT_SERVICE_TOKEN
  ? { 'x-service-token': process.env.SUBSTRAT_SERVICE_TOKEN }
  : cfg.bearerToken
    ? { authorization: `Bearer ${cfg.bearerToken}` }
    : cfg.serviceToken
      ? { 'x-service-token': cfg.serviceToken }
      : undefined;
if (!authHeader) {
  console.error('not authenticated — run `substrat login`, or set SUBSTRAT_SERVICE_TOKEN');
  process.exit(1);
}

async function cp(method, path) {
  const res = await fetch(`${cpUrl}/api${path}`, { method, headers: authHeader });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`${method} ${path} → ${res.status}: ${body.slice(0, 300)}`);
  }
  return res.status === 204 ? undefined : res.json();
}

/** Walk a paged list route to exhaustion — every list egress answers the
 *  `{ entries, nextCursor }` envelope (contracts pagination.ts) with a default
 *  page size, so a bare GET silently truncates the directory. */
async function cpAll(path) {
  const all = [];
  let cursor;
  for (;;) {
    const sep = path.includes('?') ? '&' : '?';
    const page = await cp('GET', `${path}${sep}limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    all.push(...page.entries);
    if (page.nextCursor === null || page.nextCursor === undefined) return all;
    cursor = page.nextCursor;
  }
}

// -- gather the directory ----------------------------------------------------

console.log(`${APPLY ? 'CLEANUP' : 'DRY RUN'} against ${cpUrl}\n`);

const [tenants, scopes, hostnames] = await Promise.all([
  cpAll('/tenants'),
  cpAll('/scopes'),
  cpAll('/hostnames'),
]);
const tenantById = new Map(tenants.map((t) => [t.id, t]));
const scopeById = new Map(scopes.map((s) => [s.id, s]));
console.log(`directory: ${tenants.length} tenants, ${scopes.length} scopes, ${hostnames.length} hostnames`);

const now = new Date().toISOString();

// -- phase 1: orphaned forks (reap first — the reap also removes their hostnames)

const orphanForks = (flag('--skip-forks') ? [] : scopes)
  .filter((s) => s.forkedFrom !== null)
  .map((s) => {
    const parent = scopeById.get(s.forkedFrom);
    const reason =
      tenantById.get(s.tenantId)?.status === 'deleting' ? 'tenant is deleting'
      : !parent ? 'parent scope is gone'
      : parent.status === 'archived' ? 'parent scope is archived'
      : s.expiresAt !== null && s.expiresAt <= now ? `expired ${s.expiresAt}`
      : null;
    return reason ? { scope: s, reason } : null;
  })
  .filter(Boolean);
const reapedScopeIds = new Set(orphanForks.map((f) => f.scope.id));

// -- phase 2: orphaned hostname rows ------------------------------------------

const orphanHostnames = (flag('--skip-hostnames') ? [] : hostnames)
  // rows the fork reap removes on its own are not double-counted here
  .filter((h) => !reapedScopeIds.has(h.scopeId))
  .map((h) => {
    const scope = scopeById.get(h.scopeId);
    const reason =
      !scope ? 'scope is gone'
      : scope.status === 'archived' ? 'scope is archived'
      : tenantById.get(h.tenantId)?.status === 'deleting' ? 'tenant is deleting'
      : null;
    return reason ? { row: h, reason } : null;
  })
  .filter(Boolean);

// -- phase 3: orphaned WfP dispatch scripts -----------------------------------

const cfToken = process.env.CLOUDFLARE_API_TOKEN ?? process.env.CF_API_TOKEN;
const cfAccount = process.env.CLOUDFLARE_ACCOUNT_ID ?? '8cbb7553a78d4d4bc4159906c77214a3';
const namespace = opt('--namespace') ?? 'substrat-verticals';
let orphanScripts = [];
/** The platform's own scripts in the namespace (scope stores, connectors): reported, never deleted. */
let platformScripts = [];
let wfpNote = '';
/** Each vertical's rows under `/verticals/:slug/<what>`, stamped with the vertical's slug. */
const perVertical = (verticals, what) =>
  Promise.all(verticals.map((v) => cpAll(`/verticals/${encodeURIComponent(v.slug)}/${what}`).then((rows) => rows.map((r) => ({ verticalSlug: v.slug, ...r })))));
/** Every vertical and every recorded version, read once for phases 3 and 4. */
let recorded;
const recordedVersions = async () => {
  if (!recorded) {
    const verticals = await cpAll('/verticals');
    recorded = { verticals, versions: (await perVertical(verticals, 'versions')).flat() };
  }
  return recorded;
};
if (flag('--skip-wfp')) {
  wfpNote = 'skipped (--skip-wfp)';
} else if (!cfToken) {
  wfpNote = 'skipped — set CLOUDFLARE_API_TOKEN to include dispatch scripts';
} else {
  const { verticals, versions } = await recordedVersions();
  // #4206: a script is an orphan only if NOTHING references it: versions, apps' and scopes'
  // serving scripts, and named environments' scripts (tools/dispatch-scripts.mjs).
  const environmentGaps = [];
  const environments = (await Promise.all(verticals.map(async (v) => {
    const res = await fetch(`${cpUrl}/api/verticals/${encodeURIComponent(v.slug)}/environments`, { headers: authHeader });
    if (res.ok) return res.json();
    // The route answers 409 only for an app with no owner tenant, which can have no named environment.
    if (res.status === 409) return [];
    environmentGaps.push(`${v.slug} (${res.status})`);
    return [];
  }))).flat();
  const cfBase = `https://api.cloudflare.com/client/v4/accounts/${cfAccount}/workers/dispatch/namespaces/${namespace}`;
  const cfHeaders = { authorization: `Bearer ${cfToken}` };
  const listed = await fetch(`${cfBase}/scripts?per_page=${LIST_PAGE_SIZE}`, { headers: cfHeaders });
  if (!listed.ok) {
    wfpNote = `skipped — CF list scripts failed (${listed.status})`;
  } else {
    const body = await listed.json();
    const rows = body.result ?? [];
    const names = rows.map((s) => s?.id ?? s?.script_name ?? s?.name).filter((n) => typeof n === 'string' && n);
    const judged = orphanDispatchScripts({
      listing: { scripts: names, complete: wholeList(body, rows.length) && names.length === rows.length },
      verticals, versions, scopes, environments, environmentGaps,
    });
    orphanScripts = judged.orphaned;
    platformScripts = judged.platform;
    wfpNote = [
      `${names.length} scripts in '${namespace}', ${judged.referenced} referenced by the directory`,
      judged.partial ? 'the script list may be partial, so orphans beyond it are not seen' : null,
      judged.refused ? `NONE deleted or counted: ${judged.refused}; ${judged.unreferenced.length} unreferenced as read` : null,
    ].filter(Boolean).join('; ');
  }
}

// -- phase 4: D-85 pass-box applications (report-only by default) -------------
// Read, classified and judged here, printed below. They reach the apply section only
// through `passReap`, which is empty unless --reap-pass-applications is set: with
// --apply alone nothing in this phase is counted in `total` or deleted.

let passApplications = null;
let passRetirement = null;
let passChannels = [];
let passChannelsGap;
let passNote = '';
if (!flag('--pass-applications') && REAP_PASSES === null) {
  passNote = 'not read (pass --pass-applications)';
} else if (!cfToken) {
  passNote = 'not read — set CLOUDFLARE_API_TOKEN to include them';
} else {
  passApplications = classifyPassApplications(
    await readPassApplicationInventory({ fetch, account: cfAccount, token: cfToken }),
  );
  const { verticals, versions } = await recordedVersions();
  // Only the retired judgement reads channels. A failed read retires nothing (`channelsGap`).
  try {
    passChannels = (await perVertical(verticals, 'channels')).flat();
  } catch (err) {
    passChannelsGap = err.message;
  }
  passRetirement = retiredPassApplications({ classified: passApplications, namespace, verticals, versions, channels: passChannels, channelsGap: passChannelsGap, scopes, now });
}
/** What --apply deletes in phase 4: nothing, unless the setting names a level. */
const passReap = !passApplications || REAP_PASSES === null
  ? []
  : [...passApplications.orphaned, ...(REAP_PASSES === 'retired' ? passRetirement.retired : [])];
/** #4107: what --apply restores in phase 4, under the same setting: an application missing while a live scope needs it. */
const passRestore = !passApplications || REAP_PASSES === null ? [] : passRetirement.restore;

// -- report -------------------------------------------------------------------

const list = (title, items, render) => {
  console.log(`\n${title}: ${items.length}`);
  for (const item of items) console.log(`  - ${render(item)}`);
};

list('orphaned forks (reap: storage + directory row + hostnames)', orphanForks,
  (f) => `${f.scope.id} (tenant ${f.scope.tenantId}, slug '${f.scope.slug}') — ${f.reason}`);
list('orphaned hostname rows (unbind)', orphanHostnames,
  (h) => `${h.row.hostname} [${h.row.status}] → scope ${h.row.scopeId} — ${h.reason}`);
console.log(`\norphaned dispatch scripts: ${orphanScripts.length}${wfpNote ? ` (${wfpNote})` : ''}`);
for (const name of orphanScripts) console.log(`  - ${name}`);
if (platformScripts.length) {
  list('report only — platform-owned dispatch scripts (kept: no directory row names them)', platformScripts,
    (s) => `${s.name} — ${s.reason}`);
}

if (!passApplications) {
  console.log(`\npass-box applications: ${passNote}`);
} else {
  const p = passApplications;
  const reaps = REAP_PASSES === null
    ? 'REPORT ONLY: none is deleted (set --reap-pass-applications to let --apply reap them)'
    : `--apply reaps the ${REAP_PASSES === 'retired' ? 'apparently orphaned and the retired' : 'apparently orphaned'} ones`;
  console.log(`\npass-box applications in account ${p.account} — ${reaps}:`);
  if (REAP_PASSES === 'retired') {
    console.log('  note: a preview a person later binds to a retired version by naming it uploads nothing. The control');
    console.log('  plane restores the application on that bind (#4107) when it holds the platform\'s Cloudflare');
    console.log('  credential; without it, its passes fail at start until that script is uploaded again.');
  }
  console.log(`  active (bound by a script): ${p.active.length}`);
  list('    retired (only retired version scripts bind it)', passRetirement.retired,
    (a) => `${a.name} — ${a.reason}`);
  console.log(`    kept: ${passRetirement.kept.length}`);
  for (const a of passRetirement.kept) console.log(`      - ${a.name} — ${a.reason}`);
  list('  apparently orphaned (no script binds its namespace; every inventory read to the end)', p.orphaned,
    (a) => `${a.name} (namespace ${a.namespaceId})`);
  list('  unknown (ownership not established)', p.unknown, (a) => `${a.name} — ${a.reason}`);
  list(`  missing while a live scope needs it (${REAP_PASSES === null ? 'reported only' : '--apply restores it'})`, passRetirement.restore,
    (a) => `${a.name} — ${a.reason}`);
  if (!p.complete) {
    console.log('  inventory incomplete, so nothing is reported as orphaned:');
    for (const gap of p.gaps) console.log(`    - ${gap}`);
  }
}

// Report-only: debris a human should look at, but that the tombstone policy
// (K-21) says a script must not delete on its own.
const deletingTenants = tenants.filter((t) => t.status === 'deleting');
const pinnedForks = scopes.filter(
  (s) => s.forkedFrom !== null && s.expiresAt === null && !reapedScopeIds.has(s.id),
);
if (deletingTenants.length) {
  list('report only — tenant tombstones (kept by design)', deletingTenants, (t) => {
    const live = scopes.filter((s) => s.tenantId === t.id && s.status !== 'archived').length;
    return `${t.id} '${t.slug}' — ${live} non-archived scope(s) remain`;
  });
}
if (pinnedForks.length) {
  list('report only — never-expiring forks (set an expiry or delete deliberately)', pinnedForks,
    (s) => `${s.id} (tenant ${s.tenantId}, slug '${s.slug}', forked ${s.forkedAt})`);
}

// -- apply --------------------------------------------------------------------

// Pass-box applications (phase 4) count only as far as --reap-pass-applications reaches (`passReap`).
const total = orphanForks.length + orphanHostnames.length + orphanScripts.length + passReap.length + passRestore.length;
if (total === 0) {
  console.log('\nnothing to clean up.');
  process.exit(0);
}
if (!APPLY) {
  console.log(`\ndry run — ${total} orphan(s) found; re-run with --apply to delete them.`);
  process.exit(0);
}

let failed = 0;
const attempt = async (label, fn) => {
  try {
    await fn();
    console.log(`  deleted ${label}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAILED ${label}: ${err.message}`);
  }
};

if (orphanForks.length) {
  console.log('\nreaping orphaned forks…');
  for (const { scope } of orphanForks) {
    await attempt(`fork ${scope.id}`, () =>
      cp('DELETE', `/tenants/${scope.tenantId}/scopes/${scope.id}`));
  }
}
if (orphanHostnames.length) {
  console.log('\nunbinding orphaned hostnames…');
  for (const { row } of orphanHostnames) {
    await attempt(`hostname ${row.hostname}`, () =>
      cp('DELETE', `/hostnames/${encodeURIComponent(row.hostname)}`));
  }
}
if (orphanScripts.length) {
  console.log(`\ndeleting orphaned dispatch scripts from '${namespace}'…`);
  for (const name of orphanScripts) {
    await attempt(`script ${name}`, async () => {
      const res = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${cfAccount}/workers/dispatch/namespaces/${namespace}/scripts/${encodeURIComponent(name)}?force=true`,
        { method: 'DELETE', headers: { authorization: `Bearer ${cfToken}` } },
      );
      if (!res.ok) throw new Error(`CF delete → ${res.status}: ${(await res.text()).slice(0, 200)}`);
    });
  }
}
if (passRestore.length) {
  // #4107: what an earlier run (or a bind's own restore) left undone: a failed read or write there is
  // repaired here, since the application is read as missing for as long as a live scope needs it.
  console.log('\nrestoring pass-box applications a live scope needs…');
  for (const r of await restorePassApplications({ fetch, account: cfAccount, token: cfToken, applications: passRestore })) {
    if (r.ok) console.log(`  restored pass-box application ${r.name}${r.held ? ' (already held)' : ''}`);
    else {
      failed += 1;
      console.error(`  FAILED to restore pass-box application ${r.name}: ${r.error}`);
    }
  }
}
if (passReap.length) {
  // Only with --reap-pass-applications set: `passReap` is empty otherwise.
  console.log(`\nreaping pass-box applications (--reap-pass-applications ${REAP_PASSES})…`);
  const deleted = [];
  for (const r of await deletePassApplications({ fetch, account: cfAccount, token: cfToken, applications: passReap })) {
    if (r.ok) {
      deleted.push(r.name);
      console.log(`  deleted pass-box application ${r.name}${r.gone ? ' (already gone)' : ''}`);
    } else {
      failed += 1;
      console.error(`  FAILED pass-box application ${r.name}: ${r.error}`);
    }
  }
  // #4107: a preview may have bound one of those versions while this ran. Its bind restores the
  // application only if it ran after the delete, so re-read the scopes now and restore every retired
  // one a scope took since: whichever of the two acts last leaves the application in place.
  const retiredDeleted = passRetirement.retired.filter((a) => deleted.includes(a.name));
  let rescopes = null;
  if (retiredDeleted.length > 0) {
    try {
      rescopes = await cpAll('/scopes');
    } catch (err) {
      failed += 1;
      console.error(`  FAILED to re-read the scopes, so no deleted application was checked for a scope that took it while this ran: ${err.message}`);
      console.error(`  deleted unchecked: ${retiredDeleted.map((a) => a.name).join(', ')}. A re-run with the same flags restores`);
      console.error('  any of them a live scope needs (read as missing), as a preview created again does.');
    }
  }
  if (rescopes) {
    const { verticals, versions } = await recordedVersions();
    const fresh = retiredPassApplications({
      classified: passApplications, namespace, verticals, versions, channels: passChannels, channelsGap: passChannelsGap,
      scopes: rescopes, now: new Date().toISOString(),
    });
    const stillRetired = new Set(fresh.retired.map((a) => a.name));
    const taken = retiredDeleted.filter((a) => !stillRetired.has(a.name));
    for (const r of await restorePassApplications({ fetch, account: cfAccount, token: cfToken, applications: taken })) {
      if (r.ok) console.log(`  restored pass-box application ${r.name}: a scope took its version while this ran`);
      else {
        failed += 1;
        console.error(`  FAILED to restore pass-box application ${r.name}, which a scope took while this ran: ${r.error}`);
      }
    }
  }
}

console.log(failed ? `\ndone with ${failed} failure(s) — re-run to retry (everything here is idempotent).`
                   : '\ndone.');
process.exit(failed ? 1 : 0);
