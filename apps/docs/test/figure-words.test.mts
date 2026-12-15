/**
 * The book's figures keep the words of the edition they were printed in.
 *
 * The site moved to D-75's words (app, published module); the book did not, and the
 * book draws the same components. A book page passes `words="edition"`, and each
 * content module carries an `EDITION` table that maps the text it renders now back to
 * the text the edition printed. A table is only as good as its pairs: one whose `now`
 * the module stopped rendering rewrites nothing, and the figure silently changes words
 * under a chapter that did not. That is what this file refuses.
 */
import { describe, expect, it } from 'vitest';
import * as communicationFlow from '../.vitepress/theme/components/CommunicationFlow.content.mjs';
import * as layerStack from '../.vitepress/theme/components/LayerStack.content.mjs';
import * as scopeDrain from '../.vitepress/theme/components/ScopeDrain.content.mjs';
import * as scopeTopology from '../.vitepress/theme/components/ScopeTopology.content.mjs';
import * as tenancyTree from '../.vitepress/theme/components/TenancyTree.content.mjs';
import { type Edition, inEdition, inWords } from '../.vitepress/theme/components/words.mjs';

type Props = Record<string, string>;
interface Figure {
  readonly name: string;
  readonly content: Record<string, unknown>;
  readonly edition: Edition;
  readonly alt: (props: Props) => string;
  /** The props each book page draws it with, less `words`. */
  readonly drawn: readonly Props[];
}

const FIGURES: readonly Figure[] = [
  { name: 'LayerStack', content: layerStack, edition: layerStack.EDITION, alt: layerStack.alt, drawn: [{}] },
  { name: 'ScopeTopology', content: scopeTopology, edition: scopeTopology.EDITION, alt: scopeTopology.alt, drawn: [{}] },
  { name: 'TenancyTree', content: tenancyTree, edition: tenancyTree.EDITION, alt: tenancyTree.alt, drawn: [{}] },
  { name: 'ScopeDrain', content: scopeDrain, edition: scopeDrain.EDITION, alt: scopeDrain.alt, drawn: [{}] },
  {
    name: 'CommunicationFlow',
    content: communicationFlow,
    edition: communicationFlow.EDITION,
    alt: communicationFlow.alt,
    drawn: [{ kind: 'notifications' }, { kind: 'assistant' }, { kind: 'peer' }, { kind: 'events' }],
  },
];

const whole = (now: string) => !/\s/.test(now);

/** Every string a value holds, however deep. */
const strings = (v: unknown): string[] =>
  typeof v === 'string'
    ? [v]
    : Array.isArray(v)
      ? v.flatMap(strings)
      : v !== null && typeof v === 'object'
        ? Object.values(v).flatMap(strings)
        : [];

/** What a figure renders: its content (less its own table) and its twin as drawn. */
const rendered = (f: Figure): string[] => {
  const { EDITION: _table, ...content } = f.content;
  return [...strings(content), ...f.drawn.map((p) => f.alt(p))];
};

describe.each(FIGURES)('$name in the edition’s words', (f) => {
  it('pairs only text the module still renders', () => {
    const text = rendered(f);
    const stale = f.edition
      .map(([now]) => now)
      .filter((now) => (whole(now) ? !text.includes(now) : !text.some((s) => s.includes(now))));
    expect(stale).toEqual([]);
  });

  it('draws the twin each book page asks for in the edition’s words', () => {
    for (const props of f.drawn) {
      expect(f.alt({ ...props, words: 'edition' })).toBe(inEdition(f.alt(props), f.edition));
    }
  });

  it('changes something the book draws, in its twin or in the figure', () => {
    const { EDITION: _table, ...content } = f.content;
    const twin = f.drawn.some((p) => f.alt({ ...p, words: 'edition' }) !== f.alt(p));
    const figure = strings(inWords(content, 'edition', f.edition)).join('\n') !== strings(content).join('\n');
    expect(twin || figure).toBe(true);
  });

  it('leaves no rewritten phrase in what the component draws', () => {
    const { EDITION: _table, ...content } = f.content;
    const drawn = strings(inWords(content, 'edition', f.edition));
    const left = f.edition
      .filter(([now]) => !whole(now))
      .map(([now]) => now)
      .filter((now) => drawn.some((s) => s.includes(now)));
    expect(left).toEqual([]);
  });
});

it('a one-word pair replaces a whole label, never a word inside a sentence', () => {
  const edition: Edition = [['App', 'Vertical']];
  expect(inEdition('App', edition)).toBe('Vertical');
  expect(inEdition('App code reaches it', edition)).toBe('App code reaches it');
});
