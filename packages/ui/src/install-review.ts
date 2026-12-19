/**
 * What a person reads before an app is installed: the control plane's install review, in sentences,
 * and against the version it replaces. Pure, so a test can hold it; `wa/InstallReview.tsx` draws it,
 * for the studio's install of a plugin somebody built (D-94) and for any other screen that installs.
 *
 * The review is the plane's, shaped by `InstallReview` in control-plane-api, so every field here is
 * read as possibly absent. One the review could not read is said to be unreadable, and one a version
 * never declared is said to be unstated: neither may look like "none".
 */

export interface ShownReview {
  vertical: string;
  version: { versionId: string; version: string };
  permissions?: {
    permissions?: { key: string; description: string }[];
    roles?: { key: string; permissions: string[] }[];
  } | null;
  ownerGrants?: string[] | null;
  migrations?: { moduleId: string; version: string; moves?: Record<string, string>; discards?: Record<string, string> }[] | null;
  apps?: { declared: boolean; named: { app: string; via: string[] }[] };
  outbound?: string[] | null;
  publicRead?: { maxBytes: number } | null;
  connectors?: { label: string; description: string; fields?: { reaches?: true }[] }[] | null;
  unreadable?: string[];
}

/** What is asked about: the version to install, the one it replaces, and the entitlement keys the install adds. */
export interface InstallReviewInput {
  review: ShownReview;
  replaces?: ShownReview | null;
  entitlements?: readonly string[];
}

export interface ReviewLine {
  text: string;
  /** Against the version it replaces: `new` is not in that one, `gone` only in that one. Absent on a first install. */
  change?: 'new' | 'gone';
  /** Something is lost or could not be shown: never one line among others. */
  warn?: true;
}

export interface ReviewSection {
  title: string;
  lines: ReviewLine[];
}

const NONE = 'Nothing.';
const UNREADABLE: ReviewLine = { text: 'This could not be read.', warn: true };
/** The fields the plane may name in `unreadable`, as a person reads them. One it adds later is shown by its own name. */
const FIELDS: Record<string, string> = {
  manifest: 'What it declares about itself',
  registry: 'What people can do in it',
  ownerGrants: 'What you can do in it as its owner',
  dependencies: 'Which apps it needs',
  outbound: 'Which web addresses it uses',
  publicRead: 'Whether it reads public web pages',
  connectors: 'Which services it connects to',
};

function linesOf(r: ShownReview): { title: string; lines: ReviewLine[] }[] {
  const keys = r.permissions?.permissions ?? null;
  const describe = (key: string): string => keys?.find((p) => p.key === key)?.description ?? key;
  const migrations = r.migrations ?? null;
  // A field that could not be read arrives as null too, which for these two otherwise means "declares none".
  const lost = (field: string): boolean => (r.unreadable ?? []).some((f) => f === field || f === 'manifest');
  const reaches: ReviewLine[] = r.outbound == null
    ? [{ text: 'It was built without saying which web addresses it uses.', warn: true }]
    : r.outbound.map((host) => ({ text: host }));
  if (r.publicRead) reaches.push({ text: 'Any public web page, to read only.' });
  for (const c of r.connectors ?? []) {
    reaches.push({ text: `${c.label}, once somebody connects it.` });
    // D-98: no host of the list says this one, so it is a line of its own.
    if (c.fields?.some((f) => f.reaches)) reaches.push({ text: `For ${c.label}, the server whose address the person connecting types in.` });
  }
  return [
    {
      title: 'What people can do in it',
      lines: keys === null
        ? [UNREADABLE]
        : keys.map((p) => {
          const roles = (r.permissions?.roles ?? []).filter((role) => role.permissions.includes(p.key)).map((role) => role.key);
          return { text: roles.length ? `${p.description} (${roles.join(', ')})` : p.description };
        }),
    },
    { title: 'What you can do in it as its owner', lines: lost('ownerGrants') ? [UNREADABLE] : (r.ownerGrants ?? []).map((key) => ({ text: describe(key) })) },
    { title: 'Which apps it uses', lines: lost('manifest') ? [UNREADABLE] : (r.apps?.named ?? []).map((a) => ({ text: a.app })) },
    { title: 'What it reaches outside', lines: reaches },
    {
      title: 'What it changes in its own stored data',
      lines: migrations === null
        ? [UNREADABLE]
        : migrations.flatMap((m): ReviewLine[] => [
          { text: `${m.moduleId} ${m.version}` },
          ...Object.entries(m.discards ?? {}).map(([target, reason]): ReviewLine => ({ text: `Deletes ${target}: ${reason}`, warn: true })),
          ...Object.entries(m.moves ?? {}).map(([from, to]): ReviewLine => ({ text: `Moves ${from} to ${to}` })),
        ]),
    },
  ];
}

/** The review as sections of sentences, each line marked against the version it replaces. */
export function installReviewSections({ review, replaces, entitlements = [] }: InstallReviewInput): ReviewSection[] {
  const before = replaces ? linesOf(replaces) : null;
  const sections = linesOf(review).map(({ title, lines }, i): ReviewSection => {
    const was = before?.[i]?.lines;
    const marked = was
      ? [
        ...lines.map((l): ReviewLine => (was.some((w) => w.text === l.text) ? l : { ...l, change: 'new' })),
        // A migration the new version does not list is not undone by it, so it is not shown as gone.
        ...(title === 'What it changes in its own stored data' ? [] : was.filter((w) => !lines.some((l) => l.text === w.text)).map((w): ReviewLine => ({ ...w, change: 'gone' }))),
      ]
      : lines;
    return { title, lines: marked.length ? marked : [{ text: NONE }] };
  });
  if (entitlements.length) {
    sections.push({ title: 'What it switches on for the whole team', lines: entitlements.map((e) => ({ text: e })) });
  }
  const unreadable = review.unreadable ?? [];
  if (unreadable.length) {
    sections.push({ title: 'What could not be shown', lines: unreadable.map((field) => ({ text: FIELDS[field] ?? field, warn: true })) });
  }
  return sections;
}
