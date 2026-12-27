/**
 * What each subpath brings with it. An element registers itself and pulls in its Web Awesome
 * components as a side effect, so a bundler cannot shake one out of the package root: importing
 * `SubAvatar` from there ships the entity table too. A subpath is the way around that, and it
 * only saves anything while its module stays clear of the other elements. Read from the source,
 * because importing an element needs a DOM this suite does not have.
 */
import { describe, expect, it } from 'vitest';
import pkg from '../package.json';

const ELEMENTS = ['activity', 'app-shell', 'assistant', 'attachments', 'auth-gate', 'avatar', 'chart', 'date-input', 'entity-detail', 'entity-form', 'entity-table', 'filter-bar', 'kanban', 'reference-picker', 'row-menu', 'stat-tile', 'user-menu'];

/** Which elements each subpath ships. `./user-menu` draws a `<sub-avatar>`, so it carries one, `./app-shell` draws the user menu, `./entity-detail` the table its related lists are, and `./entity-form` the date input and reference picker it draws. */
const CARRIES: Record<string, string[]> = {
  './app-shell': ['app-shell', 'avatar', 'user-menu'],
  './app-shell-model': [],
  './assistant': ['assistant'],
  './assistant-model': [],
  './activity': ['activity'],
  './activity-model': [],
  './attachments': ['attachments'],
  './row-menu': ['row-menu'],
  './row-menu-model': [],
  './chart': ['chart'],
  './chart-model': [],
  './stat-tile': ['stat-tile'],
  './attachments-model': [],
  './auth-gate': ['auth-gate'],
  './avatar': ['avatar'],
  './user-menu': ['avatar', 'user-menu'],
  './entity-detail': ['entity-detail', 'entity-table', 'filter-bar'],
  './entity-detail-model': [],
  './entity-table': ['entity-table', 'filter-bar'],
  './entity-table-model': [],
  './filter-bar': ['filter-bar'],
  './filter-bar-model': [],
  './kanban': ['kanban'],
  './kanban-model': [],
  './date-input': ['date-input'],
  './date-input-model': [],
  './entity-form': ['date-input', 'entity-form', 'reference-picker'],
  './entity-form-model': [],
  './reference-picker': ['reference-picker'],
  './reference-picker-model': [],
  './session': [],
  './controls': [],
  './controls/accordion': [],
  './controls/drawer': [],
  './controls/toast': [],
  './controls/tooltip': [],
  './controls/pagination': [],
  './controls/number-input': [],
};

/** `./jsx` is types and `./themes/*` is CSS, so neither has a module graph to hold. */
const NOT_MODULES = new Set(['.', './jsx', './themes/*']);

const exported = Object.keys(pkg.exports);

declare global {
  interface ImportMeta {
    glob(pattern: string, options: { query: string; import: string; eager: true }): Record<string, string>;
  }
}

/** Every module's text. Vite's glob, not `node:fs`: this is a browser package, with no node types to compile against. */
const SOURCES = import.meta.glob('../src/**/*.ts', { query: '?raw', import: 'default', eager: true });

/** The specifiers a module imports at run time: every `import`/`export … from` that is not type-only. */
function runtimeImports(source: string): string[] {
  const statements = source.matchAll(/^\s*(import|export)\s+(type\s+)?[^;]*?\bfrom\s+['"]([^'"]+)['"]/gms);
  const bare = source.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm);
  return [
    ...[...statements].filter(([, , type]) => !type).map(([, , , spec]) => spec!),
    ...[...bare].map(([, spec]) => spec!),
  ];
}

const sourceOf = (module: string) => SOURCES[`../src/${module}.ts`]!;

/** Everything a module brings at run time: the modules under `src` by name, and the packages by specifier. */
function reach(module: string, seen = new Set<string>()): Set<string> {
  if (seen.has(module)) return seen;
  seen.add(module);
  for (const spec of runtimeImports(sourceOf(module))) {
    if (spec.startsWith('.')) reach(new URL(spec, `file:///${module}`).pathname.slice(1).replace(/\.js$/, ''), seen);
    else seen.add(spec);
  }
  return seen;
}

