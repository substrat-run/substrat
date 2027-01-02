import {
  assetHash,
  EGRESS_GATE_BINDING,
  EGRESS_GATE_ENTRYPOINT,
  egressGateBindingProps,
  ISSUER_MAIL_BROKER_BINDING,
  ISSUER_MAIL_BROKER_ENTRYPOINT,
  LAKE_SEALER_BINDING,
  LAKE_SEALER_ENTRYPOINT,
  OUTBOX_LAKE_BINDING,
  OUTBOX_LAKE_TRACE_ID_BINDING,
  PASS_PUBLIC_READS_BINDING,
  PASS_PUBLIC_READS_ENTRYPOINT,
  SCOPE_PROMPTS_BINDING,
  SCOPE_PROMPTS_ENTRYPOINT,
  SERVED_OUTBOUND_BINDING,
  scopePromptsProps,
  passPublicReadsProps,
  PLATFORM_DOMAINS_VAR,
  PLATFORM_FACET_EGRESS_GATE,
  PLATFORM_FACET_EGRESS_VAR,
  PLATFORM_PASS_BOX_CLASS,
  PLATFORM_PASSES_BINDING,
  PLATFORM_WORKER_FIRST_PREFIXES,
  STORE_CALL_PERSON_BINDING,
  STORE_CALL_PERSON_ON,
  SUPERVISOR_RELAY_BINDING,
  SUPERVISOR_RELAY_ENTRYPOINT,
  supervisorRelayProps,
  SCOPE_FACET_MOVE_VAR,
  SCOPE_SUPERVISED_BINDING,
  type PlatformHostBuild,
} from '@substrat-run/contracts';
import {
  BROKER_DELIVERY_LAKE_BINDING,
  BROKER_TELEMETRY_BINDING,
  INTENT_CAPS_BINDING,
  INTENT_CAPS_BROKER,
  READ_SIGNALS_BINDING,
  READ_SIGNALS_ON,
  PASS_RECORDS_BINDING,
  PASS_RECORDS_ON,
  CADENCE_DUE_BINDING,
  CADENCE_DUE_BY_ALARM,
  EXECUTOR_FIRST_DUE_BINDING,
  EXECUTOR_FIRST_DUE_BY_ALARM,
  SWEEP_NET_BINDING,
  type SweepNetMode,
  PURGE_DUE_BINDING,
  PURGE_DUE_BY_EVENT,
  SCOPE_WORK_BINDING,
  SCOPE_WORK_VERTICAL_BINDING,
} from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { DeployUploadError, nextMigrationTag, supervisorBoundAsScope } from './deploy.js';
import { saysStartupTooSlow } from './startup-refusal.js';
import type { ReadScriptBindingsFn } from './uncarried-state.js';
import { propsUnread } from './wire-settings.js';
import { SUPERVISOR_SIGNED_PATH_NAMES, SUPERVISOR_SIGNED_PATHS, supervisorSignedRefusal, type SupervisorSignedApps, type SupervisorSignedEnvironment } from './supervisor-signed-setting.js';
import { PLATFORM_FACET_EGRESS_MODULE, platformHostDecision, withPlatformEntry } from './platform-entry.js';
import { CONNECT_STATE_KEY_NAME } from './connect-state.js';
import type {
  AssetUpload,
  DeleteVerticalScriptFn,
  DeployVerticalFn,
  FetchVerticalModulesFn,
  RecoverAssetContentFn,
  VerticalBundle,
} from './deploy.js';

/**
 * Bound a (potentially large, untrusted) upstream error body before it rides inside a
 * thrown Error and a JSON response — but mark the cut EXPLICITLY. The old bare
 * `.slice(0, 400)` ended mid-token (`…eka/set-budg`) with no sign anything was omitted,
 * so a reader could not tell a real operation name from a severed string, nor that the
 * rest of the list existed (#307). A generous cap keeps an unbounded body from flooding
 * the log while the marker states exactly how much was dropped.
 */
export function clip(body: string, max = 2000): string {
  return body.length <= max ? body : `${body.slice(0, max)} … [truncated, ${body.length - max} chars omitted]`;
}

/**
 * A `DeployVerticalFn` that uploads a bundle into a Workers-for-Platforms **dispatch
 * namespace** (orchestration.md §5.2). It is pure web-standard `fetch` + `FormData` —
 * no Cloudflare SDK, no node built-ins — so it runs unchanged in a Worker (the control
 * plane holds the token as a secret) or in node (the dev server, tests against a real
 * namespace). The multipart shape is exactly what `wrangler deploy` sends and what the
 * K-28 spike verified.
 */
