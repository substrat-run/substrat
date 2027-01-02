/**
 * Track B, the end form (scope-facets.md §7): empty the second copy of a scope that an unfinished way back left in its
 * old object (`ScriptScopeForm.left`), so an erasure and a deletion of the scope reach all of it again.
 *
 * This deletes a copy of a tenant's store, and nothing of ours puts it back (Cloudflare's point-in-time recovery of the
 * object goes on for its 30 days, as after every erasure). So it takes one scope a call, from staff with a reason, and only
 * where the facet serves the scope with its rows and the object holds nothing but what beginning a scope writes. One
 * other row, or one nobody can place, refuses it, and no word gets past that: a person looks. In production each use of
 * `apply` needs the owner's own yes.
 *
 * Under the script's exclusive hold, in this order: both sides are read, the asking is on record, the object is emptied
 * where it is as the asker's reading named it, and the scope leaves the list. The last two writes rest on the record as
 * it was read first: a script taken back and turned again since may have begun this scope, or another, there once more,
 * and then the scope stays on the list. A call cut short is ended by the same call:
 * an object that is empty already is that step done.
 */
import { LEFT_COPY_BEGUN, LEFT_COPY_KEYED, leftCopyValue, SCOPE_TABLE_PAGE_MAX, type LeftCopyMark, type LeftCopyReading, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { asHolder, formNowOf, formWriter, standingOf, type EndFormDeps } from './scope-end-form.js';
import { scopeFormRefusal as refusal } from './script-form-hold.js';
import type { VerticalClient } from './vertical-client.js';

type Rows = { table: string; rows: number }[];

export interface LeftCopyAsk {
  readonly tenantId: TenantId;
  readonly scopeId: ScopeId;
  readonly reason: string;
  /** Empty it. Absent: both sides are read, and nothing changes. */
  readonly apply: boolean;
  /** The reading `apply` rests on. */
  readonly expect?: LeftCopyMark;
}

export interface LeftCopyAnswer {
  readonly outcome: 'read' | 'cleared';
  /** The old object as it was read, `other` being the rows of it that beginning a scope does not write. */
  readonly object: LeftCopyMark & { readonly empty: boolean; readonly tables: Rows; readonly other: Rows };
  readonly facet: { readonly tables: Rows };
  /** Why it is not emptied. None: `apply` with this reading empties it. */
  readonly refusals: readonly string[];
}

const listed = (rows: Rows) => rows.map((r) => `${r.table}: ${r.rows}`).join(', ');

/** Every row of one of the facet's tables, as the answer's columns name them. */
async function rowsOf(client: VerticalClient, scopeId: ScopeId, table: string): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  for (;;) {
    const page = await client.readScopeTable(scopeId, { table, limit: SCOPE_TABLE_PAGE_MAX, offset: rows.length });
    rows.push(...page.rows.map((r) => Object.fromEntries(page.columns.map((c, i) => [c, r[i]]))));
    if (page.rows.length === 0 || rows.length >= page.rowCount) return rows;
  }
}

/** The directory's rows in the object that the facet does not hold the same (`leftCopyValue`), as a count by table. */
async function notInFacet(client: VerticalClient, scopeId: ScopeId, keyed: LeftCopyReading['keyed'], facet: Rows): Promise<Rows> {
  const missing: Rows = [];
  for (const table of [...new Set(keyed.map((k) => k.table))]) {
    const columns = LEFT_COPY_KEYED[table];
    const held = new Map<string, { gone: boolean; value: string | null }>();
    if (columns && facet.some((f) => f.table === table)) {
      for (const r of await rowsOf(client, scopeId, table)) held.set(JSON.stringify(columns.map((c) => r[c])), { gone: r['revoked_at'] != null, value: leftCopyValue(table, r) });
    }
    // One taken back in the object and standing in the facet is a change the facet never heard of.
    const rows = keyed.filter((k) => {
      if (k.table !== table) return false;
      const there = held.get(k.key);
      return !there || there.value !== k.value || (k.gone && !there.gone);
    }).length;
    if (rows > 0) missing.push({ table, rows });
  }
  return missing;
}

