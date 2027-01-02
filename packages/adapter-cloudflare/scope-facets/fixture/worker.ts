/**
 * The fixture script: platform code only. Its scope class is the supervisor, and the app's code
 * (`facet.ts`, bundled by the suite's config) arrives as a var holding text, never imported here.
 * `ScratchDO` is a plain object whose storage the fence tests fill by hand.
 */
import { DurableObject } from 'cloudflare:workers';
import { LOCAL_SERVE_MARKER, LOCAL_SERVE_MARKER_VAR, type RelayAnswer, type RelayEnvelope, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ControlPlaneDO } from '../../src/control-plane-do.js';
import { defineDeliveryBrokerDO } from '../../src/delivery-broker-do.js';
import { definePlatformDeliveryBrokerDO } from '../../src/delivery-broker-platform.js';
import { defineEgressGate, EGRESS_CALLER_HEADER, EGRESS_CLAIMED_TENANT_HEADER, type EgressGateLine } from '../../src/egress-gate.js';
import type { EgressRateKey } from '@substrat-run/contracts/egress-gate';
import { EGRESS_APP, EGRESS_PLATFORM_HOST } from './egress.js';
import { CloudflareScopeHost } from '../../src/host.js';
import { defineScopeSupervisorDO, type ScopeSupervisorEnv } from '../../src/scope-supervisor-do.js';
import { definePluginScopeDO } from '../../src/plugin-scope.js';
import { defineScopeDO, type ScopeDoEnv } from '../../src/scope-do.js';
import { MODULES, permissions, typedPermissions } from './module.js';
import { defineScopeSweeperDO, type ScopeAlarmWork, type ScopePurgeAnswer } from '../../src/scope-sweeper-do.js';
import { PLATFORM_MODULES, platformPermissions } from './platform-module.js';
import { routesDispatch } from './routes-isolate.js';
import { FIRST_DUE_MODULES } from './first-due-module.js';
import { PIN_MODULES } from './pin-module.js';

export interface FixtureEnv extends ScopeSupervisorEnv {
  /** The inert facet bundle (`facet.ts`, bundled), as text. */
  FACET_BUNDLE: string;
  SCOPE: DurableObjectNamespace;
  SCRATCH: DurableObjectNamespace;
  /** #3466: the platform-reach facet bundle (`platform-facet.ts`, bundled), as text. */
  PLATFORM_FACET_BUNDLE: string;
  PLATFORM_SCOPE: DurableObjectNamespace;
  /** #3535: a plugin's scopes; with the platform's calls held to their signature; and with little time and room. */
  PLUGIN_SCOPE: DurableObjectNamespace;
  SIGNED_PLUGIN_SCOPE: DurableObjectNamespace;
  TIGHT_PLUGIN_SCOPE: DurableObjectNamespace;
  FACET_BROKER: DurableObjectNamespace;
  FACET_SWEEPER: DurableObjectNamespace;
  /** #3466: the same supervised scope as `PLATFORM_SCOPE`, handing off only under a mode a kick gave it. */
  UNCONFIRMED_SCOPE: DurableObjectNamespace;
  /** #3466: a standalone script's supervised scope, with no control plane configured. */
  STANDALONE_SCOPE: DurableObjectNamespace;
  /** #3466: handing off on every commit with the platform credential and no control plane, nothing else. */
  CREDENTIAL_ONLY_SCOPE: DurableObjectNamespace;
  /** #3466: the same, with a local serve's marker, as `substrat serve` runs a supervised broker. */
  LOCAL_SERVE_SCOPE: DurableObjectNamespace;
  /** A supervised scope whose permission checks read the directory (`FACET_DIRECTORY`) through its supervisor. */
  DIRECTORY_SCOPE: DurableObjectNamespace;
  /** The directory those checks read: the platform's own class. */
  FACET_DIRECTORY: DurableObjectNamespace;
  /** A supervised scope whose supervisor has a scope-work dataset bound (`scopeWorkPoints`). */
  SCOPE_WORK_SCOPE: DurableObjectNamespace;
  /** K-63: a supervised scope whose supervisor reads the profile copy for its facet (`PeopleScopeDO`). */
  PEOPLE_SCOPE: DurableObjectNamespace;
  /** A supervised scope whose facet's network is the egress gate (`FixtureGate`). */
  EGRESS_SCOPE: DurableObjectNamespace;
  /** Track B (`scope-facet-move.ts`): the fixture app as the object form, beside the supervisor `SCOPE`. */
  OBJECT_SCOPE: DurableObjectNamespace;
  /** The platform's delivery broker in the app that runs both classes. */
  TWO_CLASS_BROKER: DurableObjectNamespace;
  /** The same, with the move switch off. */
  OBJECT_SCOPE_OFF: DurableObjectNamespace;
  /** The same, switch on, whose wake copies one small page of a move and pauses (`ObjectScopePagedDO`). */
  OBJECT_SCOPE_PAGED: DurableObjectNamespace;
  /** The same, switch on, whose wake's claim is leased for a moment (`ObjectScopeShortLeaseDO`). */
  OBJECT_SCOPE_SHORT_LEASE: DurableObjectNamespace;
  /** The same, switch on, whose wake judges a move against a 4 KB object limit (`ObjectScopeSmallLimitDO`). */
  OBJECT_SCOPE_SMALL_LIMIT: DurableObjectNamespace;
  /** The same, switch on, whose call waits a moment for a rollback's route back (`ObjectScopeQuickRouteBackDO`). */
  OBJECT_SCOPE_QUICK_ROUTE_BACK: DurableObjectNamespace;
  /** The same, switch on, whose wake holds the scope's calls for 50 ms at most (`ObjectScopeShortHoldDO`). */
  OBJECT_SCOPE_SHORT_HOLD: DurableObjectNamespace;
  /** The same, switch on, whose wake wipes a copy left unserved after 200 ms (`ObjectScopeKeptCopyDO`). */
  OBJECT_SCOPE_KEPT_COPY: DurableObjectNamespace;
  /** The same, switch on, with signals for reads on, moving into `SIGNALS_SCOPE` (`ObjectSignalsScopeDO`). */
  OBJECT_SIGNALS_SCOPE: DurableObjectNamespace;
  /** The typed twin (`typed-facet.ts`, bundled), as text, its supervisor and its object form. */
  TYPED_FACET_BUNDLE: string;
  OLDER_FACET_BUNDLE: string;
  OLDER_FACET_SCOPE: DurableObjectNamespace;
  /** 25d A: the app's routes facet (`routes-facet.ts`, bundled), as text. */
  ROUTES_FACET_BUNDLE: string;
  TYPED_SCOPE: DurableObjectNamespace;
  TYPED_OBJECT_SCOPE: DurableObjectNamespace;
  /** #4361 row 9: the fixture app supervised with signals for reads on (`SignalsScopeDO`). */
  SIGNALS_SCOPE: DurableObjectNamespace;
  /** The fixture app under a pre-arm no test outlasts (`HeldScopeDO`). */
  HELD_SCOPE: DurableObjectNamespace;
  /** `alarm-writes.test.ts`: the fixture app under a short pre-arm, its alarm runs noted (`AlarmLogScopeDO`). */
  ALARM_LOG_SCOPE: DurableObjectNamespace;
}