export interface WfpUploaderOptions {
  accountId: string;
  namespace: string;
  /** A Cloudflare API token with Workers Scripts / dispatch write. Platform-held. */
  apiToken: string;
  /**
   * Platform-owned secrets injected as `secret_text` bindings on every pushed script —
   * the ambient credentials a vertical needs to VERIFY inbound platform/router calls
   * (`PLATFORM_SECRET` for `/internal/provision`, K-31; `ROUTER_SECRET` for the routed
   * node, K-27). The vertical does not declare these (they'd fail the §4 sandbox check
   * with no value to give); the platform provides them at deploy from its own env.
   * Names with an undefined/empty value are skipped. `CONNECT_STATE_KEY` is refused by name,
   * and any value in `withheld` under whatever name: a pushed script is never given either.
   */
  injectSecrets?: Record<string, string | undefined>;
  /**
   * Q10 (#3374 decision (c)): the `injectSecrets` names of the two shared legacy credentials, the
   * router's and the platform's. A bundle carrying `ownLegacyValues` is uploaded with those values
   * under these names instead of the shared ones; with no names configured, such an upload refuses.
   */
  legacyCredentialNames?: { readonly router: string; readonly platform: string };
  /**
   * Values the platform holds that no pushed script may receive: the connect-state key. An
   * `injectSecrets` entry carrying one makes every upload refuse, so a wiring mistake stops
   * uploads rather than reaching a vertical. Judged at upload, never when the uploader is
   * made: the control plane makes one per request, and a refusal there would stop every
   * route rather than only deploys.
   */
  withheld?: readonly (string | undefined)[];
  /**
   * D-85 (#3752): the registry image each container-pass runtime runs, by runtime name
   * (`node24-ffmpeg` → `registry.cloudflare.com/<account>/<repo>@sha256:…`). Pinned by digest, built by
   * `tools/pass-runtimes.mjs`. `node24` needs none: it runs on the managed `cloudflare/debian-trixie`.
   * A bundle that carries the platform's pass box declares its container with these.
   */
  passImages?: Readonly<Record<string, string>>;
  /**
   * #3995: how often, and for how long, an upload carrying the pass box polls Cloudflare's preparation
   * of each pinned image before it fails. Defaults: every 2 s, for 60 s. A prepared image answers
   * `ready` on the first call, so only the first push after a new pin waits.
   */
  passImagePreparation?: { pollMs?: number; timeoutMs?: number };
  /**
   * D-86 (#3752): the platform's base domains, written beside the pass box so a container's public
   * read never reaches the platform with a tenant's context.
   */
  platformBaseDomains?: readonly string[];
  /**
   * Bind Workers AI (`env.AI`) on every pushed script (#1054).
   *
   * Deliberately a BINDING and not a credential. The alternative was injecting a Workers
   * AI token as one more `secret_text`, and a pushed vertical can read those: the push
   * gate checks DECLARED bindings, never the code, so R2's ban on `cloudflare:workers`
   * — what stops module code reaching ambient `env` — is not enforced here (#862). A
   * spending credential under that hole is not something to ship; a binding leaves
   * nothing to read, and Workers AI bills the account owning the script, which is ours.
   *
   * Verified on TEST rather than inferred (D-58's discipline): a throwaway
   * dispatch-namespace script accepted `{type:'ai',name:'AI'}`, read back as
   * `{name:'AI',project:'<catalog>',type:'ai'}`, and ran inference through it — with and
   * without a gateway id, reporting real prompt/completion token counts.
   *
   * The honest limit: this is a CAPABILITY the vertical holds, so a vertical can call
   * `env.AI.run()` on our account without passing our gateway id, unattributed. Bounded
   * to Workers AI and cheaper to bound further (gateway spend limits); the durable fix is
   * running inference platform-side, which is what BYOK needs anyway.
   */
  bindAi?: boolean;
  /**
   * #3316: the Analytics Engine dataset every pushed script's scope objects count their own rows
   * into, by origin (the vertical's operation or a platform verb), bound as `SUBSTRAT_SCOPE_WORK`.
   * Undefined binds nothing, and a scope object with no binding counts nothing. Per environment, so
   * test counts stay out of prod's.
   */
  scopeWorkDataset?: string;
  /**
   * #3628: the Analytics Engine dataset the delivery broker and the scopes handing off to it write
   * their points into (#3474), bound as `SUBSTRAT_BROKER_TELEMETRY`; a trace read takes each
   * delivery from it. The control plane passes the dataset it reads, so the two cannot name
   * different ones. Undefined binds nothing, and the broker runs unobserved. Per environment.
   */
  brokerTelemetryDataset?: string;
  /**
   * #3472: the Pipelines stream every pushed script's delivery broker ships its own delivery events
   * through (retries, slow-downs, dead letters, a receiver's pause), bound as
   * `SUBSTRAT_BROKER_DELIVERY_LAKE`. The control plane passes only an id its setting judged ready
   * (`brokerDeliveryLakeReadiness`: a stream id whose schema identity is this build's). Undefined binds
   * nothing, and every broker records none of its delivery events. Production only: the lake has no
   * test twin (`tools/broker-delivery-lake-preflight.mts`).
   */
  brokerDeliveryLakeStream?: string;
  /** Exact registry app IDs eligible for the delivery stream. Omitted keeps the fleet-wide setting. */
  brokerDeliveryLakeApps?: ReadonlySet<string>;
  /** An exact app and this environment's control-plane service, selected by the platform. */
  issuerMailBroker?: { app: string; service: string };
  /**
   * #3491 (owner decision 2026-12-08, broker RFC §4.3): the broker relay's hosted transport. With this
   * environment's router service named, every script that carries the platform's delivery broker is
   * given `SUBSTRAT_BROKER_RELAY`, a service binding to the router's `SupervisorRelayCalls` whose
   * `props` name the app and the version's declared `substrat.calls`, which only an upload can set.
   * Undefined binds nothing. Not kept by an in-place serve (only secrets are), so each upload follows
   * the setting. The router answers every call over it `held` until the owner opens it (§6.4).
   */
  supervisorRelay?: { service: string };
  /**
   * K-74 (owner decision 2026-12-09): the lake writer on the app's own script. A script that carries
   * the platform's delivery broker, of an app in `apps` and not the issuer whose mail the broker
   * carries, is given the outbox stream (`SUBSTRAT_OUTBOX_LAKE`), the control plane's
   * `LakeSealerCalls` with the app in its `props` (`SUBSTRAT_LAKE_SEALER`), and, with `traceId`, the
   * row shape that carries `trace_id`. Undefined binds nothing. Not kept by an in-place serve, so the
   * next upload removes them when the app leaves the list.
   */
  lakeWriter?: { stream: string; service: string; apps: ReadonlySet<string>; traceId: boolean };
  /**
   * D-86 (owner decision 2026-12-09, option b): the budget a container pass's public reads are
   * counted against. With this environment's egress worker service named, every script that carries
   * the pass box is given `SUBSTRAT_PUBLIC_READS`, a service binding to the egress worker's
   * `PassPublicReads` whose `props` name the app, which only an upload can set; the box admits and
   * settles each hop of its container's public reads through it against the `(tenant, app)`'s
   * `PublicReadBudget`. Undefined binds nothing, and a box without it reads unbudgeted as before. Not
   * kept by an in-place serve (only secrets are), so each upload follows the setting.
   */
  passPublicReads?: { service: string };
  /**
   * K-58 step 6 (#3374; owner decision 2026-12-11): the drain door. With this environment's
   * control-plane service named, every script is given `SUBSTRAT_SCOPE_PROMPTS`, a service binding to
   * the control plane's `ScopePrompts` whose `props` name the app, which only an upload can set; the
   * script's scopes, sweeper and broker ask for their drains over it instead of with the shared
   * credential. Undefined binds nothing. Not kept by an in-place serve (only secrets are), so each
   * upload follows the setting.
   */
  scopePrompts?: { service: string };
  /**
   * D-91 (#3476): the platform's egress gate. With the gate worker's service named, every script whose
   * upload carries its version's outbound hosts (`SUBSTRAT_OUTBOUND_HOSTS`) is given
   * `SUBSTRAT_EGRESS_GATE`, a service binding to the gate's `EgressGate` whose props name the app, the
   * version and those hosts, which only an upload can set (`egressGateBindingProps`). A script whose
   * hosts carrier is absent or invalid gets none, so a facet pointed at the gate has no network rather
   * than one judged without its version's hosts. Undefined binds nothing. Not kept by an in-place serve
   * (only secrets are), so each upload follows the setting. Nothing calls it until a supervisor points
   * a facet at it (`SUBSTRAT_FACET_EGRESS=gate`, which `facetEgressApps` selects).
   */
  egressGate?: { service: string };
  /**
   * D-91: the host builds this control plane trusts, by digest. Absent: its own table (contracts'
   * `PLATFORM_HOST_BUILDS`), which is the only answer a deployment gives; a test passes its own.
   */
  platformHostBuilds?: readonly PlatformHostBuild[];
  /**
   * #3540: `event` binds `SUBSTRAT_PURGE_DUE` on every pushed script, so its scopes' purge schedules
   * are due by their trashed rows and run from each scope's alarm, its sweeper's pass only re-arming
   * them. Undefined binds nothing: the pass runs them on their cadence. Plain text, so it follows the
   * environment's setting at each upload and in-place serve.
   */
  purgeDue?: typeof PURGE_DUE_BY_EVENT;
  /**
   * K-69 (#3540): `alarm` binds `SUBSTRAT_CADENCE_DUE` on every pushed script, so its scopes' ordinary
   * schedules run from each scope's alarm too, a cadence after their last run, and its sweeper's pass
   * only re-arms them. Needs `purgeDue`. Undefined binds nothing: the pass runs them. Plain text, so it
   * follows the environment's setting at each upload and in-place serve.
   */
  cadenceDue?: typeof CADENCE_DUE_BY_ALARM;
  /**
   * K-69, K-74: the apps (exact registry IDs, or `all`) whose pushed scripts get
   * `SUBSTRAT_EXECUTOR_FIRST_DUE` bound `alarm`, so a first attempt an operation's tail missed is made by
   * the scope's alarm rather than the next pass (`executorFirstDueApps`). Undefined, or an app not in it,
   * binds nothing: the pass makes them. Plain text, so it follows the setting at each upload and serve;
   * unbound again, the next pass takes back what the alarm held.
   */
  executorFirstDueApps?: ReadonlySet<string> | 'all';
  /**
   * K-69: the mode and the apps (exact registry IDs, or `all`) whose pushed scripts get
   * `SUBSTRAT_SWEEP_NET` bound, so their sweeper becomes the net under the alarms (`sweepNetApps`). It
   * proves a scope where `executorFirstDueApps` names the app too, or where the script registers no
   * executor. Undefined, or an app not in it,
   * binds nothing: every pass visits every scope. Plain text, so it follows the setting at each upload
   * and serve.
   */
  sweepNet?: { mode: SweepNetMode; apps: ReadonlySet<string> | 'all' };
  /**
   * D-85: `on` binds `SUBSTRAT_PASS_RECORDS` on every pushed script, so its scopes record each
   * container pass (what it ran on, from when to when, how it ended). Undefined binds nothing: no
   * pass is recorded. Plain text, so it follows the environment's setting at each upload and serve.
   */
  passRecords?: typeof PASS_RECORDS_ON;
  /**
   * K-67 (#3567): the apps (exact registry IDs) whose pushed scripts get `SUBSTRAT_STORE_CALL_PERSON`
   * bound `on`, so a generated entry's store call from a route of its own is the signed-in person's
   * rather than the app's (`storeCallPersonApps`). Undefined, or an app not in it, binds nothing:
   * every such call is the app's. Plain text, so it follows the setting at each upload and serve.
   */
  storeCallPersonApps?: ReadonlySet<string>;
  /**
   * K-78: the apps (exact registry IDs, or `all`) whose pushed scripts get `SUBSTRAT_READ_SIGNALS` bound `on`,
   * so their scopes open the signal socket of `GET /api/reads` (`readSignalsApps`). Undefined is every app,
   * as the setting's default is; an empty set (the setting `off`) binds nothing, and the socket answers `501`
   * and pages poll. Plain text, so it follows the setting at each upload and serve.
   */
  readSignalsApps?: ReadonlySet<string> | 'all';
  /**
   * Track B (scope-facets.md §6): the apps (exact registry IDs, or `all`) whose pushed scripts get
   * `SUBSTRAT_SCOPE_FACET_MOVE` bound `on`, so a move registered on one of their scopes runs on its wake
   * (`scopeFacetMoveApps`). Bound only on a script that ships the supervisor class beside the object
   * form (`SCOPE_SUPERVISED`, with the facet the platform supplies). Undefined, or an app not in it,
   * binds nothing: a registration is refused as switched off. Plain text, so it follows the setting at
   * each upload and serve.
   */
  scopeFacetMoveApps?: ReadonlySet<string> | 'all';
  /**
   * §8 of the target architecture (D-91): the apps (exact registry IDs, or `all`) whose pushed scripts
   * get `SUBSTRAT_FACET_EGRESS` bound `gate`, so the supervisor makes each scope facet's network the
   * platform's exit to the egress gate, which writes the pinned tenant as the claim (`facetEgressApps`).
   * A routes facet in the same release reads the same switch. Bound only on a release carrying a scope
   * facet. For such a release of a named app, the upload is refused, with nothing uploaded, when the
   * gate is not bound with the version's declared hosts or the release carries no facet exit: either
   * would leave its facets with no network, or one no declaration narrows. Undefined, or an app not in
   * it, binds nothing: a facet has no network. Plain text, so it follows the setting at each upload and
   * serve; taking an app out takes effect when its facets reload on the next upload or serve, and a
   * facet already loaded keeps the exit it was loaded with until then.
   */
  facetEgressApps?: ReadonlySet<string> | 'all';
  /**
   * Track B (#3466): the apps (exact registry IDs, or `all`) whose scope supervisors verify a signed call
   * themselves, per path (`supervisorSignedApps`), and what this control plane's own settings say. Each path's variable is bound `on` only where
   * `supervisorSignedRefusal` finds nothing against it. Otherwise it is left off whole, the reason is
   * logged, and the upload goes on. Plain text, so it follows the setting at each upload and serve.
   */
  supervisorSigned?: { readonly apps: SupervisorSignedApps; readonly environment: SupervisorSignedEnvironment };
}

