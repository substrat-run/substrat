// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APPEARANCE_KEY, LEGACY_DASHBOARD_KEY, createAppearance, forcedTheme, readMode, resolveDark } from '../src/appearance';

/** A matchMedia whose answer a test flips, firing `change` like the operating system does. */
function fakeMedia(initial: boolean) {
  const listeners = new Set<() => void>();
  const mql = {
    matches: initial,
    addEventListener: (_: string, l: () => void) => listeners.add(l),
    removeEventListener: (_: string, l: () => void) => listeners.delete(l),
  };
  return {
    matchMedia: () => mql as unknown as MediaQueryList,
    flip(to: boolean) {
      mql.matches = to;
      for (const l of [...listeners]) l();
    },
    listeners,
  };
}

const memory = (seed: Record<string, string> = {}) => {
  const data = new Map(Object.entries(seed));
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};
const refusing = { getItem: () => { throw new DOMException('denied', 'SecurityError'); }, setItem: () => { throw new DOMException('denied', 'QuotaExceededError'); } };

const root = () => document.createElement('html');

describe('mode resolution', () => {
  it.each([
    ['system', false, false],
    ['system', true, true],
    ['light', true, false],
    ['dark', false, true],
  ] as const)('%s with the system dark=%s resolves dark=%s', (mode, system, dark) => {
    expect(resolveDark(mode, system)).toBe(dark);
  });

  it('the new key wins; an unknown value is System', () => {
    expect(readMode(memory({ [APPEARANCE_KEY]: 'light' }))).toBe('light');
    expect(readMode(memory({ [APPEARANCE_KEY]: 'dark' }))).toBe('dark');
    expect(readMode(memory({ [APPEARANCE_KEY]: 'sepia' }))).toBe('system');
    expect(readMode(memory())).toBe('system');
  });

  it('the dashboard\'s old key: a written-by-default "light" is System, "dark" stays Dark, and the new key beats both', () => {
    expect(readMode(memory({ [LEGACY_DASHBOARD_KEY]: 'light' }))).toBe('system');
    expect(readMode(memory({ [LEGACY_DASHBOARD_KEY]: 'dark' }))).toBe('dark');
    expect(readMode(memory({ [LEGACY_DASHBOARD_KEY]: 'dark', [APPEARANCE_KEY]: 'light' }))).toBe('light');
  });

  it('?theme parses only dark and light', () => {
    expect(forcedTheme('?theme=dark')).toBe('dark');
    expect(forcedTheme('?x=1&theme=light')).toBe('light');
    expect(forcedTheme('?theme=system')).toBeNull();
    expect(forcedTheme('')).toBeNull();
  });
});

