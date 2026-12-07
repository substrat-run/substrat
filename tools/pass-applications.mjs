/**
 * D-85 (#3752): which of the container applications the uploader made for a pass box are still bound
 * to a script, read from the account's own inventories. REPORT ONLY. Nothing here deletes, and
 * `tools/cleanup-orphans.mjs` keeps every application it reports out of `--apply` and out of its
 * deletion count, whatever this module concludes.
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
 * Two things this does NOT decide, and both are owner decisions: when a version's pass is RETIRED
 * (D-85 keeps a bumped definition's pass until no run of that version is live, so a script still
 * bound is not proof its application is needed, and an unbound one is not proof of the opposite in a
 * mixed deploy), and whether anything is ever REAPED.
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
  return { account: inventory.account, complete: gaps.length === 0, gaps, active, orphaned, unknown };
}

/** True when a single-shot Cloudflare list answer is provably the whole list. */
function wholeList(body, n) {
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
