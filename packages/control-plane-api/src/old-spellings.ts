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
  OLD_SPELLINGS_NOT_COVERED,
  OLD_SPELLINGS_REFUSED,
  oldSpellingsOf,
  oldSpellingsUnreadOf,
  peopleOutsideCalls,
  peopleOutsideCallsText,
  replacementDependenciesOf,
  storedDeployManifest,
  type OldSpelling,
  type OldSpellingInput,
  type PlatformActorId,
} from '@substrat-run/contracts';
import { importSpellingWarning } from './import-spellings.js';

/**
 * The warning a push is answered with for `substrat.calls` and `substrat.people`, with the exact
 * `dependencies` to write in their place, and for a delegation that names an app; null when the version
 * writes none. An import that names its sender has its own text (`importSpellingWarning`).
 */
export function oldSpellingWarning(manifest: OldSpellingInput): string | null {
  const found = oldSpellingsOf(manifest).filter((s) => s.spelling === 'calls' || s.spelling === 'people');
  const parts: string[] = [];
  if (found.length > 0) {
    const outside = peopleOutsideCalls(manifest);
    // A master no call names has no dependency that means the same; the calls that remain still do.
    const fieldsSuggested = found.filter((s) => !(s.spelling === 'people' && outside !== undefined));
    const spelled = found.map((s) => `\`substrat.${s.spelling}\``).join(' and ');
    const replacement = replacementDependenciesOf(manifest);
    parts.push(
      `this version writes ${spelled} (${found.map((s) => s.detail).join('; ')}), ${found.length > 1 ? 'spellings' : 'a spelling'} the one dependency replaces (D-89). ` +
        `${found.length > 1 ? 'They keep' : 'It keeps'} working; a release announced at least 90 days ahead will refuse ${found.length > 1 ? 'them' : 'it'}.` +
        (replacement.length > 0 && fieldsSuggested.length > 0
          ? `\n  Write instead: "dependencies": ${JSON.stringify(replacement)}, and drop ${fieldsSuggested.map((s) => `\`substrat.${s.spelling}\``).join(' and ')}.`
          : '') +
        (outside !== undefined ? `\n  ${peopleOutsideCallsText(outside)}` : ''),
    );
  }
  const actors = oldSpellingsOf(manifest).find((s) => s.spelling === 'delegations');
  if (actors) {
    parts.push(
      `this version delegates to the apps ${actors.detail} by name (\`delegations[].actor\`), a spelling the one dependency replaces (D-89). ` +
        `It keeps working; a release announced at least 90 days ahead will refuse it.\n` +
        `  Write instead: offer a contract from the module (\`offers: [{ contract, permissions }]\`), which the calling app uses as the person and the tenant binds to this install; ` +
        `then drop the entry, or keep it on \`channels: ['mcp']\` with exactly the keys the offer opens where it also serves the MCP endpoint.`,
    );
  }
  return parts.length > 0 ? parts.join('\n') : null;
}

/**
 * Why a push is refused while the switch is on: each spelling it still writes, and what replaces it. Null
 * when it writes none.
 */
export function oldSpellingRefusal(manifest: OldSpellingInput): string | null {
  // Only the spellings the switch refuses: `peers` and a protocol capability are read, never refused here.
  if (!oldSpellingsOf(manifest).some((s) => OLD_SPELLINGS_REFUSED.includes(s.spelling))) return null;
  const parts = [oldSpellingWarning(manifest), importSpellingWarning(manifest.registry?.imports)].filter((p): p is string => p !== null);
  return `the old spellings of a dependency between two apps are refused on this control plane (D-89): ${parts.join('\n')}`;
}

/** What the read bounds itself by: apps, installs and distinct versions per answer. Past one it stops and says so. */
export const OLD_SPELLINGS_VERTICALS_MAX = 500;
export const OLD_SPELLINGS_INSTALLS_MAX = 20_000;
export const OLD_SPELLINGS_VERSIONS_MAX = 500;
const PAGE = 200;

/** What `GET /old-spellings` answers. */
export interface OldSpellingsReading {
  /** Active installs read, across the apps read. */
  installs: number;
  /** Of those, the installs running a version that writes an old spelling. */
  withOldSpelling: number;
  /** Installs whose running version has no readable manifest: counted apart, never as clean. */
  unreadable: number;
  /** One row per running version that writes an old spelling, most installs first. */
  running: { vertical: string; versionId: string; version: string | null; installs: number; spellings: OldSpelling[] }[];
  /**
   * One row per running version whose push did not record what a spelling is read from (a CLI from before
   * it), naming those spellings, most installs first: for them, absence from `running` says nothing.
   */
  unread: { vertical: string; versionId: string; version: string | null; installs: number; spellings: ('peers' | 'capabilities')[] }[];
  /** The spellings this read looks for. An empty `running` says nothing of any other. */
  covers: readonly OldSpelling['spelling'][];
  /** What it cannot read, and why (`OLD_SPELLINGS_NOT_COVERED`). */
  notCovered: readonly string[];
  /** False when a bound stopped it: `truncated` says which, and what is listed is then only part of the fleet. */
  complete: boolean;
  truncated: string[];
}