describe('subpaths', () => {
  it('holds every module subpath the package exports', () => {
    expect(exported.filter((path) => !NOT_MODULES.has(path)).sort()).toEqual(Object.keys(CARRIES).sort());
  });

  it.each(Object.entries(CARRIES))('%s ships only the elements it names', (path, elements) => {
    const reached = reach(path.slice(2));
    expect(ELEMENTS.filter((element) => reached.has(element))).toEqual([...elements].sort());
  });

  it.each(['./assistant-model', './date-input-model', './entity-form-model', './filter-bar-model', './kanban-model', './reference-picker-model', './session'])('%s imports nothing, so a helper costs no element', (path) => {
    expect([...reach(path.slice(2))]).toEqual([path.slice(2)]);
  });

  it('keeps Web Awesome out of the assistant, so a host on another stack loads none of it', () => {
    expect([...reach('assistant')].filter((spec) => spec.startsWith('@awesome.me'))).toEqual([]);
  });

  it('gives every module the root exports a subpath, so no helper forces the root import', () => {
    const modules = runtimeImports(sourceOf('index')).map((spec) => spec.replace(/\.js$/, ''));
    expect(exported).toEqual(expect.arrayContaining(modules));
  });

  it('has the app shell’s model reach only the shared link rule', () => {
    expect([...reach('app-shell-model')].sort()).toEqual(['app-shell-model', 'internal/safe-href']);
  });

  it('keeps the app shell off the root: only /app-shell and /app-shell-model carry it', () => {
    expect(runtimeImports(sourceOf('index')).filter((spec) => spec.includes('app-shell'))).toEqual([]);
    expect(sourceOf('index')).not.toMatch(/app-shell/);
  });

  it('keeps the detail view off the root, and its model clear of every element', () => {
    expect(runtimeImports(sourceOf('index')).filter((spec) => spec.includes('entity-detail'))).toEqual([]);
    const reached = reach('entity-detail-model');
    expect(ELEMENTS.filter((element) => reached.has(element))).toEqual([]);
    expect([...reached].filter((spec) => !spec.startsWith('.') && !/^(entity-|filter-bar-model|internal\/)/.test(spec))).toEqual([]);
  });

  it('has the table’s model reach only the filter bar’s, and neither reach an element', () => {
    expect([...reach('entity-table-model')].sort()).toEqual(['entity-table-model', 'filter-bar-model']);
  });

  it('keeps the filter bar off the root: only /filter-bar and /filter-bar-model carry it, and the table carries it', () => {
    expect(runtimeImports(sourceOf('index')).filter((spec) => spec.includes('filter-bar'))).toEqual([]);
  });

  it('keeps the row menu off the root: the table loads it on first use, and its model reaches the table’s model alone', () => {
    expect(runtimeImports(sourceOf('index')).filter((spec) => spec.includes('row-menu'))).toEqual([]);
    expect([...reach('row-menu-model')].sort()).toEqual(['entity-table-model', 'filter-bar-model', 'row-menu-model']);
  });

  it('keeps the chart and the tile off the root, and the chart model importing nothing', () => {
    expect(runtimeImports(sourceOf('index')).filter((spec) => /chart|stat-tile/.test(spec))).toEqual([]);
    expect([...reach('chart-model')]).toEqual(['chart-model']);
  });

  it('keeps the activity strip off the root, and its model importing nothing', () => {
    expect(runtimeImports(sourceOf('index')).filter((spec) => spec.includes('activity'))).toEqual([]);
    expect([...reach('activity-model')]).toEqual(['activity-model']);
  });

  it('keeps the attachments panel off the root, and its model to the one address rule', () => {
    expect(runtimeImports(sourceOf('index')).filter((spec) => spec.includes('attachments'))).toEqual([]);
    expect([...reach('attachments-model')].sort()).toEqual(['attachments-model', 'internal/safe-href']);
  });
});
