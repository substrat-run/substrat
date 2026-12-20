import {
  z,
  APP_INSTALL_CHOICE_REASON,
  errorCodeOf,
  moduleManifest,
  SIGN_IN_PROVIDER_SETTING,
  signInSetupOf,
  usesInstallerSetup,
  type AppInstallAnswer,
  type AppInstallChoiceNeeded,
  type AppInstallRequest,
  type AppUpdateAnswer,
  type AppUpdateRequest,
  type PrincipalId,
  type ScopeId,
} from '@substrat-run/contracts';
import { issuerRefusal } from '@substrat-run/oidc-rp/discovery';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import type { ModelPurpose } from '@substrat-run/model-providers';
import { homeScopeAmong, isHomeScopeCandidate } from '@substrat-run/kernel';
import {
  appConfigOf,
  bindContractsStep,
  bindPeopleMasterStep,
  defaultHostnameOn,
  installChoiceIn,
  installChoicesOn,
  installEntitlements,
  provisionOnPlane,
  reconcileSurfacesOnPlane,
  slugify,
  updateOnPlane,
  type InstallCandidate,
  type InstallStepName,
  type RunInstallStep,
  type TenantPlane,
} from './app-install.js';

/**
 * #4599: an install and an update made from a person's CLI sign-in, through the sequence the
 * dashboard runs for its Install and Update buttons (`app-install.ts`), so both meet the same
 * refusals. What differs is who answers a question the sequence cannot: in the dashboard a form asks
 * it; here nobody can be asked, so an install that needs a choice it was not given is refused before
 * anything is made, naming the field that makes it and the installs it may name.
 *
 * Judged up front, beyond what the dashboard's install route judges:
 *  - only an app the workspace owns, with a version on its prod channel;
 *  - the settings: a key the app does not declare, a required one left empty, a model not listed;
 *  - sign-in: an install nobody could sign in to is refused, with the settings that give it one;
 *  - the people master and the contract uses, where the workspace has several installs to choose from
 *    or none to take its people from.
 *
 * The owner seat is reserved for the person's address their issuer verified (#3723), never one in the
 * request, so the person who ran the command signs in to the new install as its owner straight away.
 * The answer says whether the app's deployment reserved it: one that cannot opens the seat to the
 * first sign-in instead, and the answer says `none`.
 *
 * An app has one install per workspace (K-64). Where it has one already, an active one is refused,
 * pointing at `substrat update`; one an earlier attempt left provisioning is finished in place, under
 * its own id and name, since every step converges (K-31). Retrying a failed install is running it again.
 *
 * The settings ride the provision call and are then delivered to the running install, as the
 * dashboard's Environment tab delivers them, because a deployment may take its settings only that way.
 * A delivery that fails leaves the install standing and is named among its problems.
 */

/** A refusal of the request itself, before or while the sequence ran. `carried` rides the problem document. */
export class PersonInstallRefused extends Error {
  constructor(
    readonly code: 'not_found' | 'conflict' | 'validation_failed',
    message: string,
    readonly carried?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'PersonInstallRefused';
  }
}

export interface PersonInstallDeps {
  /** The plane as the tenant, minted for the person, so every write names them. */
  plane: TenantPlane;
  versionManifest(slug: string, versionId: string): Promise<string | null>;
  /** The workspace's slug: a bare app name is looked up as `<slug>/<name>`. */
  tenantSlug: string;
  /** The domain an install's hostname is minted under; the sequence's own default when absent. */
  baseDomain?: string | undefined;
  /** Whether a model id is one the platform lists for a setting of `purpose` (D-102). Absent, a model setting is refused rather than unjudged. */
  selectableModel?: ((id: string, purpose: ModelPurpose) => boolean) | undefined;
  /** The waits before a settings delivery is tried again, riding out the new install's cold start. */
  configureRetryDelaysMs?: readonly number[] | undefined;
}

const CONFIGURE_RETRY_DELAYS_MS: readonly number[] = [750, 2500];

