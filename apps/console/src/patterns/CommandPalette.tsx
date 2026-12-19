import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import type { Vertical } from '@substrat-run/contracts';
import { ASK_TURN_MAX } from '@substrat-run/contracts/assistant-turn';
import type { AssistantCitation } from '@substrat-run/elements';
import type { AssistantModel } from '@substrat-run/elements/assistant-model';
import { Assistant, SubIcon, SubIcons, requestErrorText, valueOr } from '../components';
import type { RequestState } from '../components';
import { ASSISTANT_LABELS, targetOf } from '../lib/assistant';
import type { Fleet } from '../lib/fleet';
import { holdsFocus, moveSelection, paletteIndex, searchPalette, shortcutLabel } from '../lib/palette';
import type { PaletteGroup, PaletteItem, PaletteTarget } from '../lib/palette';
import type { Recent } from '../lib/recent';

/**
 * The console's search palette: ⌘K / Ctrl+K or the box in the header. One field, results grouped
 * by kind, driven from the keyboard (arrows, Home/End, Enter, Esc), with Cmd/Ctrl-Enter or a
 * Cmd/Ctrl-click opening a place that has an address in a new tab.
 *
 * It reads nothing itself. The directory is the walk the console already did, the apps are the
 * list `App` read on the first open, and what is shown comes from `lib/palette.ts`. A read that
 * failed is said here, above the results, and never reads as "no results".
 *
 * With `ask`, the last row asks the assistant what was typed, and the list gives way to the
 * conversation. The same field then takes the next question. The conversation is `App`'s, so
 * closing the palette, which a link in an answer does, keeps it.
 *
 * The field is a plain `<input>`, not the Web Awesome one the rest of the console draws:
 * `aria-activedescendant` cannot point out of a shadow root into the list, and that attribute is
 * how a screen reader follows the arrows. The dashboard's ⌘K overlay (`apps/dashboard`) is the
 * model for the look and the keys; it is not importable from here, and its Jump/Ask/Support
 * modes and its own stack of Escape layers have nothing to do in the console.
 */

/** How long typing must pause before the list re-ranks. An id-shaped query does not wait. */
export const QUERY_WAIT_MS = 120;

/** A pasted id is the one query that should answer at once: the person is not typing, they are done. */
const ID_SHAPED = /^[0-9a-z]{26}$/i;

/** The console's assistant, where this plane offers one. */
export interface PaletteAsk {
  /** The conversation. Kept above the palette, so it outlives it. */
  model: AssistantModel;
  /** Opens a place an answer links to. */
  onOpen: (target: PaletteTarget) => void;
}

export interface CommandPaletteProps {
  fleet: RequestState<Fleet>;
  /** Set when a refresh of an answer already shown failed: the results may be out of date. */
  fleetStale?: string;
  apps: RequestState<Vertical[]>;
  /** Set when a refresh of the apps already shown failed: they may be out of date. */
  appsStale?: string;
  recents: Recent[];
  /** `window.location.search`, kept on a link opened in a new tab. */
  search: string;
  onRetryFleet: () => void;
  onRetryApps: () => void;
  onGo: (item: PaletteItem, options: { newTab: boolean }) => void;
  onClose: () => void;
  ask?: PaletteAsk | null;
}

const NO_FLEET: Fleet = { tenants: [], scopes: [], hostnames: [], entitlements: new Map() };
const NO_APPS: Vertical[] = [];

function useSettled(value: string, wait: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (value === settled) return;
    if (wait === 0 || ID_SHAPED.test(value.trim())) {
      setSettled(value);
      return;
    }
    const t = setTimeout(() => setSettled(value), wait);
    return () => clearTimeout(t);
  }, [value, settled, wait]);
  return settled;
}

const mono: CSSProperties = { fontFamily: 'var(--font-mono)' };
const smallButton: CSSProperties = { font: 'inherit', fontSize: 12.5, padding: '2px 10px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)', background: 'var(--surface-card)', color: 'var(--text-primary)', cursor: 'pointer', flexShrink: 0 };
const visuallyHidden: CSSProperties = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' };

