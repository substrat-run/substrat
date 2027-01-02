import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';

/**
 * D-84: Notes' release can carry its module for Todo's script. Packaged as `substrat push` packages it, from this
 * workspace, in a node process of its own: the packaging imports a module it bundles on the fly, which vitest cannot.
 * What it answers as a plugin in Todo's script is `demos/todo/test/workerd-plugin-inside/`.
 */
const dist = join(createRequire(import.meta.url).resolve('@substrat-run/cli/package.json'), '..', 'dist');
const PACKAGE = `
const [dist, dir] = process.argv.slice(1);
const { deriveDeclaredSurface, readDeclaredModel } = await import(dist + 'push.js');
const { declaredPluginInside, pluginInsideModules } = await import(dist + 'plugin-inside.js');
const { registry } = await deriveDeclaredSurface(dir);
const [facet, facts] = await pluginInsideModules(dir, declaredPluginInside(dir), { slug: 'notes', version: '1.0.0', model: readDeclaredModel(dir), registry });
console.log(JSON.stringify({ exports: /export\\s*\\{[^}]*\\bScopeFacet\\b/.test(new TextDecoder().decode(facet.content)), facts: JSON.parse(new TextDecoder().decode(facts.content)) }));
`;

it('packages for inside its host, and says a member of Todo is a writer here', () => {
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', PACKAGE, `${pathToFileURL(dist).href}/`, join(import.meta.dirname, '..')], { encoding: 'utf8' });
  expect(JSON.parse(out)).toMatchObject({
    exports: true,
    facts: {
      plugin: 'notes', version: '1.0.0',
      // What Todo may call, and the keys it may use doing it: no writing of an item note among them.
      offers: [{
        contract: '@notes/notepad@1',
        operations: { add: { operation: 'notes/add-note' }, itemNotes: { operation: 'notes/list-item-notes' }, list: { operation: 'notes/list-notes' } },
        permissions: ['item-note:read', 'note:read', 'note:write'],
      }],
      roles: [{ key: 'writer' }], hostRoles: { member: ['writer'] },
    },
  });
});