/** Short, so a test sees the pre-armed alarm fire; production's default is `DEFAULT_PREARM_MS`. */
export const FIXTURE_PREARM_MS = 400;

const fixtureScope = {
  code: (env) => ({
    mainModule: 'facet.js',
    modules: { 'facet.js': (env as FixtureEnv).FACET_BUNDLE },
    compatibilityDate: '2026-07-01',
    compatibilityFlags: ['nodejs_compat'],
  }),
  app: 'facets-fixture',
  forward: ['probe', 'hold', 'claimTenant', 'facetAdmits', 'holdAlarms', 'storageDigest', 'rowsTallied', 'failDestroy', 'wakeAnswer'],
} satisfies Parameters<typeof defineScopeSupervisorDO>[0];

export const ScopeDO = defineScopeSupervisorDO({ ...fixtureScope, prearmMs: FIXTURE_PREARM_MS });

/**
 * The same scope for a suite that reads the alarm between steps: its pre-arm is one no test outlasts,
 * so the alarm fires only when a test runs it, however slow the runner. With `FIXTURE_PREARM_MS` a
 * stalled step let it fire by itself, between a test's read and what the read was taken to mean.
 */
export const HELD_PREARM_MS = 60_000;
export const HeldScopeDO = defineScopeSupervisorDO({
  ...fixtureScope,
  prearmMs: HELD_PREARM_MS,
  forward: [...fixtureScope.forward, 'holdUntilReleased', 'release'],
});

/** The fixture app over scope code that predates the held transfer routes (`older-facet.ts`). */
export const OlderFacetScopeDO = defineScopeSupervisorDO({
  ...fixtureScope,
  code: (env) => ({
    mainModule: 'facet.js',
    modules: { 'facet.js': (env as FixtureEnv).OLDER_FACET_BUNDLE },
    compatibilityDate: '2026-07-01',
    compatibilityFlags: ['nodejs_compat'],
  }),
  prearmMs: FIXTURE_PREARM_MS,
});

/**
 * `alarm-writes.test.ts`: the fixture scope under `FIXTURE_PREARM_MS`, whose every alarm run notes how
 * the runtime called it (a first run or a retry, and which) in its own storage before it runs.
 */
export class AlarmLogScopeDO extends ScopeDO {
  async alarm(info?: AlarmInvocationInfo): Promise<void> {
    const kv = this.ctx.storage.kv;
    kv.put('fixture:alarm-runs', [...(kv.get<unknown[]>('fixture:alarm-runs') ?? []), { isRetry: info?.isRetry ?? false, retryCount: info?.retryCount ?? 0 }]);
    await this.ctx.storage.sync();
    await (ScopeDO.prototype as unknown as { alarm(this: unknown, info?: AlarmInvocationInfo): Promise<void> }).alarm.call(this, info);
  }
}

export class ScratchDO extends DurableObject {}

/** #4361 row 9: the same supervised scope with signals for reads on, as the uploader binds `SUBSTRAT_READ_SIGNALS=on` on an app's script. */
export class SignalsScopeDO extends ScopeDO {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, { ...env, SUBSTRAT_READ_SIGNALS: 'on' });
  }
}

/**
 * Track B (`scope-facet-move.ts`): the fixture app as the object form, the class every scope runs
 * as today, in an app that runs both: `SCOPE`'s supervisor is the class a scope moves into, under a
 * class name of its own, so the same scope id names one object in each. The move switch is on.
 */
const ObjectFormBase = defineScopeDO(MODULES, {}, { permissions });
export class ObjectScopeDO extends ObjectFormBase {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, { ...env, SUBSTRAT_SCOPE_FACET_MOVE: 'on', SCOPE_SUPERVISED: env.SCOPE } as ScopeDoEnv);
  }
}
/**
 * The platform's broker in that app, with its two bindings as an upload would name them: the object
 * form as `SCOPE`, the supervisor class beside it.
 */
export class TwoClassBrokerDO extends definePlatformDeliveryBrokerDO() {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, {
      ...env,
      SCOPE: env.OBJECT_SCOPE,
      SCOPE_SUPERVISED: env.SCOPE,
      CONTROL_PLANE_URL: PLATFORM_CONTROL_PLANE_URL,
      PLATFORM_SECRET: PLATFORM_FIXTURE_SECRET,
    });
  }
}
/** The typed twin: a home type with a `room` child, as the supervisor and as the object form. */
export const TypedScopeDO = defineScopeSupervisorDO({
  code: (env) => ({
    mainModule: 'facet.js',
    modules: { 'facet.js': (env as FixtureEnv).TYPED_FACET_BUNDLE },
    compatibilityDate: '2026-07-01',
    compatibilityFlags: ['nodejs_compat'],
  }),
  app: 'facets-typed',
  prearmMs: FIXTURE_PREARM_MS,
});
export class TypedObjectScopeDO extends defineScopeDO(MODULES, {}, { permissions: typedPermissions }) {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, { ...env, SUBSTRAT_SCOPE_FACET_MOVE: 'on', SCOPE_SUPERVISED: env.TYPED_SCOPE } as ScopeDoEnv);
  }
}

/**
 * Row 27 step 4: the object form whose wake has no copy budget and 512-byte pages, so each wake copies
 * one page of a registered move and pauses: the fixture's two notes stand for a scope too large for
 * one wake.
 */
