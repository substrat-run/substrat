/**
 * D-85 (#3752): which of the container applications the uploader made for a pass box are still bound
 * to a script, read from the account's own inventories, and which of them only retired version
 * scripts bind. Reading and judging is pure and makes GETs only. The one write is
 * {@link deletePassApplications}, which deletes exactly the applications it is handed:
 * `tools/cleanup-orphans.mjs` hands it some only when it runs with `--apply` AND
 * `--reap-pass-applications <level>`. Without that setting it reports, and `--apply` alone still
 * deletes no application and counts none.
 *
 * The uploader (`ensurePassBoxApplication`, packages/control-plane-api/src/wfp.ts) makes one
 * application per uploaded script, named `substrat-passes-<namespace id>` after the Durable Object
 * namespace of that script's `SUBSTRAT_PASSES` binding, and never deletes one. Version scripts are not
 * deleted either, so applications accumulate with versions.
 *
 * Ownership is decided by the namespace ID, never by the name. The prefix only selects which
 * applications to look at. An application is:
 *
 * - `active`: some script in one of the account's dispatch namespaces binds `SUBSTRAT_PASSES` to its
 *   exact namespace ID.
 * - `apparently-orphaned`: it carries the name the uploader gives its own namespace ID, it belongs to
 *   the account read, and EVERY inventory was read to the end with no failure (every application page,
 *   every dispatch namespace, every namespace's script list, every script's bindings), and no script
 *   binds that namespace ID.
 * - `unknown`: anything else. A partial page, a failed read, a binding with no namespace ID, a name
 *   that is not the one the uploader would give it, or another account's ID: none of these is ever
 *   reported as an absence.
 *
 * Bound is not the same as needed: version scripts are never deleted, so a version's archive script
 * keeps binding its application long after anything runs there. {@link retiredPassApplications} reads
 * the control plane's directory to tell which `active` applications only retired version scripts bind.
 * Whether either kind is ever deleted is the operator's setting, and its default is to report.
 */

/** The uploader's name prefix, `passBoxApplicationName` in packages/control-plane-api/src/wfp.ts. */
export const PASS_APPLICATION_PREFIX = 'substrat-passes-';
/** The pass box's binding, `PLATFORM_PASSES_BINDING` in packages/contracts/src/manifest.ts. */
export const PASSES_BINDING = 'SUBSTRAT_PASSES';

/** The page size the Containers API is read at (the uploader's own). */
export const APPLICATION_PAGE_SIZE = 100;
/** How many application pages are read before the inventory is called incomplete. */
export const APPLICATION_MAX_PAGES = 50;
/** The page size a single-shot list is asked for; a list this long or longer counts as incomplete. */
export const LIST_PAGE_SIZE = 1000;

/**
 * Pure. Classify every pass-box application in `inventory`.
 *
 * @param {object} inventory
 * @param {string} inventory.account the account the inventories were read from
 * @param {{ complete: boolean, gap?: string, entries: object[] }} inventory.applications
 * @param {{ complete: boolean, gap?: string, entries: string[] }} inventory.dispatchNamespaces
 * @param {Array<{ namespace: string, complete: boolean, gap?: string, scripts: string[] }>} inventory.scripts
 * @param {Array<{ namespace: string, script: string, ok: boolean, gap?: string, passesNamespaceId?: string | null }>} inventory.bindings
 */