/** Bytes → base64, web-standard only (chunked so a large file does not blow the
 *  `String.fromCharCode` argument limit). The asset upload endpoint takes base64 bodies. */
function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/**
 * The Cloudflare `assets.config` block, from our substrate-vocabulary routing fields.
 *
 * The vertical's `runWorkerFirst` list is UNIONED with the platform's own
 * (`PLATFORM_WORKER_FIRST_PREFIXES`) — a `.well-known` URI is a protocol surface and a
 * SPA must never answer one. Only when the vertical gave a list: `true` already routes
 * everything worker-first, and an absent value means it declared no worker routes to
 * protect. Deduplicated, and the vertical's own order preserved, so a manifest that
 * already listed the prefix produces byte-identical config.
 */
function assetConfigOf(assets: NonNullable<VerticalBundle['assets']>): Record<string, unknown> {
  const workerFirst = Array.isArray(assets.runWorkerFirst)
    ? [...new Set([...assets.runWorkerFirst, ...PLATFORM_WORKER_FIRST_PREFIXES])]
    : assets.runWorkerFirst;
  return {
    ...(assets.htmlHandling ? { html_handling: assets.htmlHandling } : {}),
    ...(assets.notFoundHandling ? { not_found_handling: assets.notFoundHandling } : {}),
    ...(workerFirst !== undefined ? { run_worker_first: workerFirst } : {}),
  };
}

/**
 * Run Cloudflare's three-step **assets upload session** for a dispatch-namespace script and
 * return the completion JWT the script PUT declares (#340). Static assets are not a binding:
 * they go up their own path, and the script upload only ever names the token this produces.
 *
 * 1. POST the manifest (`path → { hash, size }`) to the script's `assets-upload-session`.
 *    Cloudflare answers with a session JWT and the BUCKETS of hashes it does not already
 *    hold — content-addressed storage, deduped PER SCRIPT (#578: not namespace-wide, however
 *    much the endpoint's shape suggests it), so an unchanged re-deploy of the SAME script
 *    comes back with nothing to upload, but the same manifest against a different script
 *    starts empty-handed.
 * 2. POST each bucket's files, base64, one part per hash, each carrying the Content-Type the
 *    file will be SERVED with. The response to the last bucket carries the completion JWT.
 * 3. (caller) name that JWT in the script metadata's `assets` block.
 *
 * Empty buckets ⇒ every file was already stored and the SESSION jwt is itself the completion
 * token. A promote re-runs this against the stable serving script with the retained manifest
 * and no bytes, which per-script dedupe only satisfies for content that script has served
 * before — anything else (every first serve of new content) is recovered on demand through
 * `recover`, verified against its content-address, and uploaded. When even recovery cannot
 * supply the bytes, this refuses loudly — a script deployed with an incomplete asset set
 * would serve a half-broken page and look like a successful deploy.
 */
