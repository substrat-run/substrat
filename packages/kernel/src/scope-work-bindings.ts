/**
 * The platform bindings a scope object counts its own rows through (#3316), by origin — the
 * vertical's operation or a platform verb — into an Analytics Engine dataset. Named here, beside
 * `MIGRATIONS_DIGEST_BINDING`, because the uploader (control-plane-api) injects them and the scope
 * host (adapter-cloudflare) reads them, and neither may import the other.
 */

/** The Analytics Engine dataset binding. No binding, no count: the host runs unmetered. */
export const SCOPE_WORK_BINDING = 'SUBSTRAT_SCOPE_WORK';

/** The vertical's slug, as plain text, so each point names the vertical without a directory read. */
export const SCOPE_WORK_VERTICAL_BINDING = 'SUBSTRAT_VERTICAL';

/**
 * Which script the object runs in, as plain text: `live` on the vertical's serving script, `preview`
 * on a version's own script (which is where a preview's fork lands). The script is what Cloudflare
 * bills a namespace under, so this is the same split its analytics make.
 */
export const SCOPE_WORK_KIND_BINDING = 'SUBSTRAT_SCRIPT_KIND';

/** The two values {@link SCOPE_WORK_KIND_BINDING} holds. */
export type ScopeWorkScriptKind = 'live' | 'preview';

/**
 * K-69, #3540: the origins a scope's declared schedules run under — the schedule's own operation
 * (`schedule`), a derived purge (`purge`) and the sweeper's bookkeeping in the scope (`sweep`). The
 * scope sweeper's pass runs them on a fixed cadence; the scope's own due alarm runs them when its
 * rows say something is due. Which of the two ran a point is its trigger.
 */
export const SCOPE_WORK_SCHEDULED_ORIGINS = ['schedule', 'purge', 'sweep'] as const;

/**
 * What ran a point under a {@link SCOPE_WORK_SCHEDULED_ORIGINS | scheduled origin}: the sweeper's
 * pass on its fixed cadence, or the scope's own alarm for work due by event.
 *
 * The object stamps it only where its due alarm can run at all (`SUBSTRAT_PURGE_DUE=event` and
 * something declared due by event). Elsewhere there is no due alarm, so the point carries none and
 * every such point is the cadence's, by construction.
 */
export type ScopeWorkTrigger = 'cadence' | 'due';

/**
 * Whether a point's rows are a fixed cadence's cost (#3540: "a fixed cadence is counted in the cost
 * per tenant"): a scheduled origin, run by anything but the scope's due alarm. The one rule the
 * scope host's stamp and a reader of the points share.
 */
export function isFixedCadenceWork(origin: string, trigger: string | null | undefined): boolean {
  return (SCOPE_WORK_SCHEDULED_ORIGINS as readonly string[]).includes(origin) && trigger !== 'due';
}