export function classifyPassApplications(inventory) {
  const gaps = [];
  const note = (complete, gap, what) => {
    if (!complete) gaps.push(gap ?? `${what} was not read to the end`);
  };
  note(inventory.applications.complete, inventory.applications.gap, 'the application list');
  note(inventory.dispatchNamespaces.complete, inventory.dispatchNamespaces.gap, 'the dispatch namespace list');
  const read = new Set(inventory.scripts.map((s) => s.namespace));
  for (const ns of inventory.dispatchNamespaces.entries) {
    if (!read.has(ns)) gaps.push(`the scripts of dispatch namespace '${ns}' were not read`);
  }
  for (const s of inventory.scripts) note(s.complete, s.gap, `the script list of '${s.namespace}'`);
  const bound = new Set(inventory.bindings.map((b) => `${b.namespace}\u0000${b.script}`));
  for (const s of inventory.scripts) {
    for (const script of s.scripts) {
      if (!bound.has(`${s.namespace}\u0000${script}`)) gaps.push(`the bindings of '${s.namespace}/${script}' were not read`);
    }
  }

  const binders = new Map();
  for (const b of inventory.bindings) {
    if (!b.ok) {
      gaps.push(b.gap ?? `the bindings of '${b.namespace}/${b.script}' could not be read`);
      continue;
    }
    if (!b.passesNamespaceId) continue;
    const list = binders.get(b.passesNamespaceId) ?? [];
    list.push({ namespace: b.namespace, script: b.script });
    binders.set(b.passesNamespaceId, list);
  }

  const active = [];
  const orphaned = [];
  const unknown = [];
  for (const app of inventory.applications.entries) {
    if (typeof app?.name !== 'string' || !app.name.startsWith(PASS_APPLICATION_PREFIX)) continue;
    const namespaceId = app.durable_objects?.namespace_id;
    const row = { name: app.name, id: app.id ?? null, namespaceId: namespaceId ?? null };
    if (!namespaceId) {
      unknown.push({ ...row, reason: 'it names no Durable Object namespace' });
      continue;
    }
    const by = binders.get(namespaceId);
    if (by) {
      active.push({ ...row, boundBy: by });
      continue;
    }
    if (app.name !== `${PASS_APPLICATION_PREFIX}${namespaceId}`) {
      unknown.push({ ...row, reason: `its name is not the one the uploader gives namespace ${namespaceId}, so it may not be the platform's` });
    } else if (app.account_id && app.account_id !== inventory.account) {
      unknown.push({ ...row, reason: `it carries account ${app.account_id}, not the account read (${inventory.account})` });
    } else if (gaps.length > 0) {
      unknown.push({ ...row, reason: 'no script read binds its namespace, but the inventory is incomplete' });
    } else {
      orphaned.push({ ...row, reason: "no script in the account's dispatch namespaces binds its namespace" });
    }
  }
  // #4107: a namespace a script binds that no application names, read only from a whole inventory (an
  // incomplete one cannot tell absent from unread). What a delete left behind, which a later run can see
  // again, since the name is the uploader's own (`${PASS_APPLICATION_PREFIX}<namespace id>`).
  const missing = [];
  if (gaps.length === 0) {
    const assigned = new Set(inventory.applications.entries.map((a) => a?.durable_objects?.namespace_id).filter(Boolean));
    for (const [namespaceId, by] of binders) {
      if (!assigned.has(namespaceId)) missing.push({ name: `${PASS_APPLICATION_PREFIX}${namespaceId}`, id: null, namespaceId, boundBy: by });
    }
  }
  return { account: inventory.account, complete: gaps.length === 0, gaps, active, orphaned, unknown, missing };
}

/** True when a single-shot Cloudflare list answer is provably the whole list. */
export function wholeList(body, n) {
  const info = body?.result_info;
  if (info?.total_pages != null && info.total_pages > 1) return false;
  if (info?.total_count != null && info.total_count > n) return false;
  return n < LIST_PAGE_SIZE;
}

/**
 * Read the inventories `classifyPassApplications` takes, with GETs only. `fetch` is passed in, so a
 * test hands a synthetic one; the tool hands the real one. A read that fails is recorded as a gap,
 * never thrown and never treated as an empty answer.
 */
