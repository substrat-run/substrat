/**
 * #3535, D-84: the scope of a plugin that runs inside its host app: an object of its own, whose code is the
 * plugin's facet and never the host's. Nothing defines this class in a deployed app yet
 * (docs/rfc/plugin-inside-the-host.md, docs/architecture/scope-facets.md §10).
 *
 * It stands where the scope supervisor stands in front of a facet, and is a class of its own, not that one with
 * parts switched off: what it does not lend a plugin is not in it. There is no alarm, so neither a wake the plugin
 * asks for nor any other runs its code; no socket, broker, sweeper, directory or exit; and no handle in a call.
 *
 * - **Which plugin a scope is for is a fact from its birth** (`openPlugin`), written once in this object's own
 *   table, with its tenant. The plugin's code writes the facet's storage, never this one's.
 * - **A call names the plugin** (`servePlugin`, the one door), and a name that is not the scope's own is refused.
 * - **Only data crosses** (`plugin-seam.ts`), up to a size, and each call has a time.
 * - **Deleting the scope loads no plugin code**, so it works for a plugin this script no longer carries.
 */
import { DurableObject } from 'cloudflare:workers';
import { substratError, SUPERVISOR_VERIFIES_SIGNED_KEY, supervisorSignedRelayOn, type SignedPlatformProof } from '@substrat-run/contracts';
import type { WireNonceMemo } from '@substrat-run/kernel';
import { pluginEntrySource, encodeSeam, readSeam } from './plugin-seam.js';
import { noForwardedMethod, SCOPE_RPC_METHODS } from './scope-facets.js';
import { SCOPE_FACET_COMPATIBILITY_DATE, type ScopeSupervisorEnv } from './scope-supervisor-do.js';
import { argsWithSignedTables } from './signed-dump.js';
import { PLATFORM_HELD_SCOPE_METHODS, PLATFORM_ONLY_NAMES, PLATFORM_READ_TWINS } from './supervisor-identity.js';
import { signedPlatformArgs, wireNoncesOf } from './supervisor-signed.js';

/**
 * What a packaged facet says it speaks. Raised when the object in front starts to need more of a facet than one
 * admitted before can answer, which refuses those: they are packaged again. The oldest release whose facet
 * answers this protocol is `FLOOR` in demos/todo/vitest.plugin-releases.config.ts, beside the test that proves it.
 */
export const PLUGIN_FACET_PROTOCOL = 1;

/** Where a script's plugins are published, by `<app>@<major>`: set before any handler runs, never replaced. */
export const PLATFORM_PLUGINS_KEY = 'substrat.plugins';

/** One plugin version as the host's script carries it: what the control plane read of it, and the facet's text. */
export interface PluginFacet {
  /** The plugin's release. Its events carry it, not the host's. */
  readonly version: string;
  /** The sha256 of the facet's text, as the control plane took it. */
  readonly digest: string;
  readonly protocol: number;
  readonly text: string;
}

/** Whether a script can open a plugin's scope: `missing` and `protocol` are a scope that is shut and keeps its data. */
export type PluginCarried = 'yes' | 'missing' | 'protocol';

export interface PluginScopeState {
  readonly plugin: string | null;
  readonly tenantId: string | null;
  readonly carried: PluginCarried | null;
  readonly deleted: boolean;
}

/** A plugin and its major: an app's registry name, its owner's slug before it where it has one. */
const PLUGIN_NAME = /^[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)?@(?:0|[1-9][0-9]*)$/;

export function assertPluginName(plugin: string): void {
  if (!PLUGIN_NAME.test(plugin)) throw substratError('validation_failed', `'${plugin}' is not a plugin and its major (<app>@<major>)`);
}

