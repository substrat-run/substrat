/**
 * D-84 (docs/rfc/plugin-inside-the-host.md): a plugin that runs inside this app, as the app's door and the
 * platform's surface reach it. The plugin's scope is an object of its own in this script, so a call to it
 * leaves neither the script nor the tenant: no token is exchanged and no address is asked for.
 */
import {
  carriedPlugin,
  personResolveOutput,
  pluginInstalled,
  pluginsInstalledIn,
  substratError,
  z,
  type CarriedPlugin,
  type contractBindingTo,
  type PersonResolveInput,
  type PluginInstalled,
  type PrincipalId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import type { InvokeOptions, ScopeHost } from '@substrat-run/kernel';

/** What a plugin's own object says of a scope (adapter-cloudflare's `PluginScopeState`). */
export interface PluginScopeStateHere {
  readonly plugin: string | null;
  readonly tenantId: string | null;
  readonly home: string | null;
  readonly carried: 'yes' | 'missing' | 'protocol' | null;
  readonly deleted: boolean;
}

/** What the door asks of the app's own host and of its view for a plugin. */
export interface PluginDoorHost {
  askPersonForPlugin?(tenantId: TenantId, scopeId: ScopeId, installed: { readonly plugin: string; readonly scopeId: ScopeId; readonly resolve: string }, person: PersonResolveInput): Promise<unknown>;
  forPlugin?(plugin: string): Pick<ScopeHost, 'getScope'>;
}

/** What the platform's surface asks of a plugin's view besides what it asks of any scope's host. */
export interface PluginScopeVerbs {
  pluginStateLocal(scopeId: ScopeId): Promise<PluginScopeStateHere>;
  applyContractBindingsLocal(tenantId: TenantId, scopeId: ScopeId, bindings: readonly z.infer<typeof contractBindingTo>[]): Promise<{ bound: number; unbound: number }>;
}

/** The plugin, as this script carries it now. Recorded and not carried is a plugin that is shut, never one to look for elsewhere. */
export function pluginHere(plugin: string): CarriedPlugin {
  const carried = carriedPlugin(plugin);
  if (!carried) throw substratError('unavailable', `this app's script carries no '${plugin}', so it is shut here; its data is kept`);
  return carried;
}

/** The plugin that answers `contract` inside this home scope, or undefined: the contract is another app's to answer. */
export const pluginAnswering = (settings: Readonly<Record<string, string>>, contract: string): PluginInstalled | undefined =>
  pluginsInstalledIn(settings).find((p) => p.contracts.includes(contract));

/** The record a provision writes, held to what the carried plugin offers and to what the home has already. */
export function pluginRecord(carried: CarriedPlugin, settings: Readonly<Record<string, string>>, wanted: PluginInstalled): string {
  for (const contract of wanted.contracts) {
    if (!carried.offers.some((o) => o.contract === contract)) throw substratError('validation_failed', `'${wanted.plugin}' does not offer ${contract}`);
  }
  for (const held of pluginsInstalledIn(settings)) {
    if (held.plugin === wanted.plugin && held.scopeId !== wanted.scopeId) throw substratError('conflict', `this home scope has '${held.plugin}' in another scope already`);
    const both = held.plugin === wanted.plugin ? undefined : held.contracts.find((c) => wanted.contracts.includes(c));
    if (both) throw substratError('conflict', `${both} is answered here by '${held.plugin}' already`);
  }
  return JSON.stringify(pluginInstalled.parse(wanted));
}

const answers = new WeakMap<object, z.ZodType>();
/** A member's answer as its contract says it: the value declared, or a page of them, since an offer names a page's row. */
function answerOf(output: Readonly<Record<string, unknown>>): z.ZodType {
  let schema = answers.get(output);
  if (!schema) {
    const one = z.fromJSONSchema(output as Parameters<typeof z.fromJSONSchema>[0]);
    schema = z.union([one, z.strictObject({ entries: z.array(one), nextCursor: z.string().nullable() })]);
    answers.set(output, schema);
  }
  return schema;
}

/**
 * One member of a contract a plugin inside this app answers, called as the person signed in here.
 *
 * Who they are and what they may do is this app's answer, asked on every call, so access taken away holds from
 * the next one. The call carries the plugin's roles that answer maps to and the contract's keys as its ceiling,
 * which the plugin's scope counts only while it is bound to this home scope. Both apps have one owner in the
 * first version, so the call may write (D-96). What comes back is another app's data: it is handed on only as the
 * contract declares it.
 */
export async function callPluginAsPerson<O>(
  host: PluginDoorHost,
  at: { readonly tenantId: TenantId; readonly scopeId: ScopeId },
  person: PersonResolveInput & { readonly principal: PrincipalId },
  installed: PluginInstalled,
  call: { readonly contract: string; readonly member: string; readonly input: unknown; readonly keys?: readonly string[] | undefined; readonly options?: InvokeOptions | undefined },
): Promise<O> {
  if (!host.forPlugin || !host.askPersonForPlugin) throw substratError('unavailable', `this app's host runs no plugin inside it, so '${installed.plugin}' is shut`);
  const carried = pluginHere(installed.plugin);
  const offer = carried.offers.find((o) => o.contract === call.contract);
  const serves = offer && Object.hasOwn(offer.operations, call.member) ? offer.operations[call.member] : undefined;
  if (!offer || serves === undefined) throw substratError('not_found', `'${installed.plugin}' answers no '${call.member}' of ${call.contract}`);

  const { principal, issuer, sub, verifiedEmail } = person;
  const asked = await host.askPersonForPlugin(at.tenantId, at.scopeId, { plugin: carried.plugin, scopeId: installed.scopeId, resolve: installed.resolve }, { issuer, sub, verifiedEmail });
  const known = personResolveOutput.parse(asked).person;
  const roles = known?.status === 'active' && known.id === principal ? [...new Set(known.roles.flatMap((r) => (Object.hasOwn(carried.hostRoles, r) ? carried.hostRoles[r]! : [])))] : [];
  if (roles.length === 0) throw substratError('forbidden', `you have no access to '${carried.plugin}' here`);

  const keys = offer.permissions.filter((k) => call.keys === undefined || call.keys.includes(k));
  const scope = await host.forPlugin(installed.plugin).getScope(principal, at.tenantId, installed.scopeId, {
    delegation: { actor: installed.app, scope: [], bound: [{ contract: call.contract, keys }], via: { vertical: installed.app, scope: at.scopeId }, roles },
  });
  const answer = answerOf(serves.output).safeParse(await scope.invoke(serves.operation, call.input, call.options));
  // Not `unavailable`: a call that wrote has written, and asking again would write twice.
  if (!answer.success) {
    const at = answer.error.issues[0]?.path.join('.') ?? '';
    throw substratError('internal', `'${installed.plugin}' answered '${call.member}' of ${call.contract} with something the contract does not declare${at ? ` (at '${at}')` : ''}`);
  }
  return answer.data as O;
}