export async function readPassApplicationInventory({ fetch, account, token, concurrency = 8 }) {
  const base = `https://api.cloudflare.com/client/v4/accounts/${account}`;
  const get = async (path) => {
    try {
      const res = await fetch(`${base}${path}`, { method: 'GET', headers: { authorization: `Bearer ${token}` } });
      if (!res.ok) return { ok: false, gap: `GET ${path} answered ${res.status}` };
      const body = await res.json();
      if (body?.success === false || !Array.isArray(body?.result)) return { ok: false, gap: `GET ${path} answered no result list` };
      return { ok: true, body };
    } catch (err) {
      return { ok: false, gap: `GET ${path} failed: ${err?.message ?? err}` };
    }
  };

  const applications = { complete: false, entries: [] };
  for (let page = 1; page <= APPLICATION_MAX_PAGES; page += 1) {
    const r = await get(`/containers/applications?page=${page}&per_page=${APPLICATION_PAGE_SIZE}`);
    if (!r.ok) {
      applications.gap = r.gap;
      break;
    }
    applications.entries.push(...r.body.result);
    const pages = r.body.result_info?.total_pages;
    if (pages != null ? page >= pages : r.body.result.length < APPLICATION_PAGE_SIZE) {
      applications.complete = true;
      break;
    }
  }
  if (!applications.complete && !applications.gap) {
    applications.gap = `the application list was still going after ${APPLICATION_MAX_PAGES} pages`;
  }

  const dispatchNamespaces = { complete: false, entries: [] };
  const listed = await get(`/workers/dispatch/namespaces?per_page=${LIST_PAGE_SIZE}`);
  if (!listed.ok) {
    dispatchNamespaces.gap = listed.gap;
  } else {
    const names = listed.body.result.map((n) => n?.namespace_name);
    dispatchNamespaces.entries = names.filter((n) => typeof n === 'string' && n);
    dispatchNamespaces.complete = wholeList(listed.body, names.length) && dispatchNamespaces.entries.length === names.length;
    if (!dispatchNamespaces.complete) dispatchNamespaces.gap = 'the dispatch namespace list is partial or names an entry without a name';
  }

  const scripts = [];
  for (const namespace of dispatchNamespaces.entries) {
    const r = await get(`/workers/dispatch/namespaces/${encodeURIComponent(namespace)}/scripts?per_page=${LIST_PAGE_SIZE}`);
    if (!r.ok) {
      scripts.push({ namespace, complete: false, gap: r.gap, scripts: [] });
      continue;
    }
    const names = r.body.result.map((s) => s?.id ?? s?.script_name);
    const named = names.filter((n) => typeof n === 'string' && n);
    const complete = wholeList(r.body, names.length) && named.length === names.length;
    scripts.push({ namespace, complete, gap: complete ? undefined : `the script list of '${namespace}' is partial or names a script without a name`, scripts: named });
  }

  const work = scripts.flatMap((s) => s.scripts.map((script) => ({ namespace: s.namespace, script })));
  const bindings = [];
  let next = 0;
  const worker = async () => {
    while (next < work.length) {
      const { namespace, script } = work[next++];
      const path = `/workers/dispatch/namespaces/${encodeURIComponent(namespace)}/scripts/${encodeURIComponent(script)}/bindings`;
      const r = await get(path);
      if (!r.ok) {
        bindings.push({ namespace, script, ok: false, gap: r.gap });
        continue;
      }
      const passes = r.body.result.filter((b) => b?.name === PASSES_BINDING);
      if (passes.length === 0) {
        bindings.push({ namespace, script, ok: true, passesNamespaceId: null });
      } else if (passes.length === 1 && typeof passes[0].namespace_id === 'string' && passes[0].namespace_id) {
        bindings.push({ namespace, script, ok: true, passesNamespaceId: passes[0].namespace_id });
      } else {
        bindings.push({ namespace, script, ok: false, gap: `'${namespace}/${script}' binds ${PASSES_BINDING} without one namespace ID` });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, work.length)) }, worker));

  return { account, applications, dispatchNamespaces, scripts, bindings };
}

/**
 * How long a version stays exempt from being judged retired after it is recorded. A push records its
 * version after the upload and binds its preview scope after that, so a version younger than this may
 * be on its way to a scope the directory does not show yet. A week is far past any push.
 */
export const RETIRED_MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How many of a vertical's newest versions the studio's Run may reuse: `BUILT_VERSION_WINDOW` in
 * packages/control-plane-api/src/built-version.ts, which this tool cannot import without a build.
 * pass-applications.test.mjs reads that file and fails when the two differ.
 */
export const BUILT_VERSION_WINDOW = 10;

/** What `--reap-pass-applications` may name: what an `--apply` run may delete, beyond reporting. */
export const REAP_LEVELS = /** @type {const} */ (['orphaned', 'retired']);

