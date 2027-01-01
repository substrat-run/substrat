/**
 * Light, dark or the operating system's choice — for the console and the dashboard, from one
 * place. No React and no browser global is read at import: `createAppearance` takes its
 * environment, so a test hands it a fake `matchMedia` and a storage that refuses.
 *
 * What the page carries when it is done: `data-theme` (every Substrat token flips on it),
 * `wa-dark`/`wa-light` (Web Awesome's own), and `color-scheme`, so native controls and
 * scrollbars follow. `appearance-boot.js` sets the same three before first paint.
 */

export type Mode = 'system' | 'light' | 'dark';
export const MODES: readonly Mode[] = ['system', 'light', 'dark'];

/** Where the choice is kept, in this browser. One key for both apps: they are on different origins. */
export const APPEARANCE_KEY = 'substrat.appearance';
/**
 * The dashboard's old key. It wrote `light` or `dark` on every load whether or not anyone
 * chose, so `light` there says nothing and is read as System; `dark` stays Dark.
 */
export const LEGACY_DASHBOARD_KEY = 'substrat.dash.theme';

export interface AppearanceState {
  /** What the person chose. */
  mode: Mode;
  /** What is showing now. */
  dark: boolean;
  /** `?theme=dark|light` is deciding, for this load only. */
  forced: boolean;
}

type ReadableStorage = Pick<Storage, 'getItem'> | null | undefined;

const isMode = (v: unknown): v is Mode => v === 'system' || v === 'light' || v === 'dark';

export function readMode(storage: ReadableStorage): Mode {
  try {
    const now = storage?.getItem(APPEARANCE_KEY);
    if (isMode(now)) return now;
    return storage?.getItem(LEGACY_DASHBOARD_KEY) === 'dark' ? 'dark' : 'system';
  } catch {
    return 'system';
  }
}

export const resolveDark = (mode: Mode, systemDark: boolean): boolean => mode === 'dark' || (mode === 'system' && systemDark);

/** `?theme=dark|light`, for demos and screenshots. Anything else is not a forcing. */
export function forcedTheme(search: string): 'dark' | 'light' | null {
  const v = new URLSearchParams(search).get('theme');
  return v === 'dark' || v === 'light' ? v : null;
}

export interface AppearanceEnv {
  root: HTMLElement;
  storage: (Pick<Storage, 'getItem'> & Partial<Pick<Storage, 'setItem'>>) | null | undefined;
  matchMedia: ((query: string) => MediaQueryList) | undefined;
  search: string;
}

export interface Appearance {
  getState(): AppearanceState;
  /** Chosen by a person: applied, remembered where the browser allows, and ends a `?theme` forcing. */
  setMode(mode: Mode): void;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

function browserStorage(): AppearanceEnv['storage'] {
  try {
    return window.localStorage;
  } catch {
    return null; // reaching for it can itself throw, when storage is blocked
  }
}

export function browserEnv(): AppearanceEnv {
  return { root: document.documentElement, storage: browserStorage(), matchMedia: window.matchMedia?.bind(window), search: window.location.search };
}

export function createAppearance(env: AppearanceEnv = browserEnv()): Appearance {
  const media = env.matchMedia?.('(prefers-color-scheme: dark)');
  let mode = readMode(env.storage);
  let forced = forcedTheme(env.search);
  const listeners = new Set<() => void>();

  const compute = (): AppearanceState => ({ mode, forced: forced !== null, dark: forced ? forced === 'dark' : resolveDark(mode, Boolean(media?.matches)) });
  let state = compute();

  const apply = () => {
    const { classList, dataset, style } = env.root;
    dataset['theme'] = state.dark ? 'dark' : 'light';
    classList.toggle('wa-dark', state.dark);
    classList.toggle('wa-light', !state.dark);
    style.colorScheme = state.dark ? 'dark' : 'light';
  };
  const refresh = () => {
    const next = compute();
    if (next.mode === state.mode && next.dark === state.dark && next.forced === state.forced) return;
    state = next;
    apply();
    for (const l of [...listeners]) l();
  };
  apply();

  // System follows the operating system while the page is open, not only at load.
  const onSystem = () => refresh();
  media?.addEventListener?.('change', onSystem);

  return {
    getState: () => state,
    setMode(next) {
      mode = next;
      forced = null;
      try {
        env.storage?.setItem?.(APPEARANCE_KEY, next);
      } catch {
        // Storage refused (a private window, a full quota): the choice lasts for this page.
      }
      refresh();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      media?.removeEventListener?.('change', onSystem);
      listeners.clear();
    },
  };
}

let shared: Appearance | undefined;
/** The one a page's menu and everything else read; made on first use. */
export const appearance = (): Appearance => (shared ??= createAppearance());
