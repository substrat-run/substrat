/**
 * D-84, `docs/rfc/plugin-listing.md` §6 (#3615): a release of a plugin that adds to what the install
 * review showed is ranked major, so the tenant's admin sees it at the move between majors
 * (`adopt-major`), where the review is shown again.
 *
 * An install follows its publisher within a major (K-65), and nothing asks the admin again inside
 * one. What the review showed is therefore the ceiling a release may not raise. The review is
 * computed from named fields of the stored manifest (`INSTALL_REVIEW_SOURCES`, contracts), and this
 * compares exactly those, field by field, for the two versions: no list of what widens is kept here,
 * so a fact the review gains is ranked once its source is named in that map (the review's own type
 * holds the two together).
 *
 * What counts as growth: a value the head has and the base does not (a key, an element of a list, a
 * whole field), or a value of the same field that is not the same (a number raised, a mode dropped).
 * Lists are sets: order moves nothing, and an element of a list of records that changed counts as a
 * new one. A direction no generic comparison can read is ranked as growth, as what cannot be ranked
 * is major everywhere here. Only removal is left alone: a field or element the head no longer has
 * narrows what the admin saw. A migration follows today's rule (§6), and a version's labels are not
 * read.
 *
 * Declared, not switched: it judges a pair of manifests when either side's model says `plugin:
 * true` (D-84), so every other app ranks as it did. A field the base lacks reads as absent, so the
 * first outbound host or key a plugin adds is growth.
 */
import { INSTALL_REVIEW_MANIFEST_FIELDS } from '@substrat-run/contracts';

/** One widening: a fact the head carries and the base does not. Structural, as `Change` is. */
export interface PluginWideningChange {
  readonly level: 'major';
  readonly artifact: 'manifest';
  readonly path: string;
  readonly detail: string;
  readonly flagged: true;
}

type Json = Record<string, unknown>;

const objectOf = (v: unknown): Json | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);

function parse(text: string | null | undefined): Json | null {
  if (!text) return null;
  try {
    return objectOf(JSON.parse(text));
  } catch {
    return null;
  }
}

/** A value's JSON with keys sorted and lists as sets, so only meaning is compared. */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).sort().join(',')}]`;
  const o = objectOf(v);
  if (o) return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canon(o[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'undefined';
}

const short = (v: unknown): string => {
  const s = canon(v);
  return s.length > 140 ? `${s.slice(0, 137)}...` : s;
};

/** What `head` holds that `base` does not, as sentences by path. Removal is not growth. */
function growth(path: string, base: unknown, head: unknown, out: { path: string; detail: string }[]): void {
  if (head === undefined || canon(base) === canon(head)) return;
  if (base === undefined) {
    out.push({ path, detail: `added: ${short(head)}` });
  } else if (Array.isArray(base) && Array.isArray(head)) {
    const had = new Set(base.map(canon));
    for (const e of head) if (!had.has(canon(e))) out.push({ path, detail: `gains ${short(e)}` });
  } else if (objectOf(base) && objectOf(head)) {
    const [b, h] = [base as Json, head as Json];
    for (const k of Object.keys(h).sort()) growth(`${path}.${k}`, b[k], h[k], out);
  } else {
    out.push({ path, detail: `changed from ${short(base)} to ${short(head)}` });
  }
}

/** A field of a manifest by `a` or `model.a` path. */
const fieldOf = (raw: Json, field: string): unknown => {
  const [head, ...rest] = field.split('.');
  return rest.reduce<unknown>((v, k) => objectOf(v)?.[k], raw[head!]);
};

const isPlugin = (raw: Json): boolean => objectOf(raw.model)?.plugin === true;

/**
 * What the head manifest adds to what the install review showed at the base, each a `major`
 * change. Empty when either side is no manifest, neither says it is a plugin, or nothing grew: a
 * manifest that cannot be read is ranked by the rules that already rank an unreadable artifact,
 * never here.
 */
export function pluginWidening(baseManifestJson: string | null | undefined, headManifestJson: string | null | undefined): PluginWideningChange[] {
  const base = parse(baseManifestJson);
  const head = parse(headManifestJson);
  if (!base || !head || !(isPlugin(base) || isPlugin(head))) return [];
  const grown: { path: string; detail: string }[] = [];
  for (const field of INSTALL_REVIEW_MANIFEST_FIELDS) growth(field, fieldOf(base, field), fieldOf(head, field), grown);
  // Removal is not growth, with this one exception: a declared `outbound` (even `[]`) restricts direct
  // egress to its hosts, and a manifest that declares none leaves egress unenforced
  // (`outboundOfManifestJson`: absent reads as null, unenforced). Dropping the list lifts the restriction
  // the admin reviewed.
  if (Array.isArray(fieldOf(base, 'outbound')) && fieldOf(head, 'outbound') === undefined) {
    grown.push({ path: 'outbound', detail: 'no longer declared: direct outbound egress is no longer restricted to the hosts the admin reviewed' });
  }
  return grown.map(({ path, detail }) => ({
    level: 'major',
    artifact: 'manifest',
    path,
    detail: `${detail} — the install review the admin read no longer shows it`,
    flagged: true,
  }));
}