/**
 * Pure. Which of `classified.active` only retired version scripts bind, read against the control
 * plane's directory. Nothing is retired unless `classified` is complete: with a script list or a
 * script's bindings unread, a live script may bind an application the read shows bound only by a
 * retired one. An application is RETIRED when it has a binder and every script binding it:
 *
 * - is in `namespace`, the dispatch namespace this directory deploys to (another namespace's scripts
 *   are another control plane's, which this directory does not describe);
 * - is the archive script (`deploymentRef`) of a recorded version, and of no vertical's serving
 *   script or earlier major (those are served in place, and every promote re-uploads them);
 * - belongs to versions all recorded at least `minAgeMs` before `now`;
 * - belongs to no version the studio's Run may reuse (`versionBuiltFrom`): Run binds a preview to an
 *   existing version's own archive script and uploads nothing, so a reused version whose application
 *   was deleted fails every pass at start until the next release. Those are prod's channel
 *   `versionId` and `servingVersionId`, the vertical's `servingVersionId` and each earlier major's
 *   `versionId`, and the newest `BUILT_VERSION_WINDOW` versions of each vertical (by id, as Run reads
 *   them, and by recording time);
 * - and serves no scope: no scope in any status but `reaped` names it as its `servingRef`, and none
 *   without a `servingRef` (per-version dispatch, where the bound version's own script holds the
 *   data) is bound to one of those versions. Archived and suspended scopes keep their data, so they
 *   count.
 *
 * A pass runs in the script its scope lives in, so a script no scope lives in starts no pass. Anything
 * else is KEPT, with the reason. What this does not see:
 *
 * - a copy of a moved scope's data still on the old script (the copy ledger), whose alarm could still
 *   try a pass. Such a pass would fail at start once the application is gone, which is the moved
 *   scope's leftover, never the live scope's.
 * - a preview a person later binds to a retired version by naming it (`POST /verticals/:slug/previews`
 *   with its `versionId`), which uploads nothing. A control plane holding the platform's Cloudflare
 *   credential restores the application on that bind, after it binds its scope (#4107), and the cleanup re-reads
 *   the scopes after it deletes and restores any application a scope took meanwhile
 *   (`restorePassApplications`), so whichever acts last leaves it in place. Without that credential, the
 *   preview's passes fail at start until that script is uploaded again. Either way `retired` stays a
 *   level of its own, which only the operator sets.
 *
 * @param {object} input
 * @param {{ complete: boolean, active: Array<{ name: string, id: string | null, namespaceId: string | null, boundBy: Array<{ namespace: string, script: string }> }> }} input.classified
 * @param {string} input.namespace
 * @param {Array<{ slug: string, servingRef?: string | null, servingVersionId?: string | null, earlierMajors?: Array<{ ref?: string | null, versionId?: string | null }> }>} input.verticals
 * @param {Array<{ id: string, verticalSlug?: string, deploymentRef: string | null, createdAt: string }>} input.versions
 * @param {Array<{ verticalSlug: string, channel: string, versionId?: string | null, servingVersionId?: string | null }>} [input.channels]
 * @param {string} [input.channelsGap] why the channels could not be read; set, nothing is retired
 * @param {Array<{ id: string, status: string, servingRef?: string | null, verticalVersionId?: string | null }>} input.scopes
 * @param {string | number | Date} input.now
 * @param {number} [input.minAgeMs]
 */