export interface PluginScopeOptions {
  /** The host app's slug when the env names none. */
  readonly app: string;
  /** How long one call may take, waiting included, ms: then the facet is ended. Default `PLUGIN_CALL_MS`. */
  readonly callMs?: number;
  /** The processor time of one call, which the Worker Loader holds (at the edge: local workerd does not). Default `PLUGIN_CPU_MS`. */
  readonly cpuMs?: number;
  /** The most one answer to a person's call may hold, bytes. Default `PLUGIN_ANSWER_BYTES`. */
  readonly answerBytes?: number;
  /** Methods a test's facet adds. */
  readonly forward?: readonly string[];
}

export const PLUGIN_CALL_MS = 30_000;
export const PLUGIN_CPU_MS = 5_000;
export const PLUGIN_ANSWER_BYTES = 1024 * 1024;
/** What the platform copies out (an export's page, a file): what one RPC answer may hold at all. */
const PLUGIN_COPY_BYTES = 32 * 1024 * 1024;

const FACET = 'scope';
const PLUGIN_MODULE = 'plugin.js';

/** Calls about which form serves a scope, or a move between forms: a plugin's scope has one form. */
const NOT_A_PLUGINS: ReadonlySet<string> = new Set([
  'scopeClassHere', 'serveCall', 'serveSigned', 'setScopeClassHere', 'beginSupervisedHere', 'requestFacetMove', 'requestFacetRollback',
  'withdrawFacetMove', 'withdrawFacetRollback', 'facetMoveState',
]);

/**
 * What the host reads of an invocation's answer (`ScopeDO.invoke`). Left out is what would have the host or the
 * platform do something for the plugin: requests to the platform, exported events, jobs, and lines for the host's log.
 */
const INVOKE_ANSWER = ['result', 'failure', 'concurrency', 'idempotency', 'emitted', 'delegation', 'vertical', 'capability', 'impersonation', 'systemDoor'] as const;

function invokeAnswer(value: unknown): unknown {
  const answer = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  return { platformRequests: 0, ...Object.fromEntries(INVOKE_ANSWER.flatMap((k) => (answer[k] === undefined ? [] : [[k, answer[k]]]))) };
}

/** All this class reads of the script's env. */
type PluginScopeEnv = Pick<
  ScopeSupervisorEnv,
  'SCOPE_LOADER' | 'SUBSTRAT_VERTICAL' | 'SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM' | 'SUBSTRAT_WIRE_PLATFORM_KEYS' | 'SUBSTRAT_WIRE_AUDIENCE'
>;

/** The object's own calls, as the host makes them. */
export interface PluginScopeStub {
  openPlugin(plugin: string, tenantId: string): Promise<void>;
  servePlugin(plugin: string, method: string, args: unknown[], proof?: SignedPlatformProof | null): Promise<unknown>;
  pluginState(): Promise<PluginScopeState>;
}