export function CommandPalette({ fleet, fleetStale, apps, appsStale, recents, search, onRetryFleet, onRetryApps, onGo, onClose, ask = null }: CommandPaletteProps) {
  const [q, setQ] = useState('');
  const settled = useSettled(q, QUERY_WAIT_MS);
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const [asking, setAsking] = useState(false);
  // Whether the click on its way to an answer's link asked for a new tab: the link's own event does not say.
  const newTabClick = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();

  const index = useMemo(() => {
    const f = valueOr(fleet, NO_FLEET);
    return paletteIndex({ tenants: f.tenants, scopes: f.scopes, hostnames: f.hostnames, apps: valueOr(apps, NO_APPS), recents, directoryRead: fleet.state === 'ok', search });
  }, [fleet, apps, recents, search]);
  const { items, more } = useMemo(() => searchPalette(settled, index), [settled, index]);

  const query = settled.trim();
  // With nothing typed, the row leads back to a conversation there already is.
  const resume = ask !== null && query === '' && ask.model.snapshot.turns.length > 0;
  const askRow = ask !== null && (query !== '' || resume);
  const count = items.length + (askRow ? 1 : 0);
  // The query moves the selection back to the top; a list that shrinks under it (the directory
  // landing) must not leave it past the end, so what is highlighted, announced and run is `at`.
  useEffect(() => setSel(0), [settled]);
  const at = Math.max(0, Math.min(sel, count - 1));

  // Focus: take it when opened and give it back to whatever had it. Done here, not with
  // `autoFocus`, so a remount of this effect (StrictMode) hands focus back and takes it again.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    input.current?.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${sel}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [sel]);

  /** Asks, unless an answer is still on its way: the field then keeps the question. */
  const send = (question: string) => {
    if (question.trim() === '' || ask?.model.send(question)) setQ('');
    setAsking(true);
  };
  const openSource = useCallback(
    (citation: AssistantCitation) => {
      const target = targetOf(citation.ref);
      if (!target || !ask || (newTabClick.current && citation.url !== null)) return false;
      ask.onOpen(target);
      onClose();
      return true;
    },
    [ask, onClose],
  );

  const run = (row: number, newTab: boolean) => {
    if (askRow && row === items.length) {
      send(query);
      return;
    }
    if (items[row]) {
      onGo(items[row]!, { newTab: newTab && items[row]!.href !== null });
    } else {
      return;
    }
    onClose();
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (asking) {
      if (e.target === input.current && e.key === 'Enter' && !e.nativeEvent.isComposing) {
        e.preventDefault();
        if (q.trim() !== '') send(q);
      }
      // Tab is the browser's here, since an answer's links are in a shadow root; `onBlur` keeps it inside.
    } else if (e.key === 'Tab') {
      // Focus stays inside: the field and, when a read failed, its Retry buttons.
      const focusable = [...(dialog.current?.querySelectorAll<HTMLElement>('input, button') ?? [])];
      if (focusable.length === 0) return;
      const at = focusable.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (at <= 0 ? focusable.length - 1 : at - 1) : at === focusable.length - 1 ? 0 : at + 1;
      e.preventDefault();
      focusable[next]!.focus();
    } else if (e.target === input.current) {
      const moved = moveSelection(at, count, e.key);
      if (moved !== null) {
        e.preventDefault();
        setSel(moved);
      } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
        e.preventDefault();
        const newTab = e.metaKey || e.ctrlKey;
        if (q.trim() === query) {
          run(at, newTab);
        } else {
          // Enter before the list has caught up with the typing opens the best match for what is typed,
          // not whatever the previous query left selected.
          const first = searchPalette(q, index).items[0];
          if (first) {
            onGo(first, { newTab: newTab && first.href !== null });
            onClose();
          } else if (ask) {
            send(q);
          }
        }
      }
    }
  };

  const fleetErr = fleet.state === 'error' ? (requestErrorText(fleet.error) ?? 'unknown error') : null;
  const appsErr = apps.state === 'error' ? (requestErrorText(apps.error) ?? 'unknown error') : null;
  const reading = fleet.state === 'loading' || apps.state === 'loading';
  const failed = fleetErr !== null || appsErr !== null;

  const groups: { group: PaletteGroup; rows: { item: PaletteItem; index: number }[] }[] = [];
  items.forEach((item, i) => {
    const last = groups.at(-1);
    if (last?.group === item.group) last.rows.push({ item, index: i });
    else groups.push({ group: item.group, rows: [{ item, index: i }] });
  });
  const optionId = (i: number) => `${id}-option-${i}`;
  const active = count > 0 ? optionId(at) : undefined;

  // What a screen reader is told as the list changes. An error is announced by its own alert.
  const announcement = failed
    ? ''
    : count === 0
      ? reading
        ? 'Reading the directory'
        : 'No results'
      : `${count} result${count === 1 ? '' : 's'}${more.length > 0 ? ', more not shown' : ''}`;

  const selected = items[at];

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{ position: 'fixed', inset: 0, zIndex: 200, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '64px 16px 16px', background: 'color-mix(in srgb, var(--gray-950) 55%, transparent)' }}
    >
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label={ask ? 'Search the console, or ask' : 'Search the console'}
        onKeyDown={onKeyDown}
        onClickCapture={(e) => {
          newTabClick.current = e.metaKey || e.ctrlKey;
        }}
        onBlur={(e) => {
          const to = e.relatedTarget;
          if (asking && to instanceof Node && !dialog.current?.contains(to)) input.current?.focus();
        }}
        // A press on the panel's own text (a heading, the footer, an error) must not take focus
        // from the field, or the keys stop reaching it. The field and the buttons keep theirs.
        onMouseDown={(e) => {
          if (holdsFocus(e.target)) e.preventDefault();
        }}
        style={{ width: 640, maxWidth: '100%', maxHeight: 'calc(100vh - 80px)', display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'var(--surface-card)', border: '1px solid var(--border-default)', borderRadius: 12, boxShadow: 'var(--shadow-popover)' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, height: 52, padding: '0 16px', borderBottom: '1px solid var(--border-subtle)', flexShrink: 0, color: 'var(--text-tertiary)' }}>
          <SubIcon d={SubIcons.search} size={16} />
          <input
            ref={input}
            type="text"
            {...(asking
              ? { 'aria-label': 'Ask about the fleet', maxLength: ASK_TURN_MAX }
              : {
                  role: 'combobox',
                  'aria-label': 'Search the console',
                  'aria-expanded': true,
                  'aria-controls': `${id}-list`,
                  'aria-activedescendant': active,
                  'aria-autocomplete': 'list' as const,
                })}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder={
              asking
                ? 'Ask another question'
                : ask
                  ? 'Search pages, tenants, apps, scopes, domains — or ask a question'
                  : 'Search pages, tenants, apps, scopes, domains — or paste an id'
            }
            value={q}
            onChange={(e) => setQ(e.target.value)}
            style={{ flex: 1, minWidth: 0, height: '100%', border: 0, outline: 0, background: 'transparent', color: 'var(--text-primary)', font: 'inherit', fontSize: 15 }}
          />
          {asking && (
            <button
              type="button"
              onClick={() => {
                setAsking(false);
                input.current?.focus();
              }}
              style={smallButton}
            >
              Search
            </button>
          )}
          <Key>esc</Key>
        </div>

        {asking && ask && <Assistant model={ask.model} labels={ASSISTANT_LABELS} hideComposer onSource={openSource} style={{ minHeight: 96, flex: '1 1 auto' }} />}

        {!asking && (failed || fleetStale || appsStale || reading) && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '10px 16px', borderBottom: '1px solid var(--border-subtle)', fontSize: 12.5, flexShrink: 0 }}>
            {fleetErr !== null && (
              <Problem onRetry={() => { onRetryFleet(); input.current?.focus(); }}>
                Could not read the fleet directory: {fleetErr}. Tenants, scopes and domains are not searched.
              </Problem>
            )}
            {appsErr !== null && (
              <Problem onRetry={() => { onRetryApps(); input.current?.focus(); }}>
                Could not read the apps: {appsErr}. Apps are not searched.
              </Problem>
            )}
            {appsStale && appsErr === null && (
              <Problem onRetry={() => { onRetryApps(); input.current?.focus(); }}>
                The apps could not be refreshed, so they may be out of date. {appsStale}
              </Problem>
            )}
            {fleetStale && fleetErr === null && <Problem>The fleet directory could not be refreshed, so results may be out of date. {fleetStale}</Problem>}
            {reading && !failed && <span role="status" style={{ color: 'var(--text-tertiary)' }}>Reading the directory… pages are searchable now, the rest follows.</span>}
          </div>
        )}

        {!asking && (
          <div ref={list} id={`${id}-list`} role="listbox" aria-label="Results" style={{ overflowY: 'auto', padding: '6px 0', minHeight: 96 }}>
            {/* Never "no results" while a source is missing: what is empty is only what could be read. */}
            {count === 0 && !failed && !reading && <Quiet>Nothing matches “{query}”.</Quiet>}
            {count === 0 && !failed && reading && <Quiet>Nothing matches “{query}” yet.</Quiet>}
            {count === 0 && failed && <Quiet>Nothing found in what could be read.</Quiet>}
            {groups.map((g) => {
              const left = more.find((m) => m.group === g.group)?.count ?? 0;
              return (
                <div key={g.group} role="group" aria-labelledby={`${id}-group-${g.group}`}>
                  <div id={`${id}-group-${g.group}`} style={{ padding: '8px 20px 4px', fontSize: 11, fontWeight: 500, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-tertiary)' }}>
                    {query === '' && g.group === 'Pages' ? 'Common pages' : g.group}
                  </div>
                  {g.rows.map(({ item, index: i }) => (
                    <Row
                      key={item.key}
                      id={optionId(i)}
                      index={i}
                      selected={i === at}
                      onHover={() => setSel(i)}
                      onPick={(e) => run(i, e.metaKey || e.ctrlKey)}
                      icon={item.icon}
                      hint={i === at ? '↵' : null}
                    >
                      <span style={{ fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', ...(item.mono ? mono : {}) }}>{item.label}</span>
                      {item.detail && <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.detail}</span>}
                    </Row>
                  ))}
                  {left > 0 && (
                    <div role="presentation" style={{ padding: '2px 32px 6px', fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                      {left} more {g.group.toLowerCase()} — keep typing to narrow it.
                    </div>
                  )}
                </div>
              );
            })}
            {askRow && (
              <div role="group" aria-label="Ask">
                <Row id={optionId(items.length)} index={items.length} selected={at === items.length} onHover={() => setSel(items.length)} onPick={() => run(items.length, false)} icon="search" hint={at === items.length ? '↵' : null}>
                  <span style={{ fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{resume ? 'Back to your questions' : `Ask: ${query}`}</span>
                  <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>AI, reads only</span>
                </Row>
              </div>
            )}
          </div>
        )}

        <div aria-live="polite" role="status" style={visuallyHidden}>{asking ? '' : announcement}</div>

        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 14px', minHeight: 40, padding: '0 16px', borderTop: '1px solid var(--border-subtle)', background: 'var(--surface-inset)', fontSize: 11.5, color: 'var(--text-tertiary)', flexShrink: 0 }}>
          {!asking && <span><Key>↑↓</Key> move</span>}
          <span><Key>↵</Key> {asking || (askRow && at === items.length) ? 'ask' : 'open'}</span>
          {!asking && selected?.href && <span><Key>{shortcutLabel().startsWith('⌘') ? '⌘↵' : 'Ctrl ↵'}</Key> new tab</span>}
          <span><Key>esc</Key> close</span>
          {asking && <span>It reads what you can read here, and changes nothing.</span>}
        </div>
      </div>
    </div>
  );
}

function Row({ id, index, selected, onHover, onPick, icon, hint, children }: { id: string; index: number; selected: boolean; onHover: () => void; onPick: (e: ReactMouseEvent) => void; icon: keyof typeof SubIcons; hint: string | null; children: ReactNode }) {
  return (
    <div
      id={id}
      data-index={index}
      role="option"
      aria-selected={selected}
      // The field keeps focus: a mouse press on a row must not take it, or the arrows stop working.
      onMouseDown={(e) => e.preventDefault()}
      onMouseMove={onHover}
      onClick={onPick}
      style={{ display: 'flex', alignItems: 'center', gap: 10, height: 38, padding: '0 12px', margin: '0 8px', borderRadius: 6, fontSize: 13, cursor: 'pointer', background: selected ? 'var(--surface-active)' : 'transparent' }}
    >
      <span style={{ color: 'var(--text-tertiary)', display: 'inline-flex' }}><SubIcon d={SubIcons[icon]} size={14} /></span>
      {children}
      <div style={{ flex: 1 }} />
      {hint && <Key>{hint}</Key>}
    </div>
  );
}

function Problem({ children, onRetry }: { children: ReactNode; onRetry?: () => void }) {
  return (
    <div role="alert" style={{ display: 'flex', alignItems: 'baseline', gap: 10, color: 'var(--status-danger-fg)' }}>
      <span style={{ flex: 1 }}>{children}</span>
      {onRetry && (
        <button type="button" onClick={onRetry} style={smallButton}>
          Retry
        </button>
      )}
    </div>
  );
}

function Quiet({ children }: { children: ReactNode }) {
  return <div style={{ padding: '14px 20px', fontSize: 12.5, color: 'var(--text-tertiary)' }}>{children}</div>;
}

function Key({ children }: { children: string }) {
  return <span style={{ ...mono, fontSize: 10.5, border: '1px solid var(--border-default)', borderRadius: 4, padding: '0 4px', color: 'var(--text-tertiary)', flexShrink: 0 }}>{children}</span>;
}