/** Deliver the settings to the just-provisioned install, retrying only what a cold start answers (0, 5xx but 501). */
async function deliverSettings(plane: TenantPlane, scopeId: ScopeId, entries: Array<{ key: string; value: string }>, delays: readonly number[]): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await plane.configureInstance(scopeId, entries);
      return;
    } catch (e) {
      const transient = e instanceof ControlPlaneError && (e.status === 0 || (e.status >= 500 && e.status !== 501));
      const delay = delays[attempt];
      if (!transient || delay === undefined) throw e;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

const installDeclarations = z.object({
  envSpec: moduleManifest.shape.envSpec,
  requires: moduleManifest.shape.requires,
});

export async function personInstallFor(
  deps: PersonInstallDeps,
  input: { request: AppInstallRequest; appScopeId: ScopeId; owner: PrincipalId; ownerEmail: string },
): Promise<AppInstallAnswer> {
  const { plane } = deps;
  const { request } = input;
  const catalog = await plane.listCatalog();
  const app = catalog.find((v) => v.owned && (v.slug === request.vertical || v.slug === `${deps.tenantSlug}/${request.vertical}`));
  if (!app) throw new PersonInstallRefused('not_found', `no app '${request.vertical}' that this workspace owns`);
  if (app.installsBlocked) throw new PersonInstallRefused('conflict', 'new installs of this app are blocked');
  const prod = (await plane.listChannels(app.slug, 'throw')).find((ch) => ch.channel === 'prod');
  if (!prod) throw new PersonInstallRefused('conflict', `'${app.slug}' has no version on its prod channel: promote one first`);

  // K-64: the app's home scope in this workspace, if it has one, decides between a new install,
  // finishing one an earlier attempt left provisioning, and a refusal.
  const home = homeScopeAmong((await plane.listLiveScopes()).filter((s) => s.vertical === app.slug));
  const resumeBinding = home?.status === 'active' && home.verticalVersionId === null;
  if (home && !resumeBinding && home.status !== 'provisioning') {
    throw new PersonInstallRefused(
      'conflict',
      home.status === 'active'
        ? `this workspace has '${app.slug}' installed already, as ${home.id} (${home.name}): \`substrat update ${home.id}\` moves it to the prod version`
        : `this workspace's install of '${app.slug}', ${home.id} (${home.name}), is ${home.status}`,
    );
  }
  const appScopeId = (home?.id as ScopeId | undefined) ?? input.appScopeId;

  // The catalog follows the latest push, which may never be promoted.
  const json = await deps.versionManifest(app.slug, prod.versionId);
  let declarations;
  try {
    declarations = installDeclarations.parse(json && JSON.parse(json));
  } catch {
    throw new PersonInstallRefused('conflict', `Cannot read the settings declared by the prod version of '${app.slug}'.`);
  }
  const spec = declarations.envSpec ?? [];
  if (usesInstallerSetup(app.slug, app.provides, spec)) {
    throw new PersonInstallRefused('conflict', 'Please install this issuer from the dashboard, which confirms its administrator.');
  }
  const config = Object.fromEntries(Object.entries(request.config ?? {}).filter(([, v]) => v.trim() !== ''));
  const undeclared = Object.keys(request.config ?? {}).filter((k) => !spec.some((s) => s.key === k));
  if (undeclared.length > 0) {
    throw new PersonInstallRefused('validation_failed', `'${app.slug}' declares no setting ${undeclared.join(', ')}${spec.length ? `; it declares ${spec.map((s) => s.key).join(', ')}` : ''}`);
  }
  const missing = spec.filter((s) => s.required && !s.default && !config[s.key]).map((s) => s.key);
  if (missing.length > 0) {
    throw new PersonInstallRefused('validation_failed', `'${app.slug}' needs ${missing.join(', ')}: pass ${missing.map((k) => `--config ${k}=…`).join(' ')}`);
  }
  for (const s of spec) {
    const value = config[s.key];
    if (s.kind !== 'model' || !value) continue;
    // A model setting names its purpose, chat where it names none (D-102): a chat model never fills an embedding setting.
    const purpose = s.purpose ?? 'chat';
    if (s.secret || !deps.selectableModel?.(value, purpose)) {
      throw new PersonInstallRefused('validation_failed', `${s.key} must be a listed ${purpose === 'embeddings' ? 'embedding' : 'chat'} model`);
    }
  }

  // Sign-in: the dashboard's form chooses an issuer; here the app's own settings must give it one.
  const signIn = signInSetupOf({ envSpec: spec, delivered: config, identity: null, issuerRefusal });
  if (signIn.state === 'unconfigured') {
    throw new PersonInstallRefused(
      'conflict',
      `${signIn.reason} Pass its sign-in with --config ${SIGN_IN_PROVIDER_SETTING}=oidc --config OIDC_ISSUER=<issuer>, or install it from the dashboard to choose an issuer.`,
    );
  }
  if (signIn.state === 'not-applicable' && (declarations.requires ?? []).includes('oidc-issuer')) {
    throw new PersonInstallRefused('conflict', `'${app.slug}' takes its sign-in from an issuer it is registered at: install it from the dashboard, which chooses one`);
  }

  // The choices the install form offers, refused here when the request leaves one open.
  const choices = await installChoicesOn(plane, app.slug);
  if (choices.contracts.refusal) throw new PersonInstallRefused('conflict', choices.contracts.refusal);
  const { master, candidates } = choices.people;
  if (request.peopleMaster && !candidates.some((c) => c.scopeId === request.peopleMaster)) {
    throw new PersonInstallRefused(
      'validation_failed',
      master
        ? `--people-master ${request.peopleMaster} is no install of '${master}' in this workspace${candidates.length ? `: name one of ${candidates.map((c) => `${c.scopeId} (${c.name})`).join(', ')}` : ''}`
        : `'${app.slug}' takes its people from no other app, so it takes no --people-master`,
    );
  }
  if (master && candidates.length === 0) {
    throw new PersonInstallRefused('conflict', `'${app.slug}' takes its people from '${master}', which this workspace has not installed: install it first`);
  }
  if (master && candidates.length > 1 && !request.peopleMaster) {
    throw choiceNeeded('peopleMaster', '--people-master', `'${app.slug}' takes its people from '${master}', which this workspace has ${candidates.length} installs of`, candidates);
  }
  if (choices.contracts.plugin && choices.contracts.hosts.length > 1 && !request.host) {
    throw choiceNeeded('host', '--host', `'${app.slug}' is a plugin that ${choices.contracts.hosts.length} installs here could host`, choices.contracts.hosts);
  }
  for (const use of choices.contracts.uses) {
    if (use.candidates.length > 1 && !request.uses?.[use.contract]) {
      throw choiceNeeded(`uses.${use.contract}`, `--use ${use.contract}=<scopeId>`, `'${app.slug}' uses ${use.contract}, which ${use.candidates.length} installs here offer`, use.candidates);
    }
  }
  const contracts = request.host || request.uses ? { ...(request.host ? { host: request.host } : {}), ...(request.uses ? { uses: request.uses } : {}) } : undefined;
  const choice = await installChoiceIn(plane, plane.tenantId, app.slug, { peopleMaster: request.peopleMaster, contracts }, 'strict');
  if (choice.refused) throw new PersonInstallRefused('conflict', `${choice.refused.code}: ${choice.refused.message}`);

  const tenant = await plane.getTenant();
  // A resumed install keeps the name it was given: its scope slug, and so its hostname, derive from it.
  const name = home?.name ?? request.name ?? app.name;
  let at: InstallStepName = 'directory';
  const problems: string[] = [];
  const step: RunInstallStep = async (s, fn) => {
    at = s;
    try {
      return await fn();
    } catch (e) {
      if (s === 'people' || s === 'contracts' || s === 'hostname') problems.push(e instanceof Error ? e.message : String(e));
      throw e;
    }
  };
  let hostname: string | null;
  let ownerAddressReserved = false;
  const appConfig = appConfigOf(spec, config);
  try {
    ({ hostname, ownerAddressReserved = false } = await provisionOnPlane(
      plane,
      {
        appScopeId,
        expectedProdVersionId: prod.versionId,
        resumeBinding,
        verticalSlug: app.slug,
        name,
        appEntitlements: installEntitlements(app.slug, app.entitlements),
        ...(deps.baseDomain ? { baseDomain: deps.baseDomain } : {}),
        ...(tenant?.name ? { teamHandle: slugify(tenant.name), tenantName: tenant.name } : {}),
        ...(appConfig.length > 0 ? { appConfig } : {}),
        owner: input.owner,
        ownerEmail: input.ownerEmail,
      },
      step,
    ));
  } catch (e) {
    if (errorCodeOf(e) === 'conflict') throw e;
    const why = e instanceof Error ? e.message : String(e);
    const message = `the install ${appScopeId} of '${app.slug}' stopped at its ${at} step: ${why}; run the same command again to finish it`;
    throw e instanceof ControlPlaneError ? new ControlPlaneError(e.status, message, e.probe, { body: e.body, cause: e }) : new Error(message, { cause: e });
  }
  if (appConfig.length > 0) {
    await deliverSettings(plane, appScopeId, appConfig.map(({ key, value }) => ({ key, value })), deps.configureRetryDelaysMs ?? CONFIGURE_RETRY_DELAYS_MS).catch((e: unknown) => {
      const cause = e instanceof Error ? e.message : String(e);
      problems.push(
        e instanceof ControlPlaneError && e.status === 501
          ? `the settings rode the install, but the app's deployment takes no settings while it runs (${cause})`
          : `the settings rode the install but were not delivered to it while it runs: ${cause}`,
      );
    });
  }
  await bindPeopleMasterStep(plane, appScopeId, step, choice.peopleMaster as ScopeId | undefined);
  await bindContractsStep(plane, appScopeId, step, choice.contracts);
  return {
    app_scope_id: appScopeId,
    name,
    vertical: app.slug,
    hostname: hostname ?? null,
    status: 'active',
    ownerSeat: resumeBinding ? 'unknown' : ownerAddressReserved ? 'reserved' : 'none',
    problems,
  };
}

export async function personUpdateFor(
  deps: Pick<PersonInstallDeps, 'plane' | 'baseDomain'>,
  input: { appScopeId: ScopeId; request: AppUpdateRequest },
): Promise<AppUpdateAnswer> {
  const { plane } = deps;
  const scope = (await plane.listActiveScopes()).find((s) => s.id === input.appScopeId);
  if (!scope?.vertical || !isHomeScopeCandidate(scope)) {
    throw new PersonInstallRefused('not_found', `no install ${input.appScopeId} in this workspace`);
  }
  if (scope.verticalVersionId === null) {
    throw new PersonInstallRefused('conflict', `This install is unfinished. Rerun \`substrat install ${scope.vertical}\` before updating it.`);
  }
  // The bind route refuses a move that breaks another install's imports (#1756) unless acknowledged,
  // with the listing a promote's refusal carries; it is relayed as it is.
  const result = await updateOnPlane(plane, {
    appScopeId: input.appScopeId,
    verticalSlug: scope.vertical,
    snapshot: input.request.snapshot,
    acknowledge: input.request.acknowledge,
  });
  const hostname = await defaultHostnameOn(plane, input.appScopeId);
  // A newer version may declare a surface the install has no URL for yet. Best-effort: the version moved.
  await reconcileSurfacesOnPlane(plane, { appScopeId: input.appScopeId, verticalSlug: scope.vertical, baseDomain: deps.baseDomain }).catch(() => {});
  return { app_scope_id: input.appScopeId, ...result, hostname };
}

function choiceNeeded(field: string, flag: string, why: string, candidates: InstallCandidate[]): PersonInstallRefused {
  const carried: AppInstallChoiceNeeded = { reason: APP_INSTALL_CHOICE_REASON, field, candidates };
  const listed = candidates.map((c) => `${c.scopeId} (${c.name})`).join(', ');
  return new PersonInstallRefused('conflict', `${why}: pass ${flag.includes('<') ? flag : `${flag} <scopeId>`}, one of ${listed}`, carried);
}
