import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PACKAGE_MANAGER } from './project-files.js';

test('scaffold emits the pnpm build policy, pins the pnpm it holds for, names itself in its entry, and carries its surface', () => {
  const parent = mkdtempSync(join(tmpdir(), 'create-substrat-'));
  const project = join(parent, 'project');
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL('./index.js', import.meta.url)), project]);
    assert.equal(
      readFileSync(join(project, 'pnpm-workspace.yaml'), 'utf8').replace(/\r\n/g, '\n'),
      'allowBuilds:\n  esbuild: false\n  workerd: false\n',
    );
    assert.equal(JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')).packageManager, PACKAGE_MANAGER);
    // The generated entry names the project, as `substrat entry` renders it from the package name.
    assert.match(readFileSync(join(project, 'src', 'worker.generated.ts'), 'utf8'), /^ \* project's worker entry:/m);
    // The reviewed surface the platform's build re-emits (D-76): the template's, the heading named for
    // the project, the one line `renderPermissionsMd` puts the package name in.
    // Read as LF: a Windows checkout holds the template, and so the scaffold, with CRLF.
    const lf = (text) => text.replace(/\r\n/g, '\n');
    const template = (file) => lf(readFileSync(fileURLToPath(new URL(`./template/${file}`, import.meta.url)), 'utf8'));
    assert.equal(lf(readFileSync(join(project, 'model.json'), 'utf8')), template('model.json'));
    const ours = lf(readFileSync(join(project, 'PERMISSIONS.md'), 'utf8')).split('\n');
    const theirs = template('PERMISSIONS.md').split('\n');
    assert.deepEqual(
      ours.flatMap((line, i) => (line === theirs[i] ? [] : [[line, theirs[i]]])),
      [['# Permission snapshot — project', '# Permission snapshot — bikeshop']],
    );
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

// Every tool that reads the template reads `templates()` / `TEMPLATE_LIST` in tools/template-sync.mjs, so a
// template added to the list is covered by all of them (#4590). A tool that still writes the template's
// path itself would cover the sample and forget the next one: this finds it. The ones listed read the
// sample's own files for a reason that is not "which templates are there", and each says which.
test('no tool names the template directory itself, but those that read one file of it', () => {
  const reads = {
    'agent-rules-emit.mts': "the sample's AGENTS.md is the one copy of the rules, which every template shares",
    'concept-lint.mts': 'the scaffold constant: its Decisions log wording rule, for the template with a concept',
    'concept-lint.test.mts': 'the same, in its test',
    'playbook-sync.mts': "the sample's playbook is the one copy, which every template shares",
    'launch-emit.mts': "the sample's .claude/launch.json is the one copy, which every template shares",
    'plugin-emit.mts': "the sample's session-start hook is the one copy, which every template shares",
    'problem-refusals.test.mjs': 'a route file of the sample, read as a fixture',
    'scaffold-check.mjs': 'a message about where a repair belongs, and the registry install of the default scaffold',
    'skill-paths.mjs': 'a path a skill cites, checked to exist',
    'template-sync.mjs': 'the list itself',
  };
  const tools = fileURLToPath(new URL('../../tools/', import.meta.url));
  const named = readdirSync(tools)
    .filter((f) => /\.(m?js|mts|ts|json)$/.test(f) && f !== 'playbook-sync.json')
    .filter((f) => /create-substrat['"`]?\s*,\s*['"`]template|create-substrat\/template/.test(readFileSync(join(tools, f), 'utf8')));
  assert.deepEqual(
    named.filter((f) => !(f in reads)),
    [],
    'a tool names packages/create-substrat/template itself: loop over templates() or TEMPLATE_LIST from tools/template-sync.mjs instead, or add it to `reads` here with the reason',
  );
  assert.deepEqual(Object.keys(reads).filter((f) => !named.includes(f)), [], 'a tool listed in `reads` no longer names the template: remove it from the list');
});

// The other half of the test above: a tool that is meant to read every template must still read the list.
// One that stopped (a path written back in, or the loop dropped) would check the sample and say nothing.
test('each tool that reads every template reads the list', () => {
  const tools = fileURLToPath(new URL('../../tools/', import.meta.url));
  const readers = [
    'boundary-lint.mjs',
    'entry-emit.mts',
    'host-permissions.mjs',
    'invocation-log.mjs',
    'model-diff.mts',
    'package-registrations.mts',
    'permission-diff.mts',
    'schedule-sweeper.mts',
    'worker-entries.mjs',
  ];
  for (const file of readers) {
    const text = readFileSync(join(tools, file), 'utf8');
    assert.match(text, /\b(templates\(\)|TEMPLATE_LIST)/, `${file} no longer reads the template list`);
    assert.match(text, /from '\.\/template-sync\.mjs'|import\('\.\/template-sync\.mjs'\)/, `${file} no longer imports tools/template-sync.mjs`);
  }
});