/** The class a host's script exports for the scopes of the plugins it holds. */
export function definePluginScopeDO(
  options: PluginScopeOptions,
): new (ctx: DurableObjectState, env: PluginScopeEnv) => DurableObject<PluginScopeEnv> & PluginScopeStub {
  const [callMs, cpuMs, answerBytes] = [options.callMs ?? PLUGIN_CALL_MS, options.cpuMs ?? PLUGIN_CPU_MS, options.answerBytes ?? PLUGIN_ANSWER_BYTES];
  // As `defineScopeSupervisorDO` says it: what the uploader reads before it switches the signed calls on.
  (globalThis as Record<symbol, unknown>)[Symbol.for(SUPERVISOR_VERIFIES_SIGNED_KEY)] = true;
  const served: ReadonlySet<string> = new Set([...SCOPE_RPC_METHODS.filter((m) => !NOT_A_PLUGINS.has(m)), ...(options.forward ?? [])]);

  return class PluginScopeDO extends DurableObject<PluginScopeEnv> implements PluginScopeStub {
    readonly #nonceMemo: WireNonceMemo = {};
    /** The isolate the facet of this object was last loaded under. */
    #loaded: string | null = null;
    #inside = 0;

    constructor(ctx: DurableObjectState, env: PluginScopeEnv) {
      super(ctx, env);
      ctx.storage.sql.exec(
        `CREATE TABLE IF NOT EXISTS _substrat_plugin_scope (one INTEGER PRIMARY KEY CHECK (one = 1), plugin TEXT NOT NULL, tenant TEXT NOT NULL, deleted_at TEXT)`,
      );
    }

    #record(): { plugin: string; tenant: string; deleted: boolean } | null {
      const row = this.ctx.storage.sql.exec(`SELECT plugin, tenant, deleted_at FROM _substrat_plugin_scope`).toArray()[0];
      return row ? { plugin: String(row['plugin']), tenant: String(row['tenant']), deleted: row['deleted_at'] !== null } : null;
    }

    /**
     * This scope's birth: which plugin it is for, and whose. Written once. The same again changes nothing, so a
     * provision can be made again; anything else is refused, another major of the same plugin too.
     */
    async openPlugin(plugin: string, tenantId: string): Promise<void> {
      assertPluginName(plugin);
      this.ctx.storage.sql.exec(`INSERT OR IGNORE INTO _substrat_plugin_scope (one, plugin, tenant) VALUES (1, ?, ?)`, plugin, tenantId);
      const held = this.#record()!;
      if (held.plugin !== plugin) throw substratError('conflict', `plugin scope: this scope is for '${held.plugin}', not '${plugin}'`);
      if (held.tenant !== tenantId) throw substratError('conflict', 'plugin scope: this scope is for another tenant');
      if (held.deleted) throw substratError('conflict', 'plugin scope: this scope was deleted');
    }

    async pluginState(): Promise<PluginScopeState> {
      const held = this.#record();
      return { plugin: held?.plugin ?? null, tenantId: held?.tenant ?? null, carried: held ? carriedHere(held.plugin) : null, deleted: held?.deleted ?? false };
    }

    async servePlugin(plugin: string, method: string, args: unknown[], proof?: SignedPlatformProof | null): Promise<unknown> {
      const held = this.#record();
      if (held === null) throw substratError('precondition_failed', 'plugin scope: no plugin is recorded for this scope, so it is not opened');
      if (held.plugin !== plugin) throw substratError('conflict', `plugin scope: this scope is for '${held.plugin}', not '${plugin}'`);
      if (!served.has(method)) throw new Error(`plugin scope: no method '${String(method)}' to serve`);
      const signed = supervisorSignedRelayOn(this.env.SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM);
      const heldName = Object.hasOwn(PLATFORM_ONLY_NAMES, method) ? PLATFORM_ONLY_NAMES[method] : Object.hasOwn(PLATFORM_READ_TWINS, method) ? PLATFORM_READ_TWINS[method] : undefined;
      if (signed && heldName !== undefined) {
        throw substratError('forbidden', `plugin scope: '${method}' is answered only through the control plane's signed call (${heldName})`);
      }
      if (PLATFORM_HELD_SCOPE_METHODS.has(method)) {
        args = signed
          ? [...(await signedPlatformArgs({ env: this.env, scopeId: this.ctx.id.name, tenantId: held.tenant, nonces: wireNoncesOf(this.ctx.storage, this.#nonceMemo), method, args, proof }))]
          : argsWithSignedTables(method, args, proof ?? undefined);
      }
      if (method === 'destroyStorage') return this.#delete();
      // Read again: a signed call waited above, and the scope may have been deleted meanwhile.
      if (this.#record()?.deleted !== false) throw substratError('not_found', 'plugin scope: this scope was deleted');
      const value = await this.#ask(held, method, args);
      return method === 'invoke' ? invokeAnswer(value) : value;
    }

    /** The facet's storage, gone with the facet: the runtime's own call, and no code of the plugin's runs. */
    #delete(): void {
      this.ctx.facets.delete(FACET);
      this.#loaded = null;
      this.ctx.storage.sql.exec(`UPDATE _substrat_plugin_scope SET deleted_at = COALESCE(deleted_at, ?)`, new Date().toISOString());
    }

    /** One call into the facet: text in, text out, in the time it has. */
    async #ask(held: { plugin: string; tenant: string }, method: string, args: unknown[]): Promise<unknown> {
      const facet = this.#facet(held);
      let timer: ReturnType<typeof setTimeout> | null = null;
      const late = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          const error = substratError('unavailable', `plugin scope: '${held.plugin}' did not answer in ${callMs} ms, and was ended`);
          // What waits in it is ended too: a facet that holds one call for ever holds its others' turn.
          this.ctx.facets.abort(FACET, error);
          this.#loaded = null;
          reject(error);
        }, callMs);
      });
      this.#inside += 1;
      try {
        const answered = facet
          .fetch(new Request('https://plugin.invalid/', { method: 'POST', redirect: 'manual', body: encodeSeam({ method, args }) }))
          .then((answer) => readSeam(answer, method === 'invoke' ? answerBytes : PLUGIN_COPY_BYTES));
        return await Promise.race([answered, late]);
      } catch (err) {
        // A held method its code does not have: said as it is, for the platform to try again after an update.
        if (err instanceof Error && err.message === noForwardedMethod(method)) {
          throw substratError('unavailable', `plugin scope: '${method}' is not served by '${held.plugin}' yet, whose code predates it: package it again`);
        }
        throw err;
      } finally {
        clearTimeout(timer);
        this.#inside -= 1;
      }
    }

    #facet(held: { plugin: string; tenant: string }): Fetcher {
      const { version, digest, text } = pluginFacetOf(held.plugin);
      const app = this.env.SUBSTRAT_VERTICAL ?? options.app;
      // The loader keeps code by id, so the id names the bytes; and the tenant, so no two share an isolate.
      const id = `plugin:${held.plugin}:${version}:${digest}:${held.tenant}:${app}`;
      if (this.#loaded !== null && this.#loaded !== id && this.#inside === 0) {
        this.ctx.facets.abort(FACET, new Error(`plugin scope: restarting the facet under ${id}`));
        this.#loaded = null;
      }
      return this.ctx.facets.get(FACET, () => {
        const constants = { SUBSTRAT_VERTICAL: held.plugin.slice(0, held.plugin.lastIndexOf('@')), SUBSTRAT_VERSION_ID: version };
        const worker = this.env.SCOPE_LOADER.get(id, () => ({
          compatibilityDate: SCOPE_FACET_COMPATIBILITY_DATE,
          compatibilityFlags: ['nodejs_compat'],
          mainModule: 'plugin-entry.js',
          modules: { [PLUGIN_MODULE]: text, 'plugin-entry.js': pluginEntrySource(PLUGIN_MODULE, constants) },
          env: {},
          // No network, whatever the app's own facets are given.
          globalOutbound: null,
          limits: { cpuMs },
        }));
        this.#loaded = id;
        return { class: worker.getDurableObjectClass('ScopeFacet') };
      }) as unknown as Fetcher;
    }
  };
}

function published(plugin: string): PluginFacet | undefined {
  const plugins = (globalThis as Record<symbol, unknown>)[Symbol.for(PLATFORM_PLUGINS_KEY)] as Readonly<Record<string, PluginFacet>> | undefined;
  return plugins && Object.hasOwn(plugins, plugin) ? plugins[plugin] : undefined;
}

function carriedHere(plugin: string): PluginCarried {
  const found = published(plugin);
  return !found ? 'missing' : found.protocol === PLUGIN_FACET_PROTOCOL ? 'yes' : 'protocol';
}

/** The facet `plugin` runs as in this script, or a refusal that says what is missing. Nothing ran. */
function pluginFacetOf(plugin: string): PluginFacet {
  const carried = carriedHere(plugin);
  if (carried === 'missing') throw substratError('unavailable', `plugin scope: this script carries no '${plugin}', so the scope is shut; its data is kept`);
  const found = published(plugin)!;
  if (carried === 'protocol') {
    throw substratError('unavailable', `plugin scope: '${plugin}' was packaged for protocol ${found.protocol}, and this script speaks ${PLUGIN_FACET_PROTOCOL}: package it again`);
  }
  return found;
}