async function uploadAssets(
  opts: Pick<WfpUploaderOptions, 'accountId' | 'namespace' | 'apiToken'>,
  scriptName: string,
  files: AssetUpload[],
  recover?: RecoverAssetContentFn,
): Promise<string> {
  const manifest: Record<string, { hash: string; size: number }> = {};
  const byHash = new Map<string, AssetUpload>();
  for (const f of files) {
    manifest[f.path] = { hash: f.hash, size: f.size };
    byHash.set(f.hash, f);
  }

  const sessionUrl =
    `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}` +
    `/workers/dispatch/namespaces/${opts.namespace}/scripts/${encodeURIComponent(scriptName)}/assets-upload-session`;
  const session = await fetch(sessionUrl, {
    method: 'POST',
    headers: { authorization: `Bearer ${opts.apiToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ manifest }),
  });
  if (!session.ok) {
    const body = await session.text().catch(() => '');
    throw new DeployUploadError(
      session.status,
      `WfP asset session failed (${session.status}) for '${scriptName}': ${clip(body)}`,
    );
  }
  const parsed = (await session.json().catch(() => ({}))) as {
    result?: { jwt?: string; buckets?: string[][] };
  };
  const sessionJwt = parsed.result?.jwt;
  if (!sessionJwt) {
    throw new DeployUploadError(502, `WfP asset session for '${scriptName}' returned no jwt`);
  }
  const buckets = (parsed.result?.buckets ?? []).filter((b) => b.length > 0);
  if (buckets.length === 0) return sessionJwt; // nothing missing — the session token completes it

  let completion: string | undefined;
  for (const bucket of buckets) {
    const form = new FormData();
    for (const hash of bucket) {
      const file = byHash.get(hash);
      let content = file?.content;
      if (file && !content && recover) {
        // A re-serve missing bytes is the NORMAL first serve of new content (#578): the
        // push uploaded them to the version's archive script, and per-script dedupe means
        // this script has never seen them. Read them back, and verify the recovered bytes
        // hash to the manifest's content-address before uploading under it — the store is
        // shared, so a key must never be trusted on bytes that don't have it (D-44).
        const recovered = await recover({ path: file.path, hash: file.hash }).catch(() => undefined);
        if (recovered && (await assetHash(recovered, file.path)) !== file.hash) {
          throw new DeployUploadError(
            502,
            `recovered bytes for asset '${file.path}' do not hash to the manifest's ` +
              `'${file.hash}' — refusing to store them under a content-address they do not have`,
          );
        }
        content = recovered;
      }
      if (!file || !content) {
        // The runtime wants bytes neither this upload nor recovery could supply. A fresh
        // push mints a new archive script carrying every byte, which the next promote
        // recovers from — so the remedy it names is now a real one (#578).
        throw new DeployUploadError(
          502,
          `the runtime holds no bytes for asset '${file?.path ?? hash}' on '${scriptName}', this ` +
            `re-deploy carries none, and ${
              recover ? "the version's archive script gave none back" : 'no asset recovery is configured'
            } — push the version again to restore its static files`,
        );
      }
      // The part's Content-Type is what the file is SERVED as later, so it must be the
      // asset's own type, not the base64 envelope's.
      form.set(hash, new Blob([toBase64(content)], { type: file.contentType }), hash);
    }
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}/workers/assets/upload?base64=true`,
      { method: 'POST', headers: { authorization: `Bearer ${sessionJwt}` }, body: form },
    );
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new DeployUploadError(
        res.status,
        `WfP asset upload failed (${res.status}) for '${scriptName}': ${clip(body)}`,
      );
    }
    const done = (await res.json().catch(() => ({}))) as { result?: { jwt?: string } };
    // Only the FINAL bucket's response carries the completion token; earlier ones answer
    // with an empty result. Keep the last one seen rather than assuming which it was.
    if (done.result?.jwt) completion = done.result.jwt;
  }
  if (!completion) {
    throw new DeployUploadError(
      502,
      `WfP asset upload for '${scriptName}' finished without a completion jwt`,
    );
  }
  return completion;
}

export function createWfpUploader(opts: WfpUploaderOptions): DeployVerticalFn {
  const withheld = new Set((opts.withheld ?? []).filter((v): v is string => !!v));
  const refusedName = Object.entries(opts.injectSecrets ?? {}).find(
    ([name, text]) => name === CONNECT_STATE_KEY_NAME || (text && withheld.has(text)),
  )?.[0];
  const injected = Object.entries(opts.injectSecrets ?? {})
    .filter(([, text]) => text)
    .map(([name, text]) => ({ type: 'secret_text', name, text: text as string }));

  return async (deploymentRef, declared, inPlace) => {
    if (refusedName !== undefined) {
      throw new Error(`WfP uploader refused: '${refusedName}' carries a value no pushed script is given`);
    }
    const asScope = supervisorBoundAsScope(declared.bindings as readonly { name: string; class_name?: unknown }[]);
    if (asScope !== null && declared.supervisorAsScope !== true) throw new Error(`WfP uploader refused '${deploymentRef}': ${asScope}; nothing was uploaded`);
    // #1893: the platform's entry goes in front of the vertical's, so every request the
    // script serves is stamped whether or not the vertical mounted `invocationLog`.
    const bundle = withPlatformEntry(declared);
    // Q10: a re-wrapped script holds values of its own where every other holds the shared ones.
    const own = declared.ownLegacyValues;
    const names = opts.legacyCredentialNames;
    if (own && !names) throw new Error(`WfP uploader refused: values of its own for '${deploymentRef}', and no legacy credential names configured`);
    const secrets = own && names
      ? [
          ...injected.filter((b) => b.name !== names.router && b.name !== names.platform),
          { type: 'secret_text', name: names.router, text: own.router },
          { type: 'secret_text', name: names.platform, text: own.platform },
        ]
      : injected;
    // Both archive and serving uploads carry this reserved binding from scopeWorkBindings.
    const app = bundle.bindings.find((binding) => binding.name === SCOPE_WORK_VERTICAL_BINDING);
    const bindBrokerDeliveryLake =
      opts.brokerDeliveryLakeApps === undefined ||
      (app?.type === 'plain_text' && 'text' in app && typeof app.text === 'string' && opts.brokerDeliveryLakeApps.has(app.text));
    // K-67: only for an app the setting names, never fleet-wide.
    const bindStoreCallPerson =
      app?.type === 'plain_text' && 'text' in app && typeof app.text === 'string' && (opts.storeCallPersonApps?.has(app.text) ?? false);
    const issuerMailBroker = opts.issuerMailBroker;
    const bindIssuerMailBroker = issuerMailBroker && bundle.supplyBroker &&
      app?.type === 'plain_text' && 'text' in app && app.text === issuerMailBroker.app;
    // #3491: the relay's transport for a script whose platform broker the supervisor runs. The app is
    // the upload's own reserved binding, never anything the bundle declared.
    const relayApp = app?.type === 'plain_text' && 'text' in app && typeof app.text === 'string' ? app.text : undefined;
    const relayProps = opts.supervisorRelay && bundle.supplyBroker && relayApp !== undefined
      ? supervisorRelayProps.parse({ app: relayApp, calls: [...(bundle.calls ?? [])] })
      : undefined;
    // K-74: the lake writer, for a listed app's broker-carrying script only. The app is the upload's own
    // reserved binding, never anything the bundle declared.
    const lakeWriter = opts.lakeWriter && bundle.supplyBroker && relayApp !== undefined &&
      opts.lakeWriter.apps.has(relayApp) && relayApp !== issuerMailBroker?.app
      ? opts.lakeWriter
      : undefined;
    // D-86: the box's public reads, counted against the budget of the app the upload is for. The app is
    // the upload's own reserved binding, never anything the bundle declared.
    const passReadsProps = opts.passPublicReads && bundle.supplyPasses && relayApp !== undefined
      ? passPublicReadsProps.parse({ app: relayApp })
      : undefined;
    // D-91: the gate's props, from the app the upload is for, the version it carries and that version's
    // hosts carrier in the same upload; none without all three.
    const servedOutbound = bundle.bindings.find((binding) => binding.name === SERVED_OUTBOUND_BINDING);
    const servedProps = opts.egressGate && relayApp !== undefined && bundle.versionId
      ? egressGateBindingProps(
          relayApp,
          bundle.versionId,
          servedOutbound?.type === 'plain_text' && 'text' in servedOutbound ? servedOutbound.text : undefined,
        )
      : null;
    // D-91 (broker RFC §6.4): the mark that the release runs on the platform's prebuilt host, read off the
    // pushed bundle at every upload, as the push read it (`platformHostDecision`), and set only for a build
    // this control plane trusts. Nothing is stored: the fence reads the build's state again at every call.
    const host = servedProps ? await platformHostDecision(declared, opts.platformHostBuilds) : { supply: false as const };
    const gateProps = servedProps && 'supply' in host && host.supply && host.state === 'trusted'
      ? { ...servedProps, isolated: true as const, hostDigest: host.digest }
      : servedProps;
    // B18 (K-74): every app's script gets `SUBSTRAT_INTENT_CAPS=broker`, so a scope of it that its broker
    // serves live for production refuses at nothing instead of at the pending-intent caps; a scope on the
    // drain path keeps them (`intentCapsLifted`). Never the issuer whose mail the broker carries: until
    // the issuer acknowledges the live mail binding, the drain holds none of its intents for the broker,
    // so they are still the drain's however the scope was told. Plain text, bound at every upload and serve.
    const bindIntentCaps =
      app?.type === 'plain_text' && 'text' in app && typeof app.text === 'string' &&
      app.text !== issuerMailBroker?.app;
    // K-78: every app unless the setting says otherwise. The app is the upload's own reserved binding.
    const readSignals = opts.readSignalsApps ?? 'all';
    const bindReadSignals = relayApp !== undefined && (readSignals === 'all' || readSignals.has(relayApp));
    // K-69: only for an app the setting names. The app is the upload's own reserved binding.
    const bindExecutorFirstDue = relayApp !== undefined &&
      (opts.executorFirstDueApps === 'all' || (opts.executorFirstDueApps?.has(relayApp) ?? false));
    const bindSweepNet = relayApp !== undefined && opts.sweepNet !== undefined &&
      (opts.sweepNet.apps === 'all' || opts.sweepNet.apps.has(relayApp));
    // Track B: only for an app the setting names, and only where a moved scope has somewhere to go.
    const bindFacetMove = relayApp !== undefined && bundle.supplyScopeFacet === true &&
      bundle.bindings.some((b) => b.name === SCOPE_SUPERVISED_BINDING) &&
      (opts.scopeFacetMoveApps === 'all' || (opts.scopeFacetMoveApps?.has(relayApp) ?? false));
    // D-91: only for an app the setting names, and only on a release whose scopes are facets. Refused
    // rather than uploaded with its facets cut off, or reaching hosts no declaration narrows.
    const bindFacetEgress = relayApp !== undefined && bundle.supplyScopeFacet === true &&
      (opts.facetEgressApps === 'all' || (opts.facetEgressApps?.has(relayApp) ?? false));
    if (bindFacetEgress) {
      const refuse = (why: string) =>
        new Error(
          `WfP uploader refused: app '${relayApp}' is named in FACET_EGRESS_APPS, so its scope facets reach the network only through the egress gate, ` +
            `and ${why}; nothing was uploaded. Fix that, or take the app out of FACET_EGRESS_APPS`,
        );
      if (!opts.egressGate) throw refuse('this control plane names no egress gate (EGRESS_GATE_SERVICE)');
      if (!gateProps) throw refuse(`version '${bundle.versionId ?? '(none)'}' carries no valid declared outbound hosts for the gate's props`);
      if (gateProps.hosts === null) {
        throw refuse(`version '${bundle.versionId}' predates declared outbound hosts, and the gate would admit any host the platform does not deny: push a version that declares them`);
      }
      if (!bundle.modules.some((m) => m.name === PLATFORM_FACET_EGRESS_MODULE)) {
        throw refuse("the release carries no facet exit (SubstratFacetEgress): the platform entry does not wrap this bundle");
      }
    }
    // #3466: only for an app the path's setting names, and only on a script that can take the path whole.
    const signedPaths = SUPERVISOR_SIGNED_PATH_NAMES.filter((path) => {
      const signed = opts.supervisorSigned;
      const apps = signed?.apps[path];
      if (relayApp === undefined || !signed || !apps || !(apps === 'all' || apps.has(relayApp))) return false;
      const reason = supervisorSignedRefusal(path, bundle, signed.environment);
      if (reason === null) return true;
      console.warn(JSON.stringify({ substrat: 'supervisor-signed-refused', setting: SUPERVISOR_SIGNED_PATHS[path].setting, vertical: relayApp, deploymentRef, reason }));
      return false;
    });
    // The model runtime needs BOTH halves: the platform willing to grant it at all
    // (`bindAi`, a fleet kill-switch) and THIS version having declared it
    // (`substrat.usesModels`). A vertical that never asked never holds the capability,
    // and asking is a manifest diff a human reads at admit.
    const bindings = [
      ...secrets,
      // #1242: the version identity, handed to the running script as configuration —
      // `env.SUBSTRAT_VERSION_ID` is what lets a scope host stamp the signals `version`
      // dimension (#1231) on the rows it writes. `plain_text` is deliberately NOT in
      // keep_bindings below, so an in-place serve refreshes it to the version now being
      // served instead of inheriting the outgoing one.
      ...(bundle.versionId
        ? [{ type: 'plain_text', name: 'SUBSTRAT_VERSION_ID', text: bundle.versionId }]
        : []),
      ...(opts.bindAi && bundle.usesModels ? [{ type: 'ai', name: 'AI' }] : []),
      // #3316: on every script, the serving one and each version's own: a preview's fork copy is
      // the platform work this exists to tell apart.
      ...(opts.scopeWorkDataset
        ? [{ type: 'analytics_engine', name: SCOPE_WORK_BINDING, dataset: opts.scopeWorkDataset }]
        : []),
      // #3628: on every script too: the broker runs in each, a version's own included.
      ...(opts.brokerTelemetryDataset
        ? [{ type: 'analytics_engine', name: BROKER_TELEMETRY_BINDING, dataset: opts.brokerTelemetryDataset }]
        : []),
      // #3472: a platform-owned binding on the selected app's scripts. Only secrets survive an
      // in-place serve, so the next serve removes it when the app leaves the selection.
      ...(opts.brokerDeliveryLakeStream && bindBrokerDeliveryLake
        ? [{ type: 'pipelines', name: BROKER_DELIVERY_LAKE_BINDING, stream: opts.brokerDeliveryLakeStream }]
        : []),
      ...(bindIssuerMailBroker
        ? [{
            type: 'service',
            name: ISSUER_MAIL_BROKER_BINDING,
            service: issuerMailBroker.service,
            entrypoint: ISSUER_MAIL_BROKER_ENTRYPOINT,
            props: { app: issuerMailBroker.app },
          }]
        : []),
      ...(relayProps && opts.supervisorRelay
        ? [{
            type: 'service',
            name: SUPERVISOR_RELAY_BINDING,
            service: opts.supervisorRelay.service,
            entrypoint: SUPERVISOR_RELAY_ENTRYPOINT,
            props: relayProps,
          }]
        : []),
      ...(lakeWriter && relayApp !== undefined
        ? [
            { type: 'pipelines', name: OUTBOX_LAKE_BINDING, stream: lakeWriter.stream },
            { type: 'service', name: LAKE_SEALER_BINDING, service: lakeWriter.service, entrypoint: LAKE_SEALER_ENTRYPOINT, props: { app: relayApp } },
            ...(lakeWriter.traceId ? [{ type: 'plain_text', name: OUTBOX_LAKE_TRACE_ID_BINDING, text: 'on' }] : []),
          ]
        : []),
      ...(passReadsProps && opts.passPublicReads
        ? [{
            type: 'service',
            name: PASS_PUBLIC_READS_BINDING,
            service: opts.passPublicReads.service,
            entrypoint: PASS_PUBLIC_READS_ENTRYPOINT,
            props: passReadsProps,
          }]
        : []),
      // The app is the upload's own reserved binding, never anything the bundle declared.
      ...(opts.scopePrompts && relayApp !== undefined
        ? [{
            type: 'service',
            name: SCOPE_PROMPTS_BINDING,
            service: opts.scopePrompts.service,
            entrypoint: SCOPE_PROMPTS_ENTRYPOINT,
            props: scopePromptsProps.parse({ app: relayApp }),
          }]
        : []),
      ...(gateProps && opts.egressGate
        ? [{
            type: 'service',
            name: EGRESS_GATE_BINDING,
            service: opts.egressGate.service,
            entrypoint: EGRESS_GATE_ENTRYPOINT,
            props: gateProps,
          }]
        : []),
      ...(opts.purgeDue === PURGE_DUE_BY_EVENT ? [{ type: 'plain_text', name: PURGE_DUE_BINDING, text: PURGE_DUE_BY_EVENT }] : []),
      ...(opts.passRecords === PASS_RECORDS_ON ? [{ type: 'plain_text', name: PASS_RECORDS_BINDING, text: PASS_RECORDS_ON }] : []),
      ...(opts.cadenceDue === CADENCE_DUE_BY_ALARM ? [{ type: 'plain_text', name: CADENCE_DUE_BINDING, text: CADENCE_DUE_BY_ALARM }] : []),
      ...(bindExecutorFirstDue ? [{ type: 'plain_text', name: EXECUTOR_FIRST_DUE_BINDING, text: EXECUTOR_FIRST_DUE_BY_ALARM }] : []),
      ...(bindSweepNet ? [{ type: 'plain_text', name: SWEEP_NET_BINDING, text: opts.sweepNet!.mode }] : []),
      ...(bindStoreCallPerson ? [{ type: 'plain_text', name: STORE_CALL_PERSON_BINDING, text: STORE_CALL_PERSON_ON }] : []),
      ...(bindIntentCaps ? [{ type: 'plain_text', name: INTENT_CAPS_BINDING, text: INTENT_CAPS_BROKER }] : []),
      ...(bindReadSignals ? [{ type: 'plain_text', name: READ_SIGNALS_BINDING, text: READ_SIGNALS_ON }] : []),
      ...(bindFacetMove ? [{ type: 'plain_text', name: SCOPE_FACET_MOVE_VAR, text: 'on' }] : []),
      ...(bindFacetEgress ? [{ type: 'plain_text', name: PLATFORM_FACET_EGRESS_VAR, text: PLATFORM_FACET_EGRESS_GATE }] : []),
      ...signedPaths.map((path) => ({ type: 'plain_text', name: SUPERVISOR_SIGNED_PATHS[path].variable, text: 'on' })),
    ];
    // A fresh script declares every DO class under the first tag. An in-place update
    // of the serving script (#286) may only declare classes the script does not
    // already have — re-declaring a live class errors — so send the delta under a
    // bumped tag, or no migrations block at all when the class set is unchanged.
    const newClasses = inPlace
      ? bundle.doClasses.filter((cls) => !inPlace.priorDoClasses.includes(cls))
      : bundle.doClasses;
    const migrations = inPlace
      ? newClasses.length
        ? {
            old_tag: inPlace.priorMigrationTag,
            new_tag: nextMigrationTag(inPlace.priorMigrationTag),
            new_sqlite_classes: newClasses,
          }
        : undefined
      : // Every Substrat scope DO is SQLite-backed (new_sqlite_classes, not new_classes).
        { new_tag: 'v1', new_sqlite_classes: bundle.doClasses };

    // #340: static files go up FIRST, on their own path — the script PUT then names only
    // the completion token. A bundle with no assets runs no session at all, so nothing
    // about an assets-free vertical's upload changes.
    const assetsJwt =
      bundle.assets && bundle.assets.files.length > 0
        ? await uploadAssets(opts, deploymentRef, bundle.assets.files, bundle.assets.recoverContent)
        : undefined;

    const metadata = {
      main_module: bundle.entry,
      compatibility_date: bundle.compatibilityDate,
      // Without the declared flags (e.g. `nodejs_compat`) a script importing `node:*`
      // fails to start and the upload is rejected — carry them through.
      compatibility_flags: [...new Set([...(bundle.compatibilityFlags ?? []), 'nodejs_als'])],
      // The vertical's own bindings, plus the platform's injected secrets (added here,
      // AFTER the §4 sandbox check on the declared set — the platform is granting the
      // vertical verification secrets, not the vertical reaching for a platform binding).
      bindings: [
        ...bundle.bindings,
        ...bindings,
        ...(bundle.supplyPasses ? [{ type: 'plain_text', name: PLATFORM_DOMAINS_VAR, text: (opts.platformBaseDomains ?? []).join(',') }] : []),
      ],
      ...(migrations ? { migrations } : {}),
      // On the serving script, secrets put by hand or by an earlier deploy survive the
      // re-upload — this is what deletes the "re-put every secret on every new script"
      // ritual a per-version script forced.
      ...(inPlace ? { keep_bindings: ['secret_text', 'secret_key'] } : {}),
      // Builder logs exist to query (design/observability.md §4.4): without this the
      // pushed script's console output and exceptions are simply not recorded, and the
      // builder's only debugging tool is asking staff to redeploy with it on.
      //
      // `traces` is a SEPARATE switch (#858) — `enabled: true` alone yields logs only
      // while automatic tracing is in beta. The rate is the BUNDLE's (#3358): decided per
      // upload from the app's setting and the environment's default, and omitted when that
      // comes to nothing. A rate, not a boolean: each span is an observability event billed
      // per GB with Workers Logs, so the question per app is "how much", not "on or off".
      // Logs are never sampled (owner decision 2026-11-24): this dial is traces only.
      //
      // Invocation logs are OFF. The runtime's own record of each request carries the request's
      // headers, and the platform's calls into a vertical present the platform credential in one
      // that Cloudflare's redaction does not recognise, so every such call wrote it into the
      // account's logs. The script's own lines (the stamped invocation line among them) still
      // record; what goes is the runtime record's CPU and wall time.
      observability: {
        enabled: true,
        logs: { enabled: true, invocation_logs: false },
        ...(bundle.traceSampling !== undefined
          ? { traces: { enabled: true, head_sampling_rate: bundle.traceSampling } }
          : {}),
      },
      // The static files uploaded above, plus how the runtime routes paths against them
      // (#340). Assets are versioned WITH the code: an upload carrying this block replaces
      // the script's asset set atomically, and one without it (a version that ships no
      // static files) leaves the script serving none — which is the honest outcome, since
      // keeping the outgoing version's assets beside incoming code is exactly the skew
      // native assets exist to prevent.
      ...(assetsJwt ? { assets: { jwt: assetsJwt, config: assetConfigOf(bundle.assets!) } } : {}),
      // D-85 (#3752): the pass box's container, with every runtime image the platform pins. The managed
      // `node24` image needs no entry (the spike, `spikes/container-passes`).
      ...(bundle.supplyPasses
        ? { containers: [{ class_name: PLATFORM_PASS_BOX_CLASS, ...(passImagesOf(opts) ? { images: passImagesOf(opts) } : {}) }] }
        : {}),
    };

    // #3995: before the script names an image, Cloudflare must have prepared it, or no container
    // of it ever starts and every pass waits out its lease.
    if (bundle.supplyPasses) await preparePassImages(opts, deploymentRef);

    const form = new FormData();
    form.set('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }), 'metadata.json');
    for (const m of bundle.modules) {
      form.set(m.name, new Blob([m.content as BlobPart], { type: m.contentType }), m.name);
    }

    const url =
      `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}` +
      `/workers/dispatch/namespaces/${opts.namespace}/scripts/${encodeURIComponent(deploymentRef)}`;
    const res = await fetch(url, {
      method: 'PUT',
      headers: { authorization: `Bearer ${opts.apiToken}` },
      body: form,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      // Carry the upstream CF status so the caller can answer a 4xx bad-bundle rejection
      // as a client error and a 5xx as a platform failure — not both as a blanket 502.
      // The body is clipped WITH a marker, never mid-token (#307); not a sandbox refusal.
      throw new DeployUploadError(
        res.status,
        `WfP upload failed (${res.status}) for '${deploymentRef}': ${clip(body)}`,
        saysStartupTooSlow(body),
      );
    }
    if (bundle.supplyPasses) await ensurePassBoxApplication(opts, deploymentRef);
  };
}