export class ObjectScopePagedDO extends defineScopeDO(MODULES, {}, { permissions, facetMoveWake: { budgetMs: 0, maxBytes: 512 } }) {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, { ...env, SUBSTRAT_SCOPE_FACET_MOVE: 'on', SCOPE_SUPERVISED: env.SCOPE } as ScopeDoEnv);
  }
}

/**
 * The object form whose wake copies 512-byte pages under a transition claim leased for a moment
 * (`move-wake-reset.test.ts`): a wake reset in the middle of its copy leaves a claim that lapses within
 * the test, as a wake's own lease lapses in production.
 */
export class ObjectScopeShortLeaseDO extends defineScopeDO(MODULES, {}, { permissions, facetMoveWake: { maxBytes: 512, claimLeaseMs: 300 } }) {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, { ...env, SUBSTRAT_SCOPE_FACET_MOVE: 'on', SCOPE_SUPERVISED: env.SCOPE } as ScopeDoEnv);
  }
}

/**
 * The object form whose wake judges a move against an object limit of 4 KB (`move-try-bound.test.ts`),
 * so every scope is too large to move: the up-front size refusal, with no large data.
 */
export class ObjectScopeSmallLimitDO extends defineScopeDO(MODULES, {}, { permissions, facetMoveWake: { maxBytes: 512, objectLimitBytes: 4096 } }) {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, { ...env, SUBSTRAT_SCOPE_FACET_MOVE: 'on', SCOPE_SUPERVISED: env.SCOPE } as ScopeDoEnv);
  }
}

/**
 * The object form whose call waits 60 ms, not `FACET_ROUTE_BACK_WAIT_MS`, for the run holding the claim to move a
 * rollback's route back (`rollback-route-on-call.test.ts`), so a test of the refusal after the wait need not
 * wait the production bound.
 */
export class ObjectScopeQuickRouteBackDO extends defineScopeDO(MODULES, {}, { permissions, facetMoveWake: { routeBackWaitMs: 60 } }) {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, { ...env, SUBSTRAT_SCOPE_FACET_MOVE: 'on', SCOPE_SUPERVISED: env.SCOPE } as ScopeDoEnv);
  }
}

/**
 * The object form whose wake holds the calls for 50 ms, not `FACET_MOVE_CALL_HOLD_MS` (`move-rounds.test.ts`), so a
 * window longer than the hold need not outlast the production bound.
 */
export class ObjectScopeShortHoldDO extends defineScopeDO(MODULES, {}, { permissions, facetMoveWake: { holdCallsMs: 50 } }) {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, { ...env, SUBSTRAT_SCOPE_FACET_MOVE: 'on', SCOPE_SUPERVISED: env.SCOPE } as ScopeDoEnv);
  }
}

/**
 * The object form whose wake wipes a copy left unserved after `KEPT_COPY_TEST_MS`, not `KEPT_COPY_MS`
 * (`kept-copy.test.ts`), so the timer's end need not wait the production window.
 */
/**
 * `read-signals-moved.test.ts`: the object form with signals for reads on, whose supervisor class is `SIGNALS_SCOPE`,
 * so a page's socket can be open on the copy a move seals, and on the supervisor a rollback seals.
 */
export class ObjectSignalsScopeDO extends defineScopeDO(MODULES, {}, { permissions }) {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, { ...env, SUBSTRAT_SCOPE_FACET_MOVE: 'on', SUBSTRAT_READ_SIGNALS: 'on', SCOPE_SUPERVISED: env.SIGNALS_SCOPE } as ScopeDoEnv);
  }
}

export const KEPT_COPY_TEST_MS = 200;
/** Set on `globalThis` by `kept-copy.test.ts` to turn `ObjectScopeKeptCopyDO`'s move switch off: a registered move that cannot run. */
export const KEPT_COPY_SWITCH_OFF = Symbol.for('substrat.test.kept-copy-switch-off');
export class ObjectScopeKeptCopyDO extends defineScopeDO(MODULES, {}, { permissions, facetMoveWake: { keptCopyMs: KEPT_COPY_TEST_MS } }) {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    const own = { ...env, SCOPE_SUPERVISED: env.SCOPE } as ScopeDoEnv;
    Object.defineProperty(own, 'SUBSTRAT_SCOPE_FACET_MOVE', {
      get: () => ((globalThis as Record<symbol, unknown>)[KEPT_COPY_SWITCH_OFF] === true ? 'off' : 'on'),
      enumerable: true,
    });
    super(ctx, own);
  }
}

/** The same object form with the supervisor class bound and the move switch off, as it ships. */
export class ObjectScopeOffDO extends ObjectFormBase {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, { ...env, SCOPE_SUPERVISED: env.SCOPE } as ScopeDoEnv);
  }
}

/**
 * #3466: a supervised scope given every platform switch a facet now reaches through its supervisor,
 * as an upload would give the scope class: a delivery broker handed off to on every commit
 * (`always`), purges due by event with a sweeper to ask, and the control plane's origin and secret
 * for its K-69 kick. The origin is never reached: the suite answers `fetch` itself. Its own app name,
 * so its facets never share a loader isolate with `ScopeDO`'s, whose bundle is another.
 */
export const PLATFORM_APP = 'facets-platform';
export const PLATFORM_CONTROL_PLANE_URL = 'https://control-plane.facets.test';
export const PLATFORM_FIXTURE_SECRET = 'facets-fixture-secret';
const PlatformBase = defineScopeSupervisorDO({
  code: (env) => ({
    mainModule: 'facet.js',
    modules: { 'facet.js': (env as FixtureEnv).PLATFORM_FACET_BUNDLE },
    compatibilityDate: '2026-07-01',
    compatibilityFlags: ['nodejs_compat'],
  }),
  app: PLATFORM_APP,
  prearmMs: FIXTURE_PREARM_MS,
  forward: ['reach', 'walk', 'misuse', 'wakeNow', 'wakeWithout', 'wakeDue', 'backdate', 'purgeAlarm', 'handoffNow', 'brokerAt', 'brokerAsk'],
});
export class PlatformScopeDO extends PlatformBase {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, {
      ...env,
      SUBSTRAT_VERTICAL: PLATFORM_APP,
      SUBSTRAT_DELIVERY_BROKER: env.FACET_BROKER,
      SUBSTRAT_DELIVERY_HANDOFF: 'always',
      SUBSTRAT_PURGE_DUE: 'event',
      SWEEPER: env.FACET_SWEEPER,
      CONTROL_PLANE_URL: PLATFORM_CONTROL_PLANE_URL,
      PLATFORM_SECRET: PLATFORM_FIXTURE_SECRET,
    } as FixtureEnv);
  }
}

