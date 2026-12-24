/**
 * D-89 (Q5): the spellings the one dependency replaces, read off what a push records, so the three things
 * that act on them (the warning a push is answered with, the refusal behind a switch that is off, and the
 * read of which running versions still write one) share one reading, `oldSpellingsOf` in contracts.
 *
 * Nothing here stops a running version. The refusal is of a PUSH only, and only while the switch is on; a
 * version already stored, promoted or installed keeps running whatever it wrote. The read is what says
 * when the switch can go on: when no running version writes one.
 */
import { runningVersionOf, type HostAdmin, type ServingPointer } from '@substrat-run/kernel';
import {
  oldSpellingsOf,
  replacementDependenciesOf,
  storedDeployManifest,
  type OldSpelling,
  type OldSpellingInput,
  type PlatformActorId,
} from '@substrat-run/contracts';
import { importSpellingWarning } from './import-spellings.js';

/**
 * The warning a push is answered with for `substrat.calls` and `substrat.people`, with the exact
 * `dependencies` to write in their place, or null when the version writes neither. An import that names its
 * sender has its own text (`importSpellingWarning`).
 */
export function oldSpellingWarning(manifest: OldSpellingInput): string | null {
  const found = oldSpellingsOf(manifest).filter((s) => s.spelling !== 'imports');
  if (found.length === 0) return null;
  const spelled = found.map((s) => `\`substrat.${s.spelling}\``).join(' and ');
  return (
    `this version writes ${spelled} (${found.map((s) => s.detail).join('; ')}), ${found.length > 1 ? 'spellings' : 'a spelling'} the one dependency replaces (D-89). ` +
    `${found.length > 1 ? 'They keep' : 'It keeps'} working; a release announced at least 90 days ahead will refuse ${found.length > 1 ? 'them' : 'it'}.\n` +
    `  Write instead: "dependencies": ${JSON.stringify(replacementDependenciesOf(manifest))}, and drop ${spelled}.`
  );
}

/**
 * Why a push is refused while the switch is on: each spelling it still writes, and what replaces it. Null
 * when it writes none.
 */
export function oldSpellingRefusal(manifest: OldSpellingInput): string | null {
  const found = oldSpellingsOf(manifest);
  if (found.length === 0) return null;
  const parts = [oldSpellingWarning(manifest), importSpellingWarning(manifest.registry?.imports)].filter((p): p is string => p !== null);
  return `the old spellings of a dependency between two apps are refused on this control plane (D-89): ${parts.join('\n')}`;
}

/** What `GET /old-spellings` answers. */
export interface OldSpellingsReading {
  /** Active installs read, across every app. */
  installs: number;
  /** Of those, the installs running a version that writes an old spelling. */
  withOldSpelling: number;
  /** Installs whose running version has no readable manifest: counted apart, never as clean. */
  unreadable: number;
  /** One row per running version that writes an old spelling, most installs first. */
  running: { vertical: string; versionId: string; version: string | null; installs: number; spellings: OldSpelling[] }[];
}

type ReadAdmin = Pick<HostAdmin, 'listVerticals' | 'listScopes' | 'verticalServing' | 'versionManifest' | 'getVersion'>;

/**
 * Which running versions still write an old spelling: every app's active installs, each by the version its
 * script runs (`runningVersionOf`), each distinct version's recorded manifest read once. Read-only, and
 * nothing is woken: the directory's scope rows and the version manifests are all it reads.
 */
export async function readOldSpellings(admin: ReadAdmin, actor: PlatformActorId): Promise<OldSpellingsReading> {
  const reading: OldSpellingsReading = { installs: 0, withOldSpelling: 0, unreadable: 0, running: [] };
  for (const { slug: vertical } of await admin.listVerticals(actor)) {
    const [scopes, state] = await Promise.all([admin.listScopes(actor, { vertical, status: 'active' }), admin.verticalServing(actor, vertical)]);
    const serving: ServingPointer | null = state
      ? { ref: state.ref, versionId: state.versionId, ...(state.earlier ? { earlier: state.earlier } : {}) }
      : null;
    const perVersion = new Map<string, number>();
    for (const scope of scopes) {
      const id = runningVersionOf(scope, serving);
      if (id) perVersion.set(id, (perVersion.get(id) ?? 0) + 1);
      reading.installs += 1;
      if (!id) reading.unreadable += 1;
    }
    for (const [versionId, installs] of perVersion) {
      const json = await admin.versionManifest(actor, vertical, versionId);
      const parsed = json ? storedDeployManifest.safeParse(safeJson(json)) : null;
      if (!parsed?.success) {
        reading.unreadable += installs;
        continue;
      }
      const spellings = oldSpellingsOf(parsed.data);
      if (spellings.length === 0) continue;
      reading.withOldSpelling += installs;
      const version = await admin.getVersion(actor, versionId, vertical).catch(() => null);
      reading.running.push({ vertical, versionId, version: version?.version ?? null, installs, spellings });
    }
  }
  reading.running.sort((a, b) => b.installs - a.installs || a.vertical.localeCompare(b.vertical));
  return reading;
}

function safeJson(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}