function passImagesOf(opts: WfpUploaderOptions): Record<string, string> | undefined {
  const images = Object.fromEntries(Object.entries(opts.passImages ?? {}).filter(([, image]) => image));
  return Object.keys(images).length > 0 ? images : undefined;
}

/** How often an upload asks again whether a pass image is prepared, and for how long (#3995). */
export const PASS_IMAGE_PREPARATION_POLL_MS = 2_000;
export const PASS_IMAGE_PREPARATION_TIMEOUT_MS = 60_000;

/**
 * #3995: a registry image runs in a container only once Cloudflare has prepared it for the
 * Containers runtime. A push does not do that, and neither does naming the image in a script's
 * `containers` map; an application then has nothing to start, and no instance ever exists. So before
 * the upload, ask for each pinned image's preparation (`POST /containers/image-preparations`, which
 * `wrangler deploy` makes for every named image too) and wait until it is `ready`. Idempotent: a
 * prepared image answers `ready` at once. An `error`, or one still pending at the timeout, fails the
 * upload with Cloudflare's reason, rather than a push that succeeds and passes that never start.
 */
async function preparePassImages(opts: WfpUploaderOptions, deploymentRef: string): Promise<void> {
  const images = Object.values(passImagesOf(opts) ?? {});
  if (images.length === 0) return;
  const pollMs = opts.passImagePreparation?.pollMs ?? PASS_IMAGE_PREPARATION_POLL_MS;
  const timeoutMs = opts.passImagePreparation?.timeoutMs ?? PASS_IMAGE_PREPARATION_TIMEOUT_MS;
  const url = `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}/containers/image-preparations`;
  for (const image of new Set(images)) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${opts.apiToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ image }),
      });
      const text = await res.text().catch(() => '');
      if (!res.ok) {
        const missing = res.status === 401 || res.status === 403 ? ` ${CONTAINERS_PERMISSION_HINT}.` : '';
        // The platform's own pinned image, never the pusher's bundle: a platform failure whatever the status.
        throw new DeployUploadError(
          502,
          `container passes: preparing the image '${image}' failed (${res.status}) for '${deploymentRef}':${missing} ${clip(text)}`,
        );
      }
      const body = (() => {
        try {
          return JSON.parse(text) as { result?: { status?: string; reason?: string }; status?: string; reason?: string };
        } catch {
          return {};
        }
      })();
      const preparation = body.result ?? body;
      if (preparation.status === 'ready') break;
      if (preparation.status !== 'pending') {
        throw new DeployUploadError(
          502,
          `container passes: Cloudflare could not prepare the image '${image}' for '${deploymentRef}' (${preparation.status ?? 'no status'}): ${preparation.reason ?? clip(text)}`,
        );
      }
      if (Date.now() + pollMs > deadline) {
        throw new DeployUploadError(
          502,
          `container passes: the image '${image}' is still being prepared after ${Math.round(timeoutMs / 1000)} s; push again in a few minutes`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }
}