/**
 * #3535: the scopes of a plugin inside the fixture app (`plugin-scope.test.ts`), in a script whose env turns on
 * everything the platform gives a supervised scope, so what the class leaves out is left out by the class.
 * The plugin is the platform-reach facet, whose modules the app (`OBJECT_SCOPE`) does not hold.
 */
const everySwitch = (env: FixtureEnv) => ({
  ...env,
  SUBSTRAT_DELIVERY_BROKER: env.FACET_BROKER,
  SUBSTRAT_DELIVERY_HANDOFF: 'always',
  SUBSTRAT_PURGE_DUE: 'event',
  SUBSTRAT_FACET_EGRESS: 'gate',
  SWEEPER: env.FACET_SWEEPER,
  CONTROL_PLANE_URL: PLATFORM_CONTROL_PLANE_URL,
  PLATFORM_SECRET: PLATFORM_FIXTURE_SECRET,
});
const PluginBase = definePluginScopeDO({ app: 'facets-fixture', forward: ['reach', 'egressFetch', 'wakeNow'] });
export class PluginScopeDO extends PluginBase {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, everySwitch(env));
  }
}
/** The same in a script that holds the platform's calls to their signature. */
export class SignedPluginScopeDO extends PluginBase {
  constructor(ctx: DurableObjectState, env: SignedRelayEnv) {
    super(ctx, {
      ...everySwitch(env),
      SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM: 'on',
      SUBSTRAT_WIRE_PLATFORM_KEYS: env.SIGNED_PLATFORM_PUBLIC,
      SUBSTRAT_WIRE_AUDIENCE: SIGNED_RELAY_AUDIENCE,
    });
  }
}
/** The same with little time and room, for the plugins the suite writes itself. */
export class TightPluginScopeDO extends definePluginScopeDO({ app: 'facets-fixture', callMs: 400, answerBytes: 4_000, forward: ['ask'] }) {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, everySwitch(env));
  }
}

/**
 * #3466: `PlatformScopeDO` without `SUBSTRAT_DELIVERY_HANDOFF=always`, as a script with a control plane
 * runs: the scope hands off only under a mode the control plane's answer to a kick gave it, so nothing
 * confirms its broker's environment until a kick does.
 */
export class UnconfirmedScopeDO extends PlatformBase {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, {
      ...env,
      SUBSTRAT_VERTICAL: PLATFORM_APP,
      SUBSTRAT_DELIVERY_BROKER: env.FACET_BROKER,
      CONTROL_PLANE_URL: PLATFORM_CONTROL_PLANE_URL,
      PLATFORM_SECRET: PLATFORM_FIXTURE_SECRET,
    } as FixtureEnv);
  }
}

/**
 * #3466: a standalone script's supervised scope: it hands off on every commit
 * (`SUBSTRAT_DELIVERY_HANDOFF=always`) and has no control plane configured, neither origin nor secret,
 * so no kick will ever confirm its broker's environment and production's answers from the start.
 */
export class StandaloneScopeDO extends PlatformBase {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, {
      ...env,
      SUBSTRAT_VERTICAL: PLATFORM_APP,
      SUBSTRAT_DELIVERY_BROKER: env.FACET_BROKER,
      SUBSTRAT_DELIVERY_HANDOFF: 'always',
    } as FixtureEnv);
  }
}

/**
 * #3466: a supervised scope handing off on every commit with the platform credential bound and no
 * control plane configured, and no other evidence: a managed configuration, incomplete.
 */
export class CredentialOnlyScopeDO extends PlatformBase {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, {
      ...env,
      SUBSTRAT_VERTICAL: PLATFORM_APP,
      SUBSTRAT_DELIVERY_BROKER: env.FACET_BROKER,
      SUBSTRAT_DELIVERY_HANDOFF: 'always',
      PLATFORM_SECRET: PLATFORM_FIXTURE_SECRET,
    } as FixtureEnv);
  }
}

/** #3466: `CredentialOnlyScopeDO` with a local serve's marker, as `substrat serve` binds a supervised broker's scopes. */
export class LocalServeScopeDO extends PlatformBase {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, {
      ...env,
      SUBSTRAT_VERTICAL: PLATFORM_APP,
      SUBSTRAT_DELIVERY_BROKER: env.FACET_BROKER,
      SUBSTRAT_DELIVERY_HANDOFF: 'always',
      PLATFORM_SECRET: PLATFORM_FIXTURE_SECRET,
      [LOCAL_SERVE_MARKER_VAR]: LOCAL_SERVE_MARKER,
    } as FixtureEnv);
  }
}

/**
 * A supervised scope bound to the directory, as an upload binds the scope class an app whose scopes
 * read it (owner decision 2026-12-08, #3466): a check in the facet reads the directory through the
 * supervisor while the scope's permission source is still the control plane. Nothing else is
 * switched on, so the handle each call carries reaches the directory and nothing more.
 */
export const DIRECTORY_APP = 'facets-directory';
const DirectoryBase = defineScopeSupervisorDO({
  code: (env) => ({
    mainModule: 'facet.js',
    modules: { 'facet.js': (env as FixtureEnv).PLATFORM_FACET_BUNDLE },
    compatibilityDate: '2026-07-01',
    compatibilityFlags: ['nodejs_compat'],
  }),
  app: DIRECTORY_APP,
  prearmMs: FIXTURE_PREARM_MS,
  forward: ['reach', 'directoryAsk', 'ownHandleAfterGate', 'gateArrived', 'gateRelease'],
});
export class DirectoryScopeDO extends DirectoryBase {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, { ...env, SUBSTRAT_VERTICAL: DIRECTORY_APP, CONTROL_PLANE: env.FACET_DIRECTORY } as FixtureEnv);
  }
}

/** The directory `DirectoryScopeDO`'s checks read. */
export class FacetDirectoryDO extends ControlPlaneDO {}

/**
 * #3316: every point `ScopeWorkScopeDO`'s supervisor writes, as an Analytics Engine dataset would take
 * it. The suite and the object share this isolate, so the suite reads them here.
 */
