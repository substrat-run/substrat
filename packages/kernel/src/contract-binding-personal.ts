/**
 * D-89 (row 14 step 3-3): which of a binding's contracts its caller uses with personal data.
 *
 * An offered operation's personal fields are withheld from a bound caller whose use does not take
 * personal data. Whether it does is the caller's own declaration, reviewed in its permission diff and
 * carried on its registry (`registry.uses`, only the uses wider than the default). The directory's
 * binding rows name the contracts alone, and its per-tenant object holds no versions, so the main
 * directory reads each caller's RUNNING manifest here, after either store has listed the bindings, the
 * way the event relay reads a bound install's uses: the version its script serves, an earlier major's
 * or a named environment's included.
 */
import { permissionRegistryUse, z } from '@substrat-run/contracts';
import { ENVIRONMENT_SCRIPT_JOIN_SQL } from './app-environments.js';
import type { ContractBindingTo, ContractBindingsOfTarget } from './peer.js';
import type { SwitchSql } from './system-switch.js';
import { SCRIPT_SERVING_VERSION_SQL } from './release-within-major.js';
import { isPrimaryScopeRow } from './scope-identity.js';

const registryUses = z.array(permissionRegistryUse);

/**
 * The contracts each of `callerScopeIds` runs a use of with personal data, by scope. A manifest that
 * does not parse, or a uses list that does not, names none: the fields stay withheld.
 */
export function personalUsesIn(sql: SwitchSql, callerScopeIds: readonly string[]): ReadonlyMap<string, ReadonlySet<string>> {
  return usesIn(sql, callerScopeIds).personal;
}

/**
 * D-89 part C: the same read, naming as well the contracts each caller uses as the person signed in to
 * it (`as: 'person'`). A manifest that does not parse names none: the install keeps the keys as itself,
 * which it held before the use was carried at all.
 */
function usesIn(
  sql: SwitchSql,
  callerScopeIds: readonly string[],
): { personal: Map<string, Set<string>>; person: Map<string, Set<string>> } {
  const out = new Map<string, Set<string>>();
  const person = new Map<string, Set<string>>();
  if (callerScopeIds.length === 0) return { personal: out, person };
  const rows = sql.all(
    `SELECT r.scope_id, CASE WHEN json_valid(r.manifest) THEN json_extract(r.manifest, '$.registry.uses') END AS uses_json
       FROM (SELECT s.scope_id,
                    CASE WHEN s.serving_ref IS NOT NULL AND ae.serving_ref IS NULL
                         THEN sv.manifest_json ELSE vv.manifest_json END AS manifest
               FROM scopes s
               LEFT JOIN vertical_versions vv ON vv.id = s.vertical_version_id
               LEFT JOIN verticals vr ON vr.slug = s.vertical
               LEFT JOIN vertical_versions sv ON sv.id = ${SCRIPT_SERVING_VERSION_SQL}
               ${ENVIRONMENT_SCRIPT_JOIN_SQL}
              WHERE s.scope_id IN (SELECT value FROM json_each(?))) r`,
    JSON.stringify([...new Set(callerScopeIds)]),
  ) as { scope_id: string; uses_json: string | null }[];
  for (const row of rows) {
    if (!row.uses_json) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(row.uses_json);
    } catch {
      continue;
    }
    const uses = registryUses.safeParse(raw);
    if (!uses.success) continue;
    const contracts = new Set(uses.data.filter((u) => u.personalData).map((u) => u.contract));
    if (contracts.size > 0) out.set(row.scope_id, contracts);
    const asPerson = new Set(uses.data.filter((u) => u.as === 'person').map((u) => u.contract));
    if (asPerson.size > 0) person.set(row.scope_id, asPerson);
  }
  return { personal: out, person };
}

/**
 * The production installs each caller that is no install stands for (D-83): the install it was forked
 * from when that is an active install of its app, else every active install of its app in its tenant.
 * An install is not listed: it stands for itself.
 */
function installsOfIn(sql: SwitchSql, callerScopeIds: readonly string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (callerScopeIds.length === 0) return out;
  const rows = sql.all(
    `SELECT scope_id, tenant_id, vertical, kind, forked_from FROM scopes WHERE scope_id IN (SELECT value FROM json_each(?))`,
    JSON.stringify([...new Set(callerScopeIds)]),
  ) as { scope_id: string; tenant_id: string; vertical: string | null; kind: string | null; forked_from: string | null }[];
  for (const row of rows) {
    if (isPrimaryScopeRow(row) || !row.vertical) continue;
    const installs = (sql.all(
      "SELECT scope_id, kind, forked_from FROM scopes WHERE tenant_id = ? AND vertical = ? AND status = 'active' ORDER BY scope_id",
      row.tenant_id, row.vertical,
    ) as { scope_id: string; kind: string | null; forked_from: string | null }[]).filter(isPrimaryScopeRow).map((r) => r.scope_id);
    out.set(row.scope_id, row.forked_from && installs.includes(row.forked_from) ? [row.forked_from] : installs);
  }
  return out;
}

/**
 * `bindings`, each naming the contracts its caller's running version uses with personal data
 * (`personal`), and those it uses as the person signed in to it (`person`, D-89 part C).
 *
 * A caller that is a named environment's scope (its binding derived from its install's,
 * `scopeContractBindingsIn`) is never given more than its app's production install: an environment may
 * serve a version production has not promoted, past no checkpoint, and one forked from production holds
 * its people. So its `personal` is its own use's AND production's, and its `person` is production's:
 * a contract production uses as the person stays one the environment holds no key for as itself, and
 * one production uses as the app is not made a person's in the environment, whose delegation through
 * the binding production does not have. With several installs, a contract is personal only where every
 * one takes it, and a person's where any one acts as the person. With none, nothing is personal.
 */
export function withPersonalUses(sql: SwitchSql, bindings: readonly ContractBindingTo[]): ContractBindingTo[] {
  const installsOf = installsOfIn(sql, bindings.map((b) => b.callerScopeId));
  const { personal, person } = usesIn(sql, [...bindings.map((b) => b.callerScopeId), ...[...installsOf.values()].flat()]);
  return bindings.map((b) => {
    const installs = installsOf.get(b.callerScopeId);
    const named = b.contracts.filter((c) =>
      personal.get(b.callerScopeId)?.has(c) && (!installs || (installs.length > 0 && installs.every((i) => personal.get(i)?.has(c)))));
    const asPerson = b.contracts.filter((c) =>
      installs ? installs.some((i) => person.get(i)?.has(c)) : person.get(b.callerScopeId)?.has(c));
    return {
      ...b,
      ...(named.length > 0 ? { personal: named } : {}),
      ...(asPerson.length > 0 ? { person: asPerson } : {}),
    };
  });
}

/** The same for every install's list, from one read. */
export function withPersonalUsesOfTargets(sql: SwitchSql, targets: readonly ContractBindingsOfTarget[]): ContractBindingsOfTarget[] {
  const all = withPersonalUses(sql, targets.flatMap((t) => t.bindings));
  let at = 0;
  return targets.map((t) => {
    const bindings = all.slice(at, at + t.bindings.length);
    at += t.bindings.length;
    return { targetScopeId: t.targetScopeId, bindings };
  });
}