export function retiredPassApplications({ classified, namespace, verticals, versions, channels = [], channelsGap, scopes, now, minAgeMs = RETIRED_MIN_AGE_MS }) {
  const at = new Date(now).getTime();
  const served = new Set();
  /** Each version the studio's Run may reuse, and why (`versionBuiltFrom`). */
  const reusable = new Map();
  const reuse = (id, why) => {
    if (id && !reusable.has(id)) reusable.set(id, why);
  };
  for (const v of verticals) {
    if (v.servingRef) served.add(v.servingRef);
    reuse(v.servingVersionId, `${v.slug}'s serving version`);
    for (const m of v.earlierMajors ?? []) {
      if (m?.ref) served.add(m.ref);
      reuse(m?.versionId, `an earlier major's version of ${v.slug}`);
    }
  }
  for (const ch of channels) {
    if (ch.channel !== 'prod') continue;
    reuse(ch.versionId, `the version ${ch.verticalSlug}'s prod channel names`);
    reuse(ch.servingVersionId, `the version ${ch.verticalSlug}'s prod channel serves`);
  }
  const bySlug = new Map();
  for (const v of versions) {
    const list = bySlug.get(v.verticalSlug) ?? [];
    list.push(v);
    bySlug.set(v.verticalSlug, list);
  }
  // Run's window is the newest by id (`listVersions` pages by id), and an id is not always minted at
  // the time the version was recorded; the newest by recording time are kept too, as the safe side.
  const desc = (key) => (a, b) => (a[key] === b[key] ? (a.id < b.id ? 1 : -1) : a[key] < b[key] ? 1 : -1);
  for (const [slug, list] of bySlug) {
    for (const key of ['id', 'createdAt']) {
      for (const v of [...list].sort(desc(key)).slice(0, BUILT_VERSION_WINDOW)) {
        reuse(v.id, `one of ${slug ?? 'its vertical'}'s newest ${BUILT_VERSION_WINDOW} versions by ${key === 'id' ? 'id' : 'recording time'}`);
      }
    }
  }
  const versionsByRef = new Map();
  for (const v of versions) {
    if (!v.deploymentRef) continue;
    const list = versionsByRef.get(v.deploymentRef) ?? [];
    list.push(v);
    versionsByRef.set(v.deploymentRef, list);
  }
  const live = scopes.filter((s) => s.status !== 'reaped');
  const onScript = new Map();
  const onVersion = new Map();
  for (const s of live) {
    if (s.servingRef) {
      if (!onScript.has(s.servingRef)) onScript.set(s.servingRef, s);
    } else if (s.verticalVersionId && !onVersion.has(s.verticalVersionId)) {
      onVersion.set(s.verticalVersionId, s);
    }
  }

  /** Why a live scope needs `script`'s application: it is served from it, or runs one of its versions. */
  const scopeOn = (script) => {
    const scope = onScript.get(script);
    if (scope) return `the scope ${scope.id} (${scope.status}) is served from it`;
    for (const v of versionsByRef.get(script) ?? []) {
      const bound = onVersion.get(v.id);
      if (bound) return `the scope ${bound.id} (${bound.status}) runs its version ${v.id} on per-version dispatch`;
    }
    return null;
  };

  /** Why `binder` keeps its application, or null when it is a retired version script. */
  const keeps = ({ namespace: ns, script }) => {
    if (ns !== namespace) return `'${ns}/${script}' binds it, and '${ns}' is not the dispatch namespace this directory describes ('${namespace}')`;
    if (served.has(script)) return `'${script}' binds it, and it is a serving script`;
    const recorded = versionsByRef.get(script);
    if (!recorded) return `'${script}' binds it, and it is no recorded version's archive script`;
    for (const v of recorded) {
      const recordedAt = new Date(v.createdAt).getTime();
      if (Number.isNaN(recordedAt)) return `'${script}' binds it, and its version ${v.id} carries no time it was recorded`;
      if (!(at - recordedAt >= minAgeMs)) return `'${script}' binds it, and its version ${v.id} was recorded less than ${Math.round(minAgeMs / 3_600_000)} h ago`;
    }
    for (const v of recorded) {
      const why = reusable.get(v.id);
      if (why) return `'${script}' binds it, and its version ${v.id} is ${why}, which the studio's Run may bind a preview to`;
    }
    const scope = scopeOn(script);
    return scope ? `'${script}' binds it, and ${scope}` : null;
  };

  const retired = [];
  const kept = [];
  for (const a of classified.active) {
    if (!classified.complete) {
      kept.push({ ...a, reason: 'the inventory is incomplete, so not every script that may bind it was read' });
      continue;
    }
    if (channelsGap !== undefined) {
      kept.push({ ...a, reason: `the verticals' channels were not read (${channelsGap}), so the versions the studio's Run may reuse are not known` });
      continue;
    }
    const reason = a.boundBy.length === 0 ? 'no script binds it' : a.boundBy.map(keeps).find((r) => r !== null);
    if (reason) kept.push({ ...a, reason });
    else retired.push({ ...a, reason: `only retired version scripts bind it (${a.boundBy.map((b) => b.script).join(', ')})` });
  }
  // #4107: an application gone while a live scope still needs it, which is what a delete leaves when a
  // preview bound its version meanwhile and neither the bind's restore nor the cleanup's own re-read
  // put it back (a failed read or write). Restored by any later run, so a retry repairs it.
  const restore = [];
  for (const m of classified.missing ?? []) {
    const reason = m.boundBy.filter((b) => b.namespace === namespace).map((b) => {
      const scope = scopeOn(b.script);
      return scope ? `'${b.script}' binds its namespace, and ${scope}` : null;
    }).find((r) => r !== null);
    if (reason) restore.push({ ...m, reason });
  }
  return { retired, kept, restore };
}

