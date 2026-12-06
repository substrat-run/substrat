/**
 * K-72's peer row, the TEST leg (#3707): the rules `scripts/peer-test-preflight.mjs` judges its reads
 * by. Pure: it takes what the reads answered and returns items, facts and the owner's steps, so a
 * test can hold every branch without a control plane.
 *
 * What it judges is the PRECONDITIONS of a peer-call window under `PEER_READ_MODEL=compare`, not the
 * call itself:
 *
 * - the publisher is live in the environment (the directory publishes to its routing namespace);
 * - the tenant is active, and each app of the pair has exactly one live primary install in it,
 *   pinned nowhere (K-36: a pinned scope's peer answer is never published);
 * - the version each install's script runs (the vertical's serving version, or the bound one when it
 *   is dispatched per version) declares the call to the other (`substrat.calls`) under a spelling
 *   that reaches it, and has a script to dispatch;
 * - whether any router has asked for a peer answer yet (published peer answers).
 *
 * Whether a call RESOLVES is the directory's own rule (`readPeerCallTarget`), and it is not copied
 * here: the window itself answers it, every comparison carrying the directory's decision. The
 * router's switch is a secret, which cannot be read back, so it is always the owner's step.
 */

/**
 * Each environment's Cloudflare names, as the wrangler configs spell them. Production is the
 * TOP-LEVEL config (`substrat-router`, `substrat-control-plane`, no `--env`); test is `env.test`.
 * `kvVar` is the variable `tools/wrangler-config.mjs` resolves the routing namespace's id from.
 */
export const WORKERS = {
  prod: { router: 'substrat-router', controlPlane: 'substrat-control-plane', envFlag: '', kvVar: 'CF_KV_ROUTES_ID' },
  test: { router: 'substrat-router-test', controlPlane: 'substrat-control-plane-test', envFlag: ' --env test', kvVar: 'CF_KV_ROUTES_ID_TEST' },
};

/** The bare slug of an app id (`team/todo` → `todo`). */
export const bareOf = (app) => (app.includes('/') ? app.slice(app.indexOf('/') + 1) : app);

/**
 * The registered names a declared peer name reaches in a tenant, as the kernel's
 * `peerVerticalSpellings` rules: a bare name reaches itself and this tenant's pinned spelling; a
 * pinned name reaches only itself.
 */
const spellingsOf = (declared, tenantSlug) =>
  declared === '' ? [] : tenantSlug && !declared.includes('/') ? [declared, `${tenantSlug}/${declared}`] : [declared];

/** A version's declared calls reach the install registered as `registered`. */
const declares = (calls, registered, tenantSlug) =>
  Array.isArray(calls) && calls.some((d) => typeof d === 'string' && spellingsOf(d, tenantSlug).includes(registered));

/** A scope pins storage (K-36): `global` pins nothing. */
const pinned = (jurisdiction) => jurisdiction != null && jurisdiction !== 'global';

/** Live and primary, as the peer resolver requires: active, not a fork, not a preview. */
export const livePrimary = (s) => s.status === 'active' && !s.forkedFrom && s.kind !== 'preview';

/**
 * The name `app`'s versions are registered under in this tenant: its LIVE PRIMARY install's spelling
 * (bare, or pinned to the tenant), never an archived or forked scope's; the bare name when it has none.
 */
export const registeredNameOf = (scopes, app, tenantSlug) =>
  scopes?.find((s) => livePrimary(s) && (s.vertical === app || (tenantSlug && s.vertical === `${tenantSlug}/${app}`)))?.vertical ?? app;

