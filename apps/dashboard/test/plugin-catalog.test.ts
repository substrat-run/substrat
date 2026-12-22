import { describe, expect, it } from 'vitest';
import { withPluginHosts, type PluginPlan } from '../src/plugin-catalog.js';

/** D-84 Q8: the catalog shows a plugin only where an install offers every contract it uses. */
describe('withPluginHosts', () => {
  const rows = [{ slug: 'todo' }, { slug: 'notes', plugin: true }];

  it.each<[string, PluginPlan | Error, string[]]>([
    ['hides a plugin no install hosts', { contracts: { plugin: true, hosts: [] } }, ['todo']],
    ['shows a plugin an install hosts', { contracts: { plugin: true, hosts: ['scope-1'] } }, ['todo', 'notes']],
    ['keeps a row whose bound version is not a plugin', { contracts: { plugin: false, hosts: [] } }, ['todo', 'notes']],
    ['keeps a row with no version to bind', { contracts: null }, ['todo', 'notes']],
    ['keeps a row the plane cannot answer for', new Error('404'), ['todo', 'notes']],
  ])('%s, and asks nothing of a row that is not a plugin', async (_, answer, shown) => {
    const asked: string[] = [];
    const kept = await withPluginHosts(rows, async (slug) => {
      asked.push(slug);
      if (answer instanceof Error) throw answer;
      return answer;
    });
    expect(kept.map((r) => r.slug)).toEqual(shown);
    expect(asked).toEqual(['notes']);
  });
});