/**
 * D-85 (#3752): the container application a pass box's Durable Object namespace is assigned. Named
 * after the namespace id, which is unique and fixed in length, so two scripts never share a name
 * however long their names are, and a re-upload of one script finds the application it made.
 */
export function passBoxApplicationName(namespaceId: string): string {
  return `substrat-passes-${namespaceId}`;
}

/**
 * D-85 (#3752): a script's container class runs nothing until a container application is assigned to
 * its Durable Object namespace ("There is no container application assigned to this Durable Object
 * namespace", the spike). So after the upload: read the pass box binding's namespace id (one call,
 * where wrangler lists every namespace in the account) and create the application for it.
 *
 * Create first. A conflict is success only when the application holding the name is bound to THIS
 * namespace: it is then the one an earlier upload of the same script made. Anything else (an
 * application of that name bound elsewhere, or none found) fails the upload, because a script whose
 * pass box has no application fails every pass at `start()` while the push reports success.
 *
 * One application per uploaded script, and version scripts are never deleted, so applications
 * accumulate with versions; reaping them is a follow-up (#3752), not this upload's job.
 */
async function ensurePassBoxApplication(opts: WfpUploaderOptions, deploymentRef: string): Promise<void> {
  await assignPassBoxApplication(opts, deploymentRef, true);
}

/**
 * #4107: make sure the pass box of a script already uploaded has its container application, and make
 * it again if the operator's cleanup reaped it. For a bind that uploads nothing: a preview bound to a
 * recorded version by naming it routes to that version's own script, whose application a cleanup at
 * `--reap-pass-applications retired` may have deleted. The same create-or-admit the upload runs, so it
 * is idempotent and a re-run changes nothing. `none`: the script supplies no pass box, so there is
 * nothing to restore.
 *
 * Run AFTER the bind has written its scope, and the cleanup re-reads the scopes after it deletes and
 * makes again any application a scope took meanwhile (`tools/pass-applications.mjs`): whichever of the
 * two acts last, the application is left in place.
 */