/**
 * @param {{
 *   env: string, cpUrl: string, tenantId: string,
 *   apps: [string, string],
 *   tenant?: { id: string, slug?: string, status?: string } | null,
 *   status?: { enabled: boolean, outbox?: number, published?: number, routable?: number, refused?: number,
 *              pinned?: number, verticals?: number, peerCalls?: number },
 *   scopes?: Array<{ id: string, vertical: string | null, status: string, kind: string, forkedFrom: string | null,
 *                    jurisdiction?: string | null, verticalVersionId: string | null, servingRef?: string | null }>,
 *   hostnames?: Array<{ hostname: string, scopeId: string, status: string, region?: string | null }>,
 *   versions?: Record<string, Array<{ id: string, calls?: string[] | null, deploymentRef: string | null, admission?: string }> | undefined>,
 *   verticals?: Record<string, { servingVersionId?: string | null, earlierMajors?: Array<{ ref: string, versionId: string }> } | null | undefined>,
 * }} input
 */
export function judgePeerTestPreflight(input) {
  const items = [];
  const steps = [];
  const w = WORKERS[input.env];
  if (!w) throw new Error(`no worker names for environment '${input.env}': expected ${Object.keys(WORKERS).join(' or ')}`);
  const facts = { env: input.env, tenantId: input.tenantId, apps: input.apps, installs: {} };
  const item = (id, state, says) => items.push({ id, state, says });
  const owe = (id, says) => steps.push({ who: 'owner', id, says });
  const [a, b] = input.apps;

  // -- the publisher ------------------------------------------------------------------------------
  const s = input.status;
  if (!s) {
    item('publisher', 'unread', 'the read model status was not read');
  } else if (!s.enabled) {
    item('publisher', 'owed', `the ${input.env} control plane runs with no routing namespace bound, so its directory publishes nothing`);
    owe('publisher', `redeploy the ${input.env} control plane from main (its config binds ROUTES to ${w.kvVar}), then run this again`);
  } else {
    facts.publisher = {
      published: s.published ?? 0, outbox: s.outbox ?? 0, routable: s.routable ?? 0, refused: s.refused ?? 0,
      pinned: s.pinned ?? 0, verticals: s.verticals ?? 0, peerCalls: s.peerCalls ?? 0,
    };
    const p = facts.publisher;
    const owedEntries = p.routable + p.refused + p.verticals;
    if (owedEntries > 0 && p.published === 0) {
      item('publisher', 'owed', `on, but it has published nothing of ${owedEntries} entr${owedEntries === 1 ? 'y' : 'ies'} (outbox ${p.outbox})`);
      owe('publisher', `read why: \`wrangler tail ${w.controlPlane} --search "route read model"\` while a request reaches the control plane (a failed namespace check or publish is logged there and retried from the alarm)`);
    } else if (p.outbox > 0) {
      item('publisher', 'met', `on, ${p.published} published, ${p.outbox} still queued (run again to see it drain)`);
    } else if (owedEntries === 0) {
      item('publisher', 'met', 'on, and nothing to publish yet: no active hostname and no served app, so the namespace holds only its ledger marker');
    } else {
      item('publisher', 'met', `on, ${p.published} published, nothing queued`);
    }
  }

  // -- the tenant -----------------------------------------------------------------------------------
  if (input.tenant === undefined) {
    item('tenant', 'unread', 'the tenant was not read');
  } else if (input.tenant === null) {
    item('tenant', 'owed', `no tenant ${input.tenantId}`);
    owe('tenant', `pick the team both apps are installed in and pass its tenant id or slug as --tenant`);
  } else if (input.tenant.status !== 'active') {
    item('tenant', 'owed', `the tenant is ${input.tenant.status}: a peer call from a scope in it is refused`);
    owe('tenant', 'use an active tenant, or restore this one');
  } else {
    item('tenant', 'met', `active${input.tenant.slug ? ` (${input.tenant.slug})` : ''}`);
  }

  // -- each app's install ---------------------------------------------------------------------------
  const installOf = {};
  for (const [app, other] of [[a, b], [b, a]]) {
    if (!input.scopes) {
      item(`${app}: install`, 'unread', 'the tenant’s scopes were not read');
      continue;
    }
    // The router's two spellings of a declared name (`peerVerticalSpellings`): bare, or pinned to this tenant.
    const spellings = [app, ...(input.tenant?.slug ? [`${input.tenant.slug}/${app}`] : [])];
    const mine = input.scopes.filter((sc) => sc.vertical !== null && spellings.includes(sc.vertical));
    const live = mine.filter(livePrimary);
    facts.installs[app] = live.map((sc) => sc.id);
    if (live.length === 0) {
      const other = mine.length ? ` (${mine.length} other scope(s) of it: ${[...new Set(mine.map((sc) => sc.status))].join(', ')})` : '';
      item(`${app}: install`, 'owed', `no live primary install in the tenant${other}`);
      owe(`${app}: install`, `push ${bareOf(app)} to ${input.env} if it is not there (\`substrat login --cp ${input.cpUrl}/api\`, then \`cd demos/${bareOf(app)} && substrat push --promote prod\`), and install it in this tenant's team from the ${input.env} dashboard`);
      continue;
    }
    if (live.length > 1) {
      item(`${app}: install`, 'owed', `${live.length} live primary installs: ${bareOf(other)}'s call to it is ambiguous and refused unless bound`);
      owe(`${app}: install`, `archive all but one install of ${app} in this tenant (the window wants one answer per call)`);
      continue;
    }
    const sc = live[0];
    installOf[app] = sc;
    const hosts = (input.hostnames ?? []).filter((h) => h.scopeId === sc.id && h.status === 'active');
    const regional = hosts.filter((h) => h.region != null);
    if (pinned(sc.jurisdiction ?? null)) {
      item(`${app}: install`, 'owed', `${sc.id} is pinned to '${sc.jurisdiction}': its peer answers are never published (K-36)`);
      owe(`${app}: install`, `install ${app} again with no residency pin, and archive this one`);
    } else if (regional.length > 0) {
      item(`${app}: install`, 'owed', `${sc.id} holds a region-pinned hostname (${regional.map((h) => h.hostname).join(', ')}): its peer answers are never published (K-36)`);
      owe(`${app}: install`, `serve ${app} from a hostname with no region for this window`);
    } else if (!input.hostnames) {
      item(`${app}: install`, 'unread', `${sc.id} is live and unpinned, but the tenant’s hostnames were not read: whether anything reaches it is unknown`);
    } else if (hosts.length === 0) {
      item(`${app}: install`, 'owed', `${sc.id} is live and unpinned, but has no active hostname: nothing reaches it to make a call`);
      owe(`${app}: install`, `give ${app}'s install an active hostname from the ${input.env} dashboard`);
    } else {
      item(`${app}: install`, 'met', `${sc.id}, live, primary, unpinned${hosts.length ? `, at ${hosts.map((h) => h.hostname).join(', ')}` : ''}`);
      facts.installs[app] = { scopeId: sc.id, hostnames: hosts.map((h) => h.hostname) };
    }
  }

  // -- each install's declared call -----------------------------------------------------------------
  // The calls the router checks are the ones the install's SCRIPT declares: with a serving pointer, the
  // version the vertical serves (or the earlier major's the pointer names, K-65); without one, the
  // bound version, dispatched per version (`readPeerCallTarget`'s `calls_json`).
  const slug = input.tenant?.slug ?? null;
  for (const [app, other] of [[a, b], [b, a]]) {
    const sc = installOf[app];
    if (!sc) continue;
    const versions = input.versions?.[app];
    if (!versions) {
      item(`${app}: declares`, 'unread', `${app}'s versions were not read`);
      continue;
    }
    let runs = sc.verticalVersionId;
    if (sc.servingRef) {
      const vertical = input.verticals?.[app];
      if (vertical === undefined) {
        item(`${app}: declares`, 'unread', `${app} was not read, so the version its serving script runs is unknown`);
        continue;
      }
      runs = (vertical?.earlierMajors ?? []).find((m) => m.ref === sc.servingRef)?.versionId ?? vertical?.servingVersionId ?? null;
    }
    const v = versions.find((x) => x.id === runs);
    // The other install's registered name, or the bare one while it has none.
    const target = installOf[other]?.vertical ?? other;
    if (!v) {
      item(`${app}: declares`, 'owed', sc.servingRef
        ? `its serving script runs ${runs ?? 'no version'}, which ${app}'s versions do not list`
        : `the install is bound to ${runs ?? 'no version'}, which ${app}'s versions do not list`);
      owe(`${app}: declares`, sc.servingRef ? `promote a pushed version of ${app}` : `bind the install to a pushed version of ${app}`);
    } else if (!declares(v.calls, target, slug)) {
      item(`${app}: declares`, 'owed', `its version ${v.id} declares calls ${JSON.stringify(v.calls ?? null)}, none of which reaches ${target}: the router refuses the call before any read`);
      owe(`${app}: declares`, `push ${app} from demos/${bareOf(app)} (its package.json declares \`calls: ["${bareOf(other)}"]\`) and promote it`);
    } else if (!v.deploymentRef && !sc.servingRef) {
      item(`${app}: declares`, 'owed', `its version ${v.id} has no script to dispatch`);
      owe(`${app}: declares`, `push ${app} again so the version is uploaded, and promote it`);
    } else {
      item(`${app}: declares`, 'met', `version ${v.id}${sc.servingRef ? ', which its serving script runs,' : ''} declares the call to ${target}`);
    }
  }

  // -- has any router asked -------------------------------------------------------------------------
  if (facts.publisher) {
    item('peer answers', 'met', facts.publisher.peerCalls > 0
      ? `${facts.publisher.peerCalls} published: a router has run compare or on in ${input.env}`
      : 'none published yet: no router has asked under compare or on (expected before the switch)');
  }

  const owed = items.some((i) => i.state === 'owed');
  const unread = items.some((i) => i.state === 'unread');
  const outcome = owed ? 'owed' : unread ? 'unread' : 'ready';
  return { outcome, items, steps: [...steps, ...windowSteps(input, facts)], facts };
}