export async function clearLeftCopy(deps: EndFormDeps, slug: string, ref: string, ask: LeftCopyAsk): Promise<LeftCopyAnswer> {
  const { admin, actor } = deps;
  const { tenantId, scopeId } = ask;
  return asHolder(deps, ref, async (renew) => {
    const form = await admin.scriptScopeForm!(actor, ref);
    if (form?.state !== 'supervised' || (await formNowOf(deps, ref)) !== 'supervised') throw refusal(`'${ref}' is not turned to the end form, or a change of it is under way. Nothing was changed`);
    if (!form.left?.includes(scopeId)) throw refusal(`no copy of scope ${scopeId} is on record as left in its old object on '${ref}'. This call changed nothing; an earlier one may have cleared it: the admin log says so (clearLeftScopeCopy)`);
    const client = await deps.clientFor(ref, { tenantId, id: scopeId });
    if (!client) throw refusal(`nothing reaches the script '${ref}'. Nothing was changed`);
    const { keyed, refused, ...object } = await client.leftCopy({ tenantId, scopeId });

    const refusals: string[] = refused === null ? [] : [`the old object is no left copy: ${refused}`];
    const standing = await standingOf(deps, ref, { tenantId, scopeId, copy: false, moves: [] }, false);
    const facet: Rows = standing === 'supervised'
      ? (await client.listScopeTables(scopeId)).filter((t) => t.rowCount > 0).map((t) => ({ table: t.name, rows: t.rowCount }))
      : [];
    const scope = await admin.getScopeRecord(actor, tenantId, scopeId);
    if (scope?.servingRef && scope.servingRef !== ref) refusals.push(`the scope was moved since and is served by '${scope.servingRef}'. Move it back here with its data and ask again, or take '${ref}' back to both forms`);
    else if (standing !== 'supervised' || scope?.servingRef !== ref) refusals.push(`the facet does not serve the scope here (${standing})`);
    else if (!facet.some((f) => !LEFT_COPY_BEGUN.includes(f.table))) refusals.push('the facet holds no row of the scope, so the old object may be the only copy');
    else if (!(await rowsOf(client, scopeId, '_substrat_meta')).some((m) => m['key'] === 'provisioned_for' && m['value'] === tenantId)) refusals.push('the facet does not say it is this team\'s');
    const other: Rows = [...object.other];
    for (const m of refusals.length === 0 ? await notInFacet(client, scopeId, keyed, facet) : []) {
      const at = other.findIndex((o) => o.table === m.table);
      if (at < 0) other.push(m);
      else other[at] = { table: m.table, rows: other[at]!.rows + m.rows };
    }
    if (other.length > 0) refusals.push(`the old object holds rows that beginning a scope does not write, or that the facet does not hold (${listed(other)}). A person has to look at them`);

    // Nothing is there to lose: what is left to do is the list.
    const stands = object.empty && refused === null ? [] : refusals;
    const answer = (outcome: LeftCopyAnswer['outcome']): LeftCopyAnswer => ({ outcome, object: { ...object, other }, facet: { tables: facet }, refusals: stands });
    if (!ask.apply) return answer('read');
    if (stands.length > 0) throw refusal(`the old object of scope ${scopeId} was not emptied: ${stands.join('; ')}. Nothing was changed`);

    const writeForm = formWriter(deps, slug, ref, form);
    const write = (step: 'asked' | 'done', left: readonly ScopeId[]) =>
      writeForm({ state: 'supervised', at: form.at, ...(left.length > 0 ? { left: [...left] } : {}) }, { tenantId, scopeId, reason: ask.reason, step, tables: object.tables });
    if (!object.empty) {
      const { expect } = ask;
      if (!expect || expect.loadStamp !== object.loadStamp || expect.revision !== object.revision) {
        throw refusal(`the old object of scope ${scopeId} is not as the reading you name says: read it again without \`apply\`, and ask with the \`loadStamp\` and \`revision\` it answers. Nothing was changed`);
      }
      await renew();
      await write('asked', form.left);
      await client.emptyLeftCopy({ tenantId, scopeId, expect });
    }
    await renew();
    await write('done', form.left.filter((s) => s !== scopeId));
    return answer('cleared');
  });
}