export async function restorePassBoxApplication(
  opts: WfpUploaderOptions,
  deploymentRef: string,
): Promise<'created' | 'present' | 'none'> {
  return assignPassBoxApplication(opts, deploymentRef, false);
}

async function assignPassBoxApplication(
  opts: WfpUploaderOptions,
  deploymentRef: string,
  required: boolean,
): Promise<'created' | 'present' | 'none'> {
  const account = `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}`;
  const auth = { authorization: `Bearer ${opts.apiToken}` };
  const fail = async (what: string, res: Response, containersApi = false): Promise<never> => {
    const body = await res.text().catch(() => '');
    // Cloudflare answers a token without the Containers permission with a bare "Authentication
    // error", which names nothing an operator can act on: say which permission it is (#3814).
    const missing = containersApi && (res.status === 401 || res.status === 403) ? ` ${CONTAINERS_PERMISSION_HINT}.` : '';
    throw new DeployUploadError(
      res.status >= 500 ? 502 : res.status,
      `container passes: ${what} failed (${res.status}) for '${deploymentRef}':${missing} ${clip(body)}`,
    );
  };
  const bound = await fetch(`${account}/workers/dispatch/namespaces/${opts.namespace}/scripts/${encodeURIComponent(deploymentRef)}/bindings`, {
    headers: auth,
  });
  if (!bound.ok) await fail('reading the script bindings', bound);
  const bindings = ((await bound.json()) as { result?: { name?: string; namespace_id?: string }[] }).result ?? [];
  const namespaceId = bindings.find((b) => b.name === PLATFORM_PASSES_BINDING)?.namespace_id;
  if (!namespaceId) {
    if (!required) return 'none';
    throw new DeployUploadError(502, `container passes: the script '${deploymentRef}' carries no ${PLATFORM_PASSES_BINDING} namespace after its upload`);
  }
  const name = passBoxApplicationName(namespaceId);
  const made = await fetch(`${account}/containers/applications`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ name, scheduling_policy: 'durable_object', durable_objects: { namespace_id: namespaceId } }),
  });
  if (made.ok) return 'created';
  if (made.status !== 409) await fail('creating the container application', made, true);
  // The name is taken: read the application holding it, paging, and admit it only if it is ours.
  for (let page = 1; page <= PASS_APPLICATION_PAGES; page += 1) {
    const listed = await fetch(`${account}/containers/applications?page=${page}&per_page=100`, { headers: auth });
    if (!listed.ok) await fail('listing container applications', listed, true);
    const apps = ((await listed.json()) as { result?: { name?: string; durable_objects?: { namespace_id?: string } }[] }).result ?? [];
    const held = apps.find((a) => a.name === name);
    if (held) {
      if (held.durable_objects?.namespace_id === namespaceId) return 'present';
      throw new DeployUploadError(
        409,
        `container passes: the application '${name}' is bound to another namespace (${held.durable_objects?.namespace_id ?? 'none'}), not '${deploymentRef}'s (${namespaceId})`,
      );
    }
    if (apps.length < 100) break;
  }
  throw new DeployUploadError(502, `container passes: creating '${name}' for '${deploymentRef}' conflicted, and no application of that name was found`);
}

/**
 * What a 401/403 from the Containers API means for the uploader: the control plane's Cloudflare
 * API token lacks the permission. Creating an application and listing them (on a 409) both need
 * Account → Containers → Edit. `scripts/secrets.mjs status` probes for it before a push does.
 */
export const CONTAINERS_PERMISSION_HINT = 'CF_API_TOKEN lacks Account → Containers → Edit (needed by D-85 container passes)';

/** How many pages of container applications a conflict is looked up through (100 each). */
const PASS_APPLICATION_PAGES = 50;

/**
 * One D1 binding to guarantee on a dispatch script — the shape `PatchScriptBindingsFn`
 * ensures and the serving upload injects (per-tenant stores, #301).
 */
export interface D1BindingSpec {
  name: string;
  /** The D1 database id (the tenant-store ledger's `ref`). */
  id: string;
}

/**
 * One R2 binding to guarantee on a dispatch script (per-tenant blob stores, #473) — the
 * exact twin of {@link D1BindingSpec}, differing only in the Cloudflare binding shape a
 * bucket takes (`bucket_name`, not `id`).
 */
export interface R2BindingSpec {
  name: string;
  /** The R2 bucket name (the blob-store ledger's `ref`). */
  bucketName: string;
}

/** A binding the patcher guarantees on a serving script — a per-tenant store (#301) or
 *  blob store (#473). Discriminated so one PATCH carries both kinds. */
export type ScriptBindingSpec =
  | ({ type: 'd1' } & D1BindingSpec)
  | ({ type: 'r2_bucket' } & R2BindingSpec);

/**
 * Ensure a set of per-tenant bindings exists on a dispatch-namespace script WITHOUT
 * redeploying it (#301/#473): attach a freshly-minted store to the vertical's serving
 * script the moment it is provisioned, between full uploads. Resolves without touching
 * Cloudflare when every wanted binding is already present.
 */
export type PatchScriptBindingsFn = (
  scriptName: string,
  ensure: ScriptBindingSpec[],
) => Promise<void>;

/** The line a refused store attach writes: a settings write would leave the script's doors naming no app. */
export const STORE_ATTACH_PROPS_UNREAD =
  'store attach refused: the script carries a door whose props its settings read does not show, and a write would leave it naming no app';

/**
 * A store attach the patcher did not write ({@link STORE_ATTACH_PROPS_UNREAD}). Nothing on the script
 * changed. The store reaches it by uploading the script again, which re-derives every store binding
 * from the ledger and gives the doors their props (`tenant-stores.ts`, `attachStoreBindings`).
 */
export class StoreAttachRefused extends ControlPlaneError {
  constructor(
    readonly script: string,
    readonly bindings: readonly string[],
  ) {
    super(409, `the store binding was not attached to '${script}': writing its settings would leave ${bindings.join(', ')} naming no app; upload the script again`);
  }
}

/** A `ScriptBindingSpec` → the Cloudflare binding object the settings endpoint wants. */
function toCfBinding(b: ScriptBindingSpec): { type: string; name: string; [k: string]: unknown } {
  return b.type === 'd1'
    ? { type: 'd1', name: b.name, id: b.id }
    : { type: 'r2_bucket', name: b.name, bucket_name: b.bucketName };
}

/**
 * A `PatchScriptBindingsFn` over the namespace's script-settings endpoint: read the
 * current bindings, add the missing ones, PATCH the set back. Additive on purpose — it
 * never removes a binding (reap-time cleanup is the ledger's job, a separate step), and
 * secrets are never round-tripped: the GET cannot return their values, so they ride
 * `keep_bindings` exactly as an in-place upload's do (#286).
 */
export function createWfpBindingsPatcher(
  opts: Pick<WfpUploaderOptions, 'accountId' | 'namespace' | 'apiToken'>,
): PatchScriptBindingsFn {
  return async (scriptName, ensure) => {
    if (ensure.length === 0) return;
    const url =
      `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}` +
      `/workers/dispatch/namespaces/${opts.namespace}/scripts/${encodeURIComponent(scriptName)}/settings`;
    const auth = { authorization: `Bearer ${opts.apiToken}` };

    const read = await fetch(url, { headers: auth });
    if (!read.ok) {
      const body = await read.text().catch(() => '');
      throw new Error(`WfP settings read failed (${read.status}) for '${scriptName}': ${clip(body)}`);
    }
    const settings = (await read.json().catch(() => ({}))) as {
      result?: { bindings?: { type: string; name: string; [k: string]: unknown }[] };
      bindings?: { type: string; name: string; [k: string]: unknown }[];
    };
    const current = settings.result?.bindings ?? settings.bindings ?? [];
    // Key "have" by (type, name): a store binding and an unrelated binding could in
    // principle share a name, and only a same-type match means "already attached".
    const have = new Set(current.map((b) => `${b.type}:${b.name}`));
    const missing = ensure.filter((b) => !have.has(`${b.type}:${b.name}`));
    if (missing.length === 0) return; // already attached — nothing to send
    // The read never answers a service binding's `props`, so writing it back would leave each door
    // the upload gave (the drain door among them) naming no app: every tenant of the script refused.
    // Nothing is written; the caller attaches the store by uploading the script again instead.
    const unread = propsUnread(current);
    if (unread.length > 0) {
      console.warn(JSON.stringify({ message: STORE_ATTACH_PROPS_UNREAD, script: scriptName, bindings: unread, stores: missing.map((b) => b.name) }));
      throw new StoreAttachRefused(scriptName, unread);
    }

    // Secrets cannot be read back, so they must not be resent (a valueless entry would
    // wipe them) — they are inherited via keep_bindings; everything else is resent as-is.
    const carried = current.filter((b) => b.type !== 'secret_text' && b.type !== 'secret_key');
    const form = new FormData();
    form.set(
      'settings',
      new Blob(
        [
          JSON.stringify({
            bindings: [...carried, ...missing.map(toCfBinding)],
            keep_bindings: ['secret_text', 'secret_key'],
          }),
        ],
        { type: 'application/json' },
      ),
      'settings.json',
    );
    const res = await fetch(url, { method: 'PATCH', headers: auth, body: form });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`WfP settings patch failed (${res.status}) for '${scriptName}': ${clip(body)}`);
    }
  };
}