export const scopeWorkPoints: { indexes?: string[]; blobs?: string[]; doubles?: number[] }[] = [];

/**
 * #3316: a supervised scope with a scope-work dataset bound to its supervisor, as an upload binds the
 * scope class (owner decision 2026-12-08, #3466): the facet counts, the supervisor writes. Nothing
 * else is switched on.
 */
/**
 * How many times each `ScopeWorkScopeDO` read its tenant marker from storage, by scope name: the pin
 * is read once and kept, so a point does not cost a billed row read.
 */
export const tenantMarkerReads = new Map<string, number>();
export const SCOPE_WORK_APP = 'facets-scope-work';
export const SCOPE_WORK_SCRIPT_KIND = 'live';
const ScopeWorkBase = defineScopeSupervisorDO({
  code: (env) => ({
    mainModule: 'facet.js',
    modules: { 'facet.js': (env as FixtureEnv).PLATFORM_FACET_BUNDLE },
    compatibilityDate: '2026-07-01',
    compatibilityFlags: ['nodejs_compat'],
  }),
  app: SCOPE_WORK_APP,
  prearmMs: FIXTURE_PREARM_MS,
  forward: ['reach', 'scopeWorkAsk', 'profileAsk'],
});
export class ScopeWorkScopeDO extends ScopeWorkBase {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    const sql = ctx.storage.sql;
    const exec = sql.exec.bind(sql);
    const name = ctx.id.name ?? ctx.id.toString();
    (sql as { exec: typeof sql.exec }).exec = ((query: string, ...bindings: unknown[]) => {
      if (query.startsWith('SELECT value FROM _substrat_supervisor') && bindings[0] === 'tenant') {
        tenantMarkerReads.set(name, (tenantMarkerReads.get(name) ?? 0) + 1);
      }
      return exec(query, ...bindings);
    }) as typeof sql.exec;
    super(ctx, {
      ...env,
      SUBSTRAT_VERTICAL: SCOPE_WORK_APP,
      SUBSTRAT_SCRIPT_KIND: SCOPE_WORK_SCRIPT_KIND,
      SUBSTRAT_SCOPE_WORK: { writeDataPoint: (point) => void scopeWorkPoints.push(point ?? {}) },
    } as FixtureEnv);
  }
}

/**
 * K-63: a supervised scope of an app that takes its people from another, whose supervisor is given the
 * read of the profile copy as the generated entry gives it. The copy here is a function that records
 * what it was asked (`profileReads`; the suite and the object share this isolate) and answers by the
 * person asked about, so a suite sees exactly which tenant, scope and person a read reached.
 */
export const PEOPLE_APP = 'facets-people';
export const profileReads: { tenantId: string; scopeId: string; principal: string }[] = [];
const PeopleBase = defineScopeSupervisorDO({
  code: (env) => ({
    mainModule: 'facet.js',
    modules: { 'facet.js': (env as FixtureEnv).PLATFORM_FACET_BUNDLE },
    compatibilityDate: '2026-07-01',
    compatibilityFlags: ['nodejs_compat'],
  }),
  app: PEOPLE_APP,
  prearmMs: FIXTURE_PREARM_MS,
  forward: ['reach', 'profileAsk'],
  personProfiles: async (_env: FixtureEnv, at) => {
    profileReads.push({ ...at });
    // More than the contract's fields, as a store on another version might hold.
    return { name: `person ${at.principal}`, email: 'anna@people.example', phone: '+46 1', roles: ['owner'] };
  },
});
export class PeopleScopeDO extends PeopleBase {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, { ...env, SUBSTRAT_VERTICAL: PEOPLE_APP } as FixtureEnv);
  }
}

/** The broker the supervised scope hands off to: one per (tenant, app), holding what it is given. */
export const FacetBrokerDO = defineDeliveryBrokerDO();

/**
 * The host the suite and the sweeper share: CP-less, over the supervised scopes, the facet's modules.
 * `scopeStores` declares the stores a suite records (the signed delete's wipe).
 */
export function platformHost(
  scope: DurableObjectNamespace,
  scopeStores?: ConstructorParameters<typeof CloudflareScopeHost>[0]['scopeStores'],
): CloudflareScopeHost {
  const host = new CloudflareScopeHost({ scope, permissions: platformPermissions, ...(scopeStores ? { scopeStores } : {}) });
  for (const m of PLATFORM_MODULES) host.registerModule(m);
  return host;
}

/** The sweeper the facet's due alarm asks, through its supervisor. Its own pass never fires in a run. */
export const FacetSweeperDO = defineScopeSweeperDO<FixtureEnv>({
  intervalMs: 3_600_000,
  host: (env) => platformHost(env.PLATFORM_SCOPE),
});

/**
 * #3466: a supervised scope that takes relayed messages at its supervisor (`relaySigned`), checks
 * a peer call's envelope there before its facet runs it, and holds the control plane's calls to its
 * signature: the three switches on, the router's and the platform's public keys and its own audience,
 * as an upload would give the script. Its broker
 * records what it is handed, so the suite sees exactly what an admitted relay delivered. The key pair
 * is minted by the suite's config for each run; nothing here is a key.
 */
export interface SignedRelayEnv extends FixtureEnv {
  SIGNED_RELAY_SCOPE: DurableObjectNamespace;
  SIGNED_RELAY_BROKER: DurableObjectNamespace;
  /** The router's public key for this run (raw Ed25519, base64url), minted by the config. */
  SIGNED_RELAY_ROUTER_PUBLIC: string;
  /** Its private key, which the suite signs with as the router would. */
  SIGNED_RELAY_ROUTER_PRIVATE: string;
  /** #3466, Track B row 25: the control plane's public key for this run, and its private one. */
  SIGNED_PLATFORM_PUBLIC: string;
  SIGNED_PLATFORM_PRIVATE: string;
  /** A move under the signed relay: the supervisor class (`SignedMoveScopeDO`) and the object form (`SignedMoveObjectScopeDO`). */
  SIGNED_MOVE_SCOPE: DurableObjectNamespace;
  SIGNED_MOVE_OBJECT_SCOPE: DurableObjectNamespace;
  /** The same app on a second script (`SignedNextScopeDO`). */
  SIGNED_NEXT_SCOPE: DurableObjectNamespace;
}