type ReadAdmin = Pick<HostAdmin, 'listVerticals' | 'listScopes' | 'verticalServing' | 'versionManifest' | 'getVersion'>;

/**
 * Which running versions still write an old spelling: each app's active installs, each by the version its
 * script runs (`runningVersionOf`), each distinct version's recorded manifest read once. Read-only, and
 * nothing is woken: the directory's scope rows and the version manifests are all it reads. Bounded
 * (`OLD_SPELLINGS_*_MAX`): past a bound it stops and answers `complete: false`, never a short list as the whole.
 * `only` reads one app.
 */
export async function readOldSpellings(admin: ReadAdmin, actor: PlatformActorId, only?: string): Promise<OldSpellingsReading> {
  const reading: OldSpellingsReading = {
    installs: 0,
    withOldSpelling: 0,
    unreadable: 0,
    running: [],
    unread: [],
    covers: ['calls', 'people', 'imports', 'delegations', 'peers', 'capabilities'],
    notCovered: OLD_SPELLINGS_NOT_COVERED,
    complete: true,
    truncated: [],
  };
  const stop = (why: string) => {
    reading.complete = false;
    if (!reading.truncated.includes(why)) reading.truncated.push(why);
  };
  const verticals: string[] = [];
  if (only) verticals.push(only);
  else {
    let cursor: string | undefined;
    for (;;) {
      const page = await admin.listVerticals(actor, { limit: PAGE, ...(cursor ? { cursor } : {}) });
      verticals.push(...page.map((v) => v.slug));
      if (page.length < PAGE) break;
      if (verticals.length >= OLD_SPELLINGS_VERTICALS_MAX) {
        verticals.length = OLD_SPELLINGS_VERTICALS_MAX;
        stop(`more than ${OLD_SPELLINGS_VERTICALS_MAX} apps`);
        break;
      }
      cursor = page.at(-1)!.slug;
    }
  }
  let versionsRead = 0;
  apps: for (const vertical of verticals) {
    const state = await admin.verticalServing(actor, vertical);
    const serving: ServingPointer | null = state
      ? { ref: state.ref, versionId: state.versionId, ...(state.earlier ? { earlier: state.earlier } : {}) }
      : null;
    const perVersion = new Map<string, number>();
    let cursor: string | undefined;
    for (;;) {
      const page = await admin.listScopes(actor, { vertical, status: 'active', limit: PAGE, unsettled: 'old spellings reading', ...(cursor ? { cursor } : {}) });
      for (const scope of page) {
        const id = runningVersionOf(scope, serving);
        if (id) perVersion.set(id, (perVersion.get(id) ?? 0) + 1);
        else reading.unreadable += 1;
        reading.installs += 1;
      }
      if (reading.installs >= OLD_SPELLINGS_INSTALLS_MAX) {
        stop(`more than ${OLD_SPELLINGS_INSTALLS_MAX} installs`);
        break apps;
      }
      if (page.length < PAGE) break;
      cursor = page.at(-1)!.id;
    }
    for (const [versionId, installs] of perVersion) {
      if (versionsRead >= OLD_SPELLINGS_VERSIONS_MAX) {
        stop(`more than ${OLD_SPELLINGS_VERSIONS_MAX} running versions`);
        reading.unreadable += installs;
        continue;
      }
      versionsRead += 1;
      const json = await admin.versionManifest(actor, vertical, versionId);
      const parsed = json ? storedDeployManifest.safeParse(safeJson(json)) : null;
      if (!parsed?.success) {
        reading.unreadable += installs;
        continue;
      }
      const spellings = oldSpellingsOf(parsed.data);
      const unread = oldSpellingsUnreadOf(parsed.data);
      if (spellings.length === 0 && unread.length === 0) continue;
      const version = (await admin.getVersion(actor, versionId, vertical).catch(() => null))?.version ?? null;
      if (unread.length > 0) reading.unread.push({ vertical, versionId, version, installs, spellings: unread });
      if (spellings.length === 0) continue;
      reading.withOldSpelling += installs;
      reading.running.push({ vertical, versionId, version, installs, spellings });
    }
  }
  reading.running.sort((a, b) => b.installs - a.installs || a.vertical.localeCompare(b.vertical));
  reading.unread.sort((a, b) => b.installs - a.installs || a.vertical.localeCompare(b.vertical));
  return reading;
}

function safeJson(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}