/**
 * How long the content read waits for a script an upload has just written before it fails: about
 * a minute was measured on 2026-12-11, so this leaves half as much again.
 */
export const CONTENT_READ_WAIT_MS = 90_000;

/** The namespace still answers 404 for a script after `CONTENT_READ_WAIT_MS`: it is gone, not late. */
export class ScriptMissingError extends Error {}

/**
 * A `FetchVerticalModulesFn` over the namespace's script-content endpoint. The archive
 * script (one per pushed version) is the platform's bundle store — promote and backout
 * read the built modules back from it rather than requiring anyone to retain bytes.
 *
 * Cloudflare answers with `multipart/form-data` for a multi-module script and with the
 * bare module body (entrypoint named in `cf-entrypoint`) for a single-module one; both
 * shapes are handled with web-standard parsing only. In the multipart shape, a module
 * part need not carry `filename=` — the response is Cloudflare's format, not an echo of
 * the uploader's — so a part that parses as a string (not a File) is still a module.
 */
export function createWfpModulesFetcher(
  opts: Pick<WfpUploaderOptions, 'accountId' | 'namespace' | 'apiToken'> & {
    /** How long a 404 is read again for; `CONTENT_READ_WAIT_MS` unless a test shortens it. */
    contentReadWaitMs?: number;
    /** How one wait between two reads is made; a test records it instead of waiting. */
    sleep?: (ms: number) => Promise<void>;
  },
): FetchVerticalModulesFn {
  const waitMs = opts.contentReadWaitMs ?? CONTENT_READ_WAIT_MS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  return async (deploymentRef) => {
    const url =
      `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}` +
      `/workers/dispatch/namespaces/${opts.namespace}/scripts/${encodeURIComponent(deploymentRef)}/content`;
    const read = () => fetch(url, { headers: { authorization: `Bearer ${opts.apiToken}` } });
    let res = await read();
    // Cloudflare's /content answers 404 "This Worker does not exist" for about a minute after the
    // upload that wrote the script, though the script is listed: measured on TEST on 2026-12-11,
    // 50 to 70 s for a 10 MB bundle. A promote made right after its push reads inside that minute,
    // so a 404 alone is read again, with a doubling wait, until `waitMs` has been waited; then it
    // fails as it always did. Any other status fails at once.
    let delay = 1_000;
    for (let waited = 0; res.status === 404 && waited < waitMs; ) {
      await res.body?.cancel();
      const step = Math.min(delay, waitMs - waited);
      await sleep(step);
      waited += step;
      delay = Math.min(delay * 2, 15_000);
      res = await read();
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const said = `WfP content read failed (${res.status}) for '${deploymentRef}': ${clip(body)}`;
      throw res.status === 404 ? new ScriptMissingError(said) : new Error(said);
    }
    const contentType = res.headers.get('content-type') ?? '';
    if (contentType.includes('multipart/form-data')) {
      const form = await res.formData();
      const modules: VerticalBundle['modules'] = [];
      for (const [name, value] of form.entries()) {
        // A `metadata` part (if Cloudflare includes one) describes the script; it is not
        // a module and must not be re-uploaded as one.
        if (name === 'metadata') continue;
        if (value instanceof File) {
          modules.push({
            name,
            content: new Uint8Array(await value.arrayBuffer()),
            contentType: value.type || 'application/javascript+module',
          });
        } else {
          // A multipart part whose Content-Disposition carries no `filename=` is exposed
          // by the web-standard FormData parser (workerd and undici alike) as a STRING,
          // not a File. The GET /content response format is Cloudflare's choice, not an
          // echo of the filenames the uploader set, so a text module round-trips as a
          // string — carry it as a module rather than dropping it.
          modules.push({
            name,
            content: new TextEncoder().encode(value),
            contentType: 'application/javascript+module',
          });
        }
      }
      if (!modules.length) {
        // Say what actually arrived — the content-type and the received part names — so a
        // read-back that yields nothing is diagnosable from the one log line, not a source
        // trace.
        throw new Error(
          `WfP content for '${deploymentRef}' held no modules ` +
            `(content-type: ${contentType}; parts: ${[...form.keys()].join(', ') || 'none'})`,
        );
      }
      return modules;
    }
    const entry = res.headers.get('cf-entrypoint');
    if (!entry) {
      throw new Error(`WfP content for '${deploymentRef}' is single-module but names no cf-entrypoint`);
    }
    return [
      {
        name: entry,
        content: new Uint8Array(await res.arrayBuffer()),
        contentType: contentType || 'application/javascript+module',
      },
    ];
  };
}

/** How long one read of a script's bindings may take. */
const BINDINGS_READ_TIMEOUT_MS = 10_000;
/** A list this long may be a full page of a longer one, so it is not taken for the whole (`wholeList`, `tools/pass-applications.mjs`). */
const BINDINGS_LIST_LIMIT = 1000;

/**
 * A `ReadScriptBindingsFn` over the namespace's script-bindings endpoint. Anything but a whole list throws,
 * {@link ScriptMissingError} for a 404, so no answer is ever taken for a script with no bindings.
 */
export function createWfpScriptBindingsReader(
  opts: Pick<WfpUploaderOptions, 'accountId' | 'namespace' | 'apiToken'>,
): ReadScriptBindingsFn {
  return async (scriptName) => {
    const url =
      `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}` +
      `/workers/dispatch/namespaces/${opts.namespace}/scripts/${encodeURIComponent(scriptName)}/bindings`;
    const res = await fetch(url, { headers: { authorization: `Bearer ${opts.apiToken}` }, signal: AbortSignal.timeout(BINDINGS_READ_TIMEOUT_MS) });
    if (res.status === 404) throw new ScriptMissingError(`the namespace answers no script '${scriptName}'`);
    if (!res.ok) throw new Error(`WfP bindings read failed (${res.status}) for '${scriptName}': ${clip(await res.text().catch(() => ''))}`);
    const body = (await res.json()) as { success?: unknown; result?: unknown; result_info?: { total_pages?: number | null; total_count?: number | null; cursor?: unknown } | null } | null;
    if (body?.success === false || !Array.isArray(body?.result)) throw new Error(`WfP bindings read for '${scriptName}' answered no list`);
    const info = body.result_info;
    if ((info?.total_pages ?? 1) > 1 || (info?.total_count ?? 0) > body.result.length || info?.cursor || body.result.length >= BINDINGS_LIST_LIMIT) {
      throw new Error(`WfP bindings read for '${scriptName}' answered part of its list`);
    }
    return body.result as unknown[];
  };
}

/**
 * Delete a script from the dispatch namespace (D-83, #3530): `DELETE …/scripts/<name>?force=true`.
 * `force` because a vertical's script defines its own Durable Object classes, and Cloudflare refuses
 * to delete a script with a class unless told to delete the class and its storage with it. That is
 * the point of the call, and why it is only ever reached past `environmentScriptDeleteRefusal`, which
 * establishes that nothing on the script is still wanted. A 404 is `deleted: false`: a delete that
 * landed before a crash is retried to the same answer.
 */
export function createWfpScriptDeleter(
  opts: Pick<WfpUploaderOptions, 'accountId' | 'namespace' | 'apiToken'>,
): DeleteVerticalScriptFn {
  return async (scriptName) => {
    const url =
      `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}` +
      `/workers/dispatch/namespaces/${opts.namespace}/scripts/${encodeURIComponent(scriptName)}?force=true`;
    const res = await fetch(url, { method: 'DELETE', headers: { authorization: `Bearer ${opts.apiToken}` } });
    if (res.status === 404) return { deleted: false };
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`WfP script delete failed (${res.status}) for '${scriptName}': ${clip(body)}`);
    }
    return { deleted: true };
  };
}