/** The deployment's own dispatch name, which every admitted envelope's `aud` names. */
export const SIGNED_RELAY_AUDIENCE = 'dispatch-facets-platform-signed';

export class SignedRelayScopeDO extends PlatformScopeDO {
  constructor(ctx: DurableObjectState, env: SignedRelayEnv) {
    super(ctx, {
      ...env,
      FACET_BROKER: env.SIGNED_RELAY_BROKER,
      SUBSTRAT_SUPERVISOR_SIGNED_RELAY: 'on',
      SUBSTRAT_SUPERVISOR_SIGNED_PEER: 'on',
      SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM: 'on',
      SUBSTRAT_WIRE_ROUTER_KEYS: env.SIGNED_RELAY_ROUTER_PUBLIC,
      SUBSTRAT_WIRE_PLATFORM_KEYS: env.SIGNED_PLATFORM_PUBLIC,
      SUBSTRAT_WIRE_AUDIENCE: SIGNED_RELAY_AUDIENCE,
    } as FixtureEnv);
  }
}

/**
 * A move under the signed relay: the supervisor class a scope moves into holds the control plane's calls
 * to its signature (the three switches and the keys, as `SignedRelayScopeDO`), and the object form it
 * moves out of names it. The move's own calls use the plain scope method names.
 */
export class SignedMoveScopeDO extends ScopeDO {
  constructor(ctx: DurableObjectState, env: SignedRelayEnv & { SIGNED_MOVE_SCOPE: DurableObjectNamespace }) {
    super(ctx, {
      ...env,
      SUBSTRAT_SUPERVISOR_SIGNED_RELAY: 'on',
      SUBSTRAT_SUPERVISOR_SIGNED_PEER: 'on',
      SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM: 'on',
      SUBSTRAT_WIRE_ROUTER_KEYS: env.SIGNED_RELAY_ROUTER_PUBLIC,
      SUBSTRAT_WIRE_PLATFORM_KEYS: env.SIGNED_PLATFORM_PUBLIC,
      SUBSTRAT_WIRE_AUDIENCE: SIGNED_RELAY_AUDIENCE,
    } as FixtureEnv);
  }
}
/** The app's sign-in store, beside its scopes and in no facet (`install-move.test.ts`). */
export { IdentityDO } from '@substrat-run/vertical-auth';
/** A second script of the same app, both supervised: what an install is moved to (`install-move.test.ts`). */
export class SignedNextScopeDO extends SignedMoveScopeDO {}
export class SignedMoveObjectScopeDO extends ObjectFormBase {
  constructor(ctx: DurableObjectState, env: SignedRelayEnv & { SIGNED_MOVE_SCOPE: DurableObjectNamespace }) {
    super(ctx, { ...env, SUBSTRAT_SCOPE_FACET_MOVE: 'on', SCOPE_SUPERVISED: env.SIGNED_MOVE_SCOPE } as ScopeDoEnv);
  }
}

/** The broker an admitted relay reaches: it keeps each envelope and accepts it. */
export class SignedRelayBrokerDO extends defineDeliveryBrokerDO() {
  override async acceptRelayed(envelope: RelayEnvelope): Promise<RelayAnswer> {
    await this.ctx.storage.put(`relayed:${envelope.message.id}`, envelope);
    return { outcome: 'accepted', duplicate: false };
  }

  async relayed(): Promise<RelayEnvelope[]> {
    return [...(await this.ctx.storage.list<RelayEnvelope>({ prefix: 'relayed:' })).values()];
  }
}

/**
 * The suite reaches the scope through the host, the way the platform does. The one route is 25d's
 * dispatcher (`routes-isolate.ts`): the platform's main module in front of an app's loaded routes.
 */
export default {
  fetch: (request: Request, env: FixtureEnv, ctx: ExecutionContext) => routesDispatch(request, env, ctx),
};
export { DoorHandle, LiveDoor } from './routes-isolate.js';

/**
 * #3476, owner decision 2026-12-08: the facet's exit to the gate, exported under the name the
 * supervisor reads off `ctx.exports`, as a script with the switch on exports it.
 */
export { FacetEgressEntrypoint as SubstratFacetEgress } from '../../src/facet-egress.js';

/** What the fixture gate logged, handed on and counted: the suite and the gate share this isolate. */
export const gateLines: EgressGateLine[] = [];
export const gateForwarded: { url: string; claimed: string | null; caller: string | null }[] = [];
export const gateLimited: EgressRateKey[] = [];

export { EGRESS_APP, EGRESS_DECLARED_HOST, EGRESS_PLATFORM_HOST, EGRESS_VERSION } from './egress.js';

/**
 * The gate, standing in for the platform worker's: judged by `defineEgressGate`, and what it admits
 * is recorded and answered here instead of sent. Its caller is its props, as an upload binds them.
 */
export const FixtureGate = defineEgressGate({
  platformDeny: [EGRESS_PLATFORM_HOST],
  limiter: {
    take: (key) => {
      gateLimited.push(key);
      return true;
    },
  },
  log: (line) => void gateLines.push(line),
  forward: async (request) => {
    gateForwarded.push({
      url: request.url,
      claimed: request.headers.get(EGRESS_CLAIMED_TENANT_HEADER),
      // D-91: the gate leaves the caller on for the fence behind it.
      caller: request.headers.get(EGRESS_CALLER_HEADER),
    });
    return new Response('sent', { status: 200 });
  },
});

/**
 * A supervised scope with the gate switched on: its facet's network is the script's own exit, which
 * hands each call to the gate the script binds (`SUBSTRAT_EGRESS_GATE`, with the static props an
 * upload would give it, in the suite's config). Every other supervisor here has the same gate bound
 * and the switch off, so its facet has no network.
 */
const EgressBase = defineScopeSupervisorDO({
  code: (env) => ({
    mainModule: 'facet.js',
    modules: { 'facet.js': (env as FixtureEnv).PLATFORM_FACET_BUNDLE },
    compatibilityDate: '2026-07-01',
    compatibilityFlags: ['nodejs_compat'],
  }),
  app: EGRESS_APP,
  prearmMs: FIXTURE_PREARM_MS,
  forward: ['reach', 'egressFetch'],
});
export class EgressScopeDO extends EgressBase {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, { ...env, SUBSTRAT_VERTICAL: EGRESS_APP, SUBSTRAT_FACET_EGRESS: 'gate' } as FixtureEnv);
  }
}

