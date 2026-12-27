import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// WCAG AA on the tokens the apps draw text with, in the dark theme. Read from the token file
// itself, so an edit that drops a pair under 4.5:1 is red here rather than found on a screen.
const css = readFileSync(resolve(process.cwd(), 'src/tokens/colors.css'), 'utf8');
const block = (selector: string) => css.slice(css.indexOf(selector)).split('}')[0]!;
const declarations = (b: string) => new Map([...b.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
const root = declarations(block(':root {'));
const dark = new Map([...root, ...declarations(block('[data-theme="dark"]'))]);
const value = (token: string, scope = dark): string => {
  const v = scope.get(token);
  if (!v) throw new Error(`no ${token}`);
  const ref = /^var\((--[\w-]+)\)$/.exec(v);
  return ref ? value(ref[1]!, scope) : v;
};
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

describe('the dark theme\'s text is AA (4.5:1) on every surface it sits on', () => {
  const surfaces = ['--surface-page', '--surface-card', '--surface-raised', '--surface-inset', '--surface-hover', '--surface-brand-subtle'];
  const text = ['--text-primary', '--text-secondary', '--text-tertiary', '--text-placeholder', '--text-brand', '--text-link'];
  it.each(text.flatMap((t) => surfaces.map((s) => [t, s] as const)))('%s on %s', (t, s) => {
    expect(ratio(value(t), value(s))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['success', 'warning', 'danger', 'info', 'neutral'])('a %s badge', (k) => {
    expect(ratio(value(`--status-${k}-fg`), value(`--status-${k}-bg`))).toBeGreaterThanOrEqual(4.5);
  });

  it('the primary button, resting and hovered', () => {
    expect(ratio(value('--action-primary-text'), value('--action-primary-bg'))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(value('--action-primary-text'), value('--action-primary-bg-hover'))).toBeGreaterThanOrEqual(4.5);
  });
});
