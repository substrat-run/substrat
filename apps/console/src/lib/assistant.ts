import { readAssistantStreamEvent } from '@substrat-run/contracts/assistant-stream';
import { historyFor, lookLabel, readFailed, readName, type AskMessage } from '@substrat-run/contracts/assistant-turn';
import type { Scope, Tenant, TenantId, Vertical } from '@substrat-run/contracts';
import type { AssistantReadName } from '@substrat-run/control-plane-api/browser';
import type { AssistantEvent, AssistantLabels, AssistantSource } from '@substrat-run/elements';
import { scopeHandle } from './fleet';
import { hasAddress, NAV_SECTIONS, navPath, SUBTABS } from './nav';
import type { PaletteTarget } from './palette';

/**
 * The console's assistant in the ⌘K palette: `POST /assistant/ask` as the source `<sub-assistant>`
 * reads. Pure, so what the reader is told (what was read, what was not, where an answer leads) is
 * asserted without drawing anything.
 *
 * **The links are this file's, never the model's.** They come from which reads were made and from
 * which records those reads returned, matched against the directory the console has already read. A
 * link in the answer's text is removed by the API, and a `source` event from outside is dropped, so
 * nothing a tenant wrote can put a link in front of staff.
 */

/** What the palette calls to ask: the API's route, or a test's stand-in. */
export type AskFn = (messages: AskMessage[], signal: AbortSignal) => Promise<{ events: unknown[] }>;

/** What the console has read already, which is all a link can lead to. */
export interface AssistantPlaces {
  tenants: readonly Tenant[];
  scopes: readonly Scope[];
  apps: readonly Vertical[];
  /** `window.location.origin` and `.search`: a link opened in a new tab is a whole address, and keeps a dev `?actor=`. */
  origin: string;
  search: string;
}