// -- K-69: a facet's first attempts on its supervisor's alarm (`first-due.test.ts`) ------------

/** The first-due app's name, so its facets share a loader isolate with no other supervisor's. */
export const FIRST_DUE_APP = 'facets-first-due';
/**
 * K-69: what a test changes without a push, read on every call by the supervisor, the object form, the
 * sweeper and the host alike: `firstDue` (`SUBSTRAT_EXECUTOR_FIRST_DUE`, `alarm` unless a test sets
 * `null` to unbind it), `version` (`SUBSTRAT_VERSION_ID`, as a promote moves it), `net` (the sweeper's
 * `SUBSTRAT_SWEEP_NET`, `on` unless set), `pulse` (`false` puts a pass outside the pulse window),
 * `routed` (the sweeper's host routes by class), `olderSweeper` (it predates the alarm's work argument), `failures` (deliveries the executor fails before it delivers), `drainFails` (drains of the host that
 * throw, as a lost run would), and `delivered` (each event id the executor delivered).
 */
export interface FirstDueFacetScript {
  firstDue?: string | null;
  version?: string | null;
  net?: string;
  pulse?: boolean;
  /** The sweeper's host is the routed one, as in an app that runs both classes (the move tests); the supervisor's alone otherwise. */
  routed?: boolean;
  /** The sweeper is older than the alarm's work argument (`ScopeAlarmWork`): it runs none of it and says it took none. */
  olderSweeper?: boolean;
  /** K-69: the script binds no sweeper, so each scope visits itself. */
  noSweeper?: boolean;
  failures: number;
  drainFails: number;
  delivered: string[];
}
export const FIRST_DUE_FACET_SCRIPT = Symbol.for('substrat.test.first-due-facet');
export const firstDueFacetScript = (): FirstDueFacetScript =>
  ((globalThis as Record<symbol, FirstDueFacetScript>)[FIRST_DUE_FACET_SCRIPT] ??= { failures: 0, drainFails: 0, delivered: [] });
const firstDueSwitch = (): string | undefined => {
  const value = firstDueFacetScript().firstDue;
  return value === null ? undefined : (value ?? 'alarm');
};

export interface FirstDueFacetEnv extends FixtureEnv {
  /** The first-due facet bundle (`first-due-facet.ts`, bundled), as text. */
  FIRST_DUE_FACET_BUNDLE: string;
  FIRST_DUE_FACET_SCOPE: DurableObjectNamespace;
  FIRST_DUE_OBJECT_SCOPE: DurableObjectNamespace;
  UNARMED_SCOPE: DurableObjectNamespace;
  FIRST_DUE_FACET_SWEEPER: DurableObjectNamespace;
}

/**
 * The vertical's own host over `scope`, as the object form's suite registers it (`cadenceDueHost`): the
 * app's modules (`first-due-module.ts`), and the executor on `sched.ticked`, which fails while `failures` is above
 * zero and records each event it delivered. `supervisedScope` makes it the routed host of an app that
 * runs both classes. The sweeper's (`failable`) drain throws while `drainFails` is above zero, as a lost
 * run would; a test's own host never does.
 */
export function firstDueFacetHost(scope: DurableObjectNamespace, supervisedScope?: DurableObjectNamespace, failable = false): CloudflareScopeHost {
  const host = new CloudflareScopeHost({ scope, ...(supervisedScope ? { supervisedScope } : {}) });
  for (const m of FIRST_DUE_MODULES) host.registerModule(m);
  host.registerExecutor('ticked-out', 'sched.ticked', (_admin, event) => {
    const state = firstDueFacetScript();
    if (state.failures > 0) {
      state.failures -= 1;
      throw new Error('the provider is down');
    }
    state.delivered.push(event.id);
  }, { baseDelayMs: 60_000 });
  if (!failable) return host;
  const drainDue = host.drainDue.bind(host);
  host.drainDue = ((...args: Parameters<typeof drainDue>) => {
    const state = firstDueFacetScript();
    if (state.drainFails > 0) {
      state.drainFails -= 1;
      return Promise.reject(new Error('the drain fails'));
    }
    return drainDue(...args);
  }) as typeof host.drainDue;
  return host;
}

/**
 * The script's env with the switches every side of the first-due app reads, as an upload binds them.
 * The switch and the version are getters on the object itself, so a test's change is read at the next
 * call: a spread would copy their values once.
 */
const withFirstDueSwitches = <T extends object>(env: FirstDueFacetEnv, extra: T = {} as T): FirstDueFacetEnv & T => {
  const out = { ...env, SUBSTRAT_VERTICAL: FIRST_DUE_APP, SUBSTRAT_PURGE_DUE: 'event', SUBSTRAT_CADENCE_DUE: 'alarm', ...extra };
  Object.defineProperties(out, {
    SWEEPER: { get: () => (firstDueFacetScript().noSweeper === true ? undefined : env.FIRST_DUE_FACET_SWEEPER), enumerable: true },
    SUBSTRAT_EXECUTOR_FIRST_DUE: { get: firstDueSwitch, enumerable: true },
    SUBSTRAT_SWEEP_NET: { get: () => firstDueFacetScript().net ?? 'on', enumerable: true },
    SUBSTRAT_VERSION_ID: { get: () => firstDueFacetScript().version ?? undefined, enumerable: true },
  });
  return out as FirstDueFacetEnv & T;
};

const firstDueFacetScope = {
  code: (env) => ({
    mainModule: 'facet.js',
    modules: { 'facet.js': (env as FirstDueFacetEnv).FIRST_DUE_FACET_BUNDLE },
    compatibilityDate: '2026-07-01',
    compatibilityFlags: ['nodejs_compat'],
  }),
  app: FIRST_DUE_APP,
  forward: ['fixtureSql', 'fixtureGet', 'fixturePut', 'fixtureNoteFirstAttemptDue', 'fixtureInstance', 'fixtureTally', 'fixtureTallyOf', 'fixtureUnarmedWrites'],
} satisfies Parameters<typeof defineScopeSupervisorDO>[0];
const FirstDueFacetBase = defineScopeSupervisorDO({ ...firstDueFacetScope, prearmMs: FIXTURE_PREARM_MS });
/** K-69: the first-due app supervised: purges and schedules due by event, cadences and first attempts on the alarm. */
export class FirstDueFacetScopeDO extends FirstDueFacetBase {
  constructor(ctx: DurableObjectState, env: FirstDueFacetEnv) {
    super(ctx, withFirstDueSwitches(env));
  }
}
/** `unarmed-calls.test.ts`: the same app, whose alarm fires only when the test runs it (`HELD_PREARM_MS`). */
export class UnarmedScopeDO extends defineScopeSupervisorDO({ ...firstDueFacetScope, prearmMs: HELD_PREARM_MS }) {
  constructor(ctx: DurableObjectState, env: FirstDueFacetEnv) {
    super(ctx, withFirstDueSwitches(env));
  }
}