describe('the appearance of a page', () => {
  it('System follows the operating system live, and sets data-theme, wa classes and color-scheme', () => {
    const media = fakeMedia(false);
    const el = root();
    const a = createAppearance({ root: el, storage: memory(), matchMedia: media.matchMedia, search: '' });
    expect(a.getState()).toEqual({ mode: 'system', dark: false, forced: false });
    expect(el.dataset['theme']).toBe('light');
    expect(el.classList.contains('wa-light')).toBe(true);
    expect(el.style.colorScheme).toBe('light');

    let seen = 0;
    a.subscribe(() => seen++);
    media.flip(true);
    expect(a.getState().dark).toBe(true);
    expect(el.dataset['theme']).toBe('dark');
    expect(el.classList.contains('wa-dark')).toBe(true);
    expect(el.classList.contains('wa-light')).toBe(false);
    expect(el.style.colorScheme).toBe('dark');
    expect(seen).toBe(1);
  });

  it('Light and Dark ignore the system, and the choice is remembered', () => {
    const media = fakeMedia(true);
    const store = memory();
    const el = root();
    const a = createAppearance({ root: el, storage: store, matchMedia: media.matchMedia, search: '' });
    expect(a.getState().dark).toBe(true);
    a.setMode('light');
    expect(store.data.get(APPEARANCE_KEY)).toBe('light');
    expect(el.dataset['theme']).toBe('light');
    media.flip(false);
    media.flip(true);
    expect(a.getState()).toEqual({ mode: 'light', dark: false, forced: false });
    a.setMode('dark');
    expect(store.data.get(APPEARANCE_KEY)).toBe('dark');
  });

  it('?theme wins on load and never overwrites the stored choice; choosing afterwards ends it', () => {
    const store = memory({ [APPEARANCE_KEY]: 'light' });
    const el = root();
    const a = createAppearance({ root: el, storage: store, matchMedia: fakeMedia(false).matchMedia, search: '?theme=dark' });
    expect(a.getState()).toEqual({ mode: 'light', dark: true, forced: true });
    expect(store.data.get(APPEARANCE_KEY)).toBe('light');
    a.setMode('system');
    expect(a.getState()).toEqual({ mode: 'system', dark: false, forced: false });
  });

  it('an old dashboard "light" opens as System, following a dark system', () => {
    const a = createAppearance({ root: root(), storage: memory({ [LEGACY_DASHBOARD_KEY]: 'light' }), matchMedia: fakeMedia(true).matchMedia, search: '' });
    expect(a.getState()).toEqual({ mode: 'system', dark: true, forced: false });
  });

  it('refused storage neither throws nor stops the choice from applying for this page', () => {
    const el = root();
    const a = createAppearance({ root: el, storage: refusing, matchMedia: fakeMedia(false).matchMedia, search: '' });
    expect(a.getState().mode).toBe('system');
    expect(() => a.setMode('dark')).not.toThrow();
    expect(a.getState().mode).toBe('dark');
    expect(el.dataset['theme']).toBe('dark');
  });

  it('no storage and no matchMedia at all is Light, System', () => {
    const a = createAppearance({ root: root(), storage: null, matchMedia: undefined, search: '' });
    expect(a.getState()).toEqual({ mode: 'system', dark: false, forced: false });
  });

  it('dispose stops listening to the system', () => {
    const media = fakeMedia(false);
    const a = createAppearance({ root: root(), storage: memory(), matchMedia: media.matchMedia, search: '' });
    a.dispose();
    expect(media.listeners.size).toBe(0);
  });
});

describe('the boot script that runs before first paint', () => {
  const source = readFileSync(resolve(process.cwd(), 'src/appearance-boot.js'), 'utf8');
  const run = (seed: Record<string, string>, system: boolean, search = '') => {
    const el = root();
    new Function('document', 'localStorage', 'matchMedia', 'location', source)(
      { documentElement: el },
      memory(seed),
      () => ({ matches: system }),
      { search },
    );
    return el.dataset['theme'];
  };

  it.each([
    [{}, false, '', 'light'],
    [{}, true, '', 'dark'],
    [{ [APPEARANCE_KEY]: 'light' }, true, '', 'light'],
    [{ [APPEARANCE_KEY]: 'dark' }, false, '', 'dark'],
    [{ [LEGACY_DASHBOARD_KEY]: 'light' }, true, '', 'dark'],
    [{ [LEGACY_DASHBOARD_KEY]: 'dark' }, false, '', 'dark'],
    [{ [APPEARANCE_KEY]: 'light' }, false, '?theme=dark', 'dark'],
  ] as const)('agrees with the module: %j system dark=%s %s → %s', (seed, system, search, theme) => {
    expect(run({ ...seed }, system, search)).toBe(theme);
    const el = root();
    const a = createAppearance({ root: el, storage: memory({ ...seed }), matchMedia: fakeMedia(system).matchMedia, search });
    expect(a.getState().dark).toBe(theme === 'dark');
  });

  it('does not throw when storage is refused', () => {
    const el = root();
    expect(() => new Function('document', 'localStorage', 'matchMedia', 'location', source)({ documentElement: el }, refusing, () => ({ matches: true }), { search: '' })).not.toThrow();
    expect(el.dataset['theme']).toBe('dark');
  });
});