/**
 * Delete each application in `applications` through the Containers API, one at a time, and report
 * each. The only write in this module, and it deletes exactly what it is handed: deciding which is
 * {@link classifyPassApplications}' and {@link retiredPassApplications}' (and the operator's setting).
 * An application already gone (404) counts as deleted. Deleting one removes the container assignment
 * of its Durable Object namespace: the script and its storage stay, and a pass that would start there
 * later fails at start until an upload of that script assigns an application again.
 */
export async function deletePassApplications({ fetch, account, token, applications }) {
  const base = `https://api.cloudflare.com/client/v4/accounts/${account}`;
  const results = [];
  for (const a of applications) {
    if (!a.id) {
      results.push({ name: a.name, id: null, ok: false, error: 'it carries no application id' });
      continue;
    }
    try {
      const res = await fetch(`${base}/containers/applications/${encodeURIComponent(a.id)}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
      if (res.ok || res.status === 404) results.push({ name: a.name, id: a.id, ok: true, ...(res.status === 404 ? { gone: true } : {}) });
      else results.push({ name: a.name, id: a.id, ok: false, error: `DELETE answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}` });
    } catch (err) {
      results.push({ name: a.name, id: a.id, ok: false, error: `DELETE failed: ${err?.message ?? err}` });
    }
  }
  return results;
}

/** The application holding `name` after a 409, paged through: ours only if it is assigned to `namespaceId`. */
async function heldFor({ fetch, base, token, name, namespaceId }) {
  for (let page = 1; page <= APPLICATION_MAX_PAGES; page += 1) {
    const res = await fetch(`${base}/containers/applications?page=${page}&per_page=${APPLICATION_PAGE_SIZE}`, { headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) return { ok: false, error: `POST answered 409, and listing the applications to see who holds the name answered ${res.status}` };
    const apps = (await res.json())?.result ?? [];
    const held = apps.find((x) => x?.name === name);
    if (held) {
      const ns = held.durable_objects?.namespace_id;
      return ns === namespaceId
        ? { ok: true, held: true }
        : { ok: false, error: `the name is held by an application assigned to ${ns ? `namespace ${ns}` : 'no namespace'}, not ${namespaceId}` };
    }
    if (apps.length < APPLICATION_PAGE_SIZE) break;
  }
  return { ok: false, error: 'POST answered 409, and no application of that name was found' };
}

/**
 * #4107: make each application handed again, for its namespace, as the uploader makes it
 * (`ensurePassBoxApplication`, `packages/control-plane-api/src/wfp.ts`): the same name and the same
 * body. A 409 is success only when the application holding the name is assigned to the namespace asked
 * for (a preview bind's own restore made it), as the uploader's `assignPassBoxApplication` judges it;
 * one assigned elsewhere, or none found, is a failure, since the scope still cannot start a pass. Run by the
 * cleanup after it deleted retired applications, for those a scope took while it ran, and on any run
 * for an application that is missing while a live scope needs it (`retiredPassApplications`' `restore`).
 */
export async function restorePassApplications({ fetch, account, token, applications }) {
  const base = `https://api.cloudflare.com/client/v4/accounts/${account}`;
  const results = [];
  for (const a of applications) {
    if (!a.namespaceId) {
      results.push({ name: a.name, ok: false, error: 'it names no Durable Object namespace' });
      continue;
    }
    try {
      const res = await fetch(`${base}/containers/applications`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name: a.name, scheduling_policy: 'durable_object', durable_objects: { namespace_id: a.namespaceId } }),
      });
      if (res.ok) results.push({ name: a.name, ok: true });
      else if (res.status === 409) results.push({ name: a.name, ...(await heldFor({ fetch, base, token, name: a.name, namespaceId: a.namespaceId })) });
      else results.push({ name: a.name, ok: false, error: `POST answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}` });
    } catch (err) {
      results.push({ name: a.name, ok: false, error: `POST failed: ${err?.message ?? err}` });
    }
  }
  return results;
}