/**
 * The same app as the object form, the class a scope moves out of and back into, with the move switch on
 * and the same default grace as the facet. Its alarm runs its work with the routed host (`SCOPE_DUE_HOST_KEY`, which
 * the suite registers).
 */
const FirstDueObjectBase = defineScopeDO(FIRST_DUE_MODULES, {});
export class FirstDueObjectScopeDO extends FirstDueObjectBase {
  constructor(ctx: DurableObjectState, env: FirstDueFacetEnv) {
    super(ctx, withFirstDueSwitches(env, { SUBSTRAT_SCOPE_FACET_MOVE: 'on', SCOPE_SUPERVISED: env.FIRST_DUE_FACET_SCOPE }) as unknown as ScopeDoEnv);
  }
}

/**
 * The sweeper both classes ask, and whose passes run the net over them: every pass in the pulse window
 * unless a test says not, its version the script's. Its host addresses the supervisor class, as in an app
 * that runs it alone, or routes by class where a test says so (`routed`).
 */
const FirstDueFacetSweeperBase = defineScopeSweeperDO<FirstDueFacetEnv>({
  intervalMs: 3_600_000,
  schedulePulse: () => firstDueFacetScript().pulse !== false,
  versionId: () => firstDueFacetScript().version ?? null,
  host: (env) =>
    firstDueFacetScript().routed === true
      ? firstDueFacetHost(env.FIRST_DUE_OBJECT_SCOPE, env.FIRST_DUE_FACET_SCOPE, true)
      : firstDueFacetHost(env.FIRST_DUE_FACET_SCOPE, undefined, true),
});
export class FirstDueFacetSweeperDO extends FirstDueFacetSweeperBase {
  constructor(ctx: DurableObjectState, env: FirstDueFacetEnv) {
    super(ctx, {
      ...env,
      SUBSTRAT_PURGE_DUE: 'event',
      SUBSTRAT_CADENCE_DUE: 'alarm',
      get SUBSTRAT_EXECUTOR_FIRST_DUE() {
        return firstDueSwitch();
      },
      get SUBSTRAT_SWEEP_NET() {
        return firstDueFacetScript().net ?? 'on';
      },
    } as FirstDueFacetEnv);
  }

  override async runScopePurges(tenantId: TenantId, scopeId: ScopeId, work?: ScopeAlarmWork): Promise<ScopePurgeAnswer> {
    return firstDueFacetScript().olderSweeper === true ? super.runScopePurges(tenantId, scopeId) : super.runScopePurges(tenantId, scopeId, work);
  }

  override async runScopeDue(tenantId: TenantId, scopeId: ScopeId, work?: ScopeAlarmWork): Promise<ScopePurgeAnswer> {
    return firstDueFacetScript().olderSweeper === true ? super.runScopeDue(tenantId, scopeId) : super.runScopeDue(tenantId, scopeId, work);
  }
}
// -- a move pins the supervisor's tenant (`move-pins-tenant.test.ts`) ---------------------------

/** The move-pin app, so its facets share a loader isolate with no other supervisor's. */
export const PIN_APP = 'facets-move-pin';
export interface PinEnv extends FixtureEnv {
  /** The move-pin facet bundle (`pin-facet.ts`, bundled), as text. */
  PIN_FACET_BUNDLE: string;
  PIN_SCOPE: DurableObjectNamespace;
  PIN_OBJECT_SCOPE: DurableObjectNamespace;
  PIN_SWEEPER: DurableObjectNamespace;
}
/** The host the suite and the sweeper share: CP-less, `scope` the class it addresses, routed where `supervisedScope` is given. */
export function pinHost(scope: DurableObjectNamespace, supervisedScope?: DurableObjectNamespace): CloudflareScopeHost {
  const host = new CloudflareScopeHost({ scope, ...(supervisedScope ? { supervisedScope } : {}) });
  for (const m of PIN_MODULES) host.registerModule(m);
  return host;
}
/** Both classes' switches: purges and schedules due by event, run through the sweeper. */
const pinSwitches = (env: PinEnv) => ({ SUBSTRAT_VERTICAL: PIN_APP, SUBSTRAT_PURGE_DUE: 'event', SWEEPER: env.PIN_SWEEPER });
const PinBase = defineScopeSupervisorDO({
  code: (env) => ({
    mainModule: 'facet.js',
    modules: { 'facet.js': (env as PinEnv).PIN_FACET_BUNDLE },
    compatibilityDate: '2026-07-01',
    compatibilityFlags: ['nodejs_compat'],
  }),
  app: PIN_APP,
  prearmMs: FIXTURE_PREARM_MS,
  forward: ['fixtureSql', 'fixtureGet', 'fixturePut'],
});
export class PinScopeDO extends PinBase {
  constructor(ctx: DurableObjectState, env: PinEnv) {
    super(ctx, { ...env, ...pinSwitches(env) } as PinEnv);
  }
}
/** The same app as the object form a scope moves out of, the move switch on. */
export class PinObjectScopeDO extends defineScopeDO(PIN_MODULES, {}) {
  constructor(ctx: DurableObjectState, env: PinEnv) {
    super(ctx, { ...env, ...pinSwitches(env), SUBSTRAT_SCOPE_FACET_MOVE: 'on', SCOPE_SUPERVISED: env.PIN_SCOPE } as unknown as ScopeDoEnv);
  }
}
/** The sweeper both classes ask; its own pass never fires in a run. Its host addresses the supervisor class. */
export const PinSweeperDO = defineScopeSweeperDO<PinEnv>({
  intervalMs: 3_600_000,
  host: (env) => pinHost(env.PIN_SCOPE),
});