/** The steps of the window itself, all the owner's: always printed, since the switch cannot be read. */
function windowSteps(input, facts) {
  const w = WORKERS[input.env];
  const [a, b] = input.apps;
  const hostOf = (app) => facts.installs[app]?.hostnames?.[0] ?? `<${bareOf(app)} hostname>`;
  return [
    { who: 'owner', id: 'switch', says: `on the ${input.env} router (${w.router}): \`cd apps/router && wrangler secret put PEER_READ_MODEL${w.envFlag}\`, value \`compare\` (the directory still serves every call)` },
    {
      who: 'owner',
      id: 'collect',
      says:
        `\`wrangler tail ${w.router} --format json > peer.ndjson\` for the window, unfiltered: the peer lines are logged ` +
        `inside the router's PeerCalls RPC events, which \`--search\` does not match, so a filtered tail captures nothing. ` +
        `The judge picks the lines out of everything else the tail holds`,
    },
    {
      who: 'owner',
      id: 'drive',
      says:
        `signed in, call both ways, twice within three minutes and again after more than three: ` +
        `${bareOf(a)} → ${bareOf(b)}: GET https://${hostOf(a)}/api/plugins/notes/notes; ` +
        `${bareOf(b)} → ${bareOf(a)}: GET https://${hostOf(b)}/api/lists/<listId>/item-notes. ` +
        `For a revocation in the window, suspend one install (staff: POST ${input.cpUrl}/api/tenants/${input.tenantId}/scopes/<scopeId>/suspend), ` +
        `call both ways within three minutes and again after more than three, then unsuspend it the same way`,
    },
    { who: 'owner', id: 'judge', says: '`node apps/router/scripts/peer-read-evidence.mjs < peer.ndjson` (exit 0: parity)' },
    { who: 'owner', id: 'off', says: `\`cd apps/router && wrangler secret delete PEER_READ_MODEL${w.envFlag}\` after the window, or leave compare on for a longer one` },
  ];
}

/** 0 ready, 1 a step owed, 2 only reads missing. */
export const peerPreflightExitCode = (outcome) => (outcome === 'ready' ? 0 : outcome === 'owed' ? 1 : 2);