/** One read, as it came back. */
interface Look {
  tool: string;
  input: Record<string, unknown>;
  output: unknown;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/**
 * The page that shows what a read showed. Exhaustive, so a read the API gains has to say where it
 * leads. Null where the console has no page of its own for it.
 */
const PAGE_OF: Record<AssistantReadName, (input: Record<string, unknown>) => PaletteTarget | null> = {
  list_tenants: () => ({ view: 'tenants' }),
  get_tenant: (i) => ({ view: 'tenants', detail: str(i.tenantId) }),
  list_scopes: () => ({ view: 'scopes' }),
  get_scope: (i) => ({ view: 'scopes', detail: str(i.scopeId) }),
  list_verticals: () => ({ view: 'verticals' }),
  list_vertical_versions: (i) => ({ view: 'verticals', detail: str(i.slug) }),
  list_hostnames: () => ({ view: 'domains' }),
  list_failures: () => ({ view: 'failures' }),
  list_issues: () => ({ view: 'issues' }),
  // A finding is read on the tenant's own dashboard; the tenant it is about is linked when it is named.
  list_findings: () => null,
  list_sweep_runs: () => ({ view: 'sweeps' }),
  connection_health: () => ({ view: 'connections' }),
  platform_request_backlog: () => ({ view: 'services' }),
  fleet_migrations: () => ({ view: 'verticals', tab: 'migrations' }),
  admin_log: () => ({ view: 'admin-log' }),
};

/** The most records and, after them, pages one answer links to. */
const RECORDS_MAX = 4;
const LINKS_MAX = 6;

const keyOf = (t: PaletteTarget) => [t.view, t.detail ?? '', t.tab ?? ''].join(':');

/** Every string in what the reads returned: which records the answer can be about. */
function stringsIn(value: unknown, into = new Set<string>()): Set<string> {
  if (typeof value === 'string') into.add(value);
  else if (Array.isArray(value)) for (const v of value) stringsIn(v, into);
  else if (value !== null && typeof value === 'object') for (const v of Object.values(value)) stringsIn(v, into);
  return into;
}

/** Whether `text` names `name` as a word of its own: `acme` is in "acme failed", not in "acmetrics". */
function names(text: string, name: string): boolean {
  if (name.length < 3) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}_-])${escaped}(?![\\p{L}\\p{N}_-])`, 'iu').test(text);
}

interface Place {
  target: PaletteTarget;
  title: string;
  detail: string;
}

/** Where an answer leads: the records it names and a read returned, then the pages the reads belong to. */
export function placesOf(looks: readonly Look[], answer: string, places: AssistantPlaces): Place[] {
  const made = looks.filter((l) => !readFailed(l.output));
  const seen = stringsIn(made.map((l) => l.output));
  const tenantMap = new Map<TenantId, Tenant>(places.tenants.map((t) => [t.id, t]));
  const records: Place[] = [
    ...places.tenants
      .filter((t) => seen.has(t.id) && [t.name, t.slug, t.id].some((n) => names(answer, n)))
      .map((t) => ({ target: { view: 'tenants' as const, detail: t.id }, title: t.name, detail: 'tenant' })),
    ...places.scopes
      .filter((s) => seen.has(s.id) && [s.name, s.slug, s.id].some((n) => names(answer, n)))
      .map((s) => ({ target: { view: 'scopes' as const, detail: s.id }, title: scopeHandle(s, tenantMap), detail: 'scope' })),
    ...places.apps
      .filter((a) => seen.has(a.slug) && [a.name, a.slug].some((n) => names(answer, n)))
      .map((a) => ({ target: { view: 'verticals' as const, detail: a.slug }, title: a.name, detail: 'app' })),
  ].slice(0, RECORDS_MAX);

  const pages = made.flatMap((l): Place[] => {
    const asked = Object.hasOwn(PAGE_OF, l.tool) ? PAGE_OF[l.tool as AssistantReadName](l.input) : null;
    if (!asked) return [];
    const nav = NAV_SECTIONS.flatMap((s) => s.items).find((i) => i.value === asked.view)!;
    const tab = SUBTABS[asked.view]?.find((t) => t.value === asked.tab);
    const scope = asked.view === 'scopes' ? places.scopes.find((s) => s.id === asked.detail) : undefined;
    const record =
      asked.view === 'tenants' ? places.tenants.find((t) => t.id === asked.detail)?.name
      : asked.view === 'verticals' ? places.apps.find((a) => a.slug === asked.detail)?.name
      : scope && scopeHandle(scope, tenantMap);
    if (record !== undefined) return [{ target: asked, title: record, detail: nav.label.toLowerCase().replace(/s$/, '') }];
    // The id is the model's own input: one the directory does not hold leads to the list, and is never a title.
    const target: PaletteTarget = asked.tab ? { view: asked.view, tab: asked.tab } : { view: asked.view };
    return [{ target, title: tab ? `${nav.label} › ${tab.label}` : nav.label, detail: 'page' }];
  });
  const all = [...records, ...pages];
  return all.filter((p, i) => all.findIndex((o) => keyOf(o.target) === keyOf(p.target)) === i).slice(0, LINKS_MAX);
}

function sourceEvent(place: Place, places: AssistantPlaces): AssistantEvent {
  const { target } = place;
  // A tab and an unaddressed view have no URL of their own: those open here only.
  const url = !target.tab && hasAddress(target.view) ? new URL(navPath(target.view, target.detail, places.search).url, places.origin).href : undefined;
  return { t: 'source', sid: keyOf(target).slice(0, 64), title: place.title, detail: place.detail, kind: 'record', ref: JSON.stringify(target), ...(url ? { url } : {}) };
}

/** Where a clicked source leads. `ref` is always one `sourceEvent` wrote: no other source is drawn. */
export function targetOf(ref: string | null): PaletteTarget | null {
  return ref === null ? null : (JSON.parse(ref) as PaletteTarget);
}

/**
 * The route, one question at a time: a whole-body POST, played into the element as events. Read
 * with `readAssistantStreamEvent`, so an event this page does not know is skipped, not a crash.
 */
export function askSource(ask: AskFn, places: () => AssistantPlaces): AssistantSource {
  return {
    async *send({ text, history }, { signal }) {
      const { events } = await ask(historyFor(history, text), signal);
      const inputs = new Map<string, Record<string, unknown>>();
      const looks: Look[] = [];
      let answer = '';
      for (const raw of events) {
        const read = readAssistantStreamEvent(raw);
        if (!read.known) continue;
        const { event } = read;
        switch (event.t) {
          case 'source':
            continue;
          case 'tool-input':
            // Says nothing until the read has answered, so it is not drawn.
            inputs.set(event.callId, (event.input ?? {}) as Record<string, unknown>);
            continue;
          case 'tool-output':
            looks.push({ tool: event.tool, input: inputs.get(event.callId) ?? {}, output: event.output });
            yield { t: 'host-event', kind: 'read', text: lookLabel(event.tool, event.output, 'not open to you') };
            continue;
          case 'tool-error':
            yield { t: 'host-event', kind: 'read', text: `Could not read ${readName(event.tool)}: ${event.message}` };
            continue;
          case 'text-delta':
            answer += event.delta;
            break;
          case 'turn-finish': {
            const now = places();
            if (answer) for (const place of placesOf(looks, answer, now)) yield sourceEvent(place, now);
            break;
          }
        }
        yield event;
      }
    },
  };
}

/** What the assistant says that the element would say differently. */
export const ASSISTANT_LABELS: Partial<AssistantLabels> = {
  conversation: 'Ask',
  working: 'Reading the platform’s records…',
  sources: 'Open in the console',
  budgetOut: 'The questions staff may ask over 24 hours are used up. They come back as the day passes.',
  provenance: (p, lang) => {
    const reads = p.sources ?? 0;
    const at = new Intl.DateTimeFormat(lang, { timeStyle: 'short' }).format(new Date(p.producedAt));
    return `Answered ${at} from ${reads} ${reads === 1 ? 'read' : 'reads'}${p.model ? ` · ${p.model.split('/').pop()}` : ''}`;
  },
};
