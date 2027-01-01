#!/usr/bin/env node
/**
 * `npm create substrat <dir>` — scaffold a Substrat vertical.
 *
 * Copies the instruction layer (AGENTS.md, the playbook, and the per-tool command
 * stubs for Claude Code / Cursor / opencode) into a new project, then generates the
 * tooling configs that need the project name interpolated. The result is a project
 * that installs and whose AI tools already know the rules and the build flow — the
 * agent writes the vertical itself, guided by `.substrat/playbook.md`.
 *
 * Dependency-free and buildless on purpose — node built-ins only, so it can never
 * break at install time and damage the name it exists to protect.
 */

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BLANK_REPLACES, BLANK_SHARED, TEMPLATES, TSCONFIG, VITEST_CONFIG, packageJson, permissionsMdFor } from './project-files.js';
import { offerLongPaths } from './windows.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const TEMPLATE = join(HERE, TEMPLATES.sample.dir);
const TEMPLATE_BLANK = join(HERE, TEMPLATES.blank.dir);

const DOCS = 'https://substrat.net';

function fail(message) {
  process.stderr.write(`\n  create-substrat: ${message}\n\n`);
  process.exit(1);
}

function usage() {
  process.stdout.write(
    [
      '',
      '  Scaffold a Substrat app.',
      '',
      '    npm create substrat <dir>',
      '    npm create substrat .        # scaffold into the current directory',
      '    npm create substrat <dir> --template blank',
      '                                 # no sample app: one module, one permission, one role, one entity',
      '',
      `  Docs: ${DOCS}`,
      '',
      '',
    ].join('\n'),
  );
}

/** npm names: lowercase, url-safe, no leading dot/underscore. */
function toPackageName(dir) {
  const name = basename(resolve(dir))
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '');
  return name || 'substrat-vertical';
}

const GITIGNORE = `node_modules/
dist/
*.sqlite
*.sqlite-*
*.db
.data/
.DS_Store

# Which kernel version this checkout last announced to an agent (.substrat/hooks
# /session-start.mjs). Per-checkout state, not a project fact.
.substrat/.docs-pin
# Opt out of that hook entirely by creating this file.
.substrat/no-session-context
`;

function readme(name) {
  return `# ${name}

A multi-tenant business app built on [Substrat](${DOCS}).

\`src/\` ships with a small **working reference app** (a bike-repair shop, green via
\`npm test\`) — your worked example and starting point. The build flow reshapes it into your
own domain; it is not meant to survive as-is.

## Build it

Open this project in Claude Code, Cursor, or opencode and start the build flow:

- **Claude Code**: \`/substrat\`
- **Cursor / opencode**: run the \`new-vertical\` command

Both follow [\`.substrat/playbook.md\`](.substrat/playbook.md). The always-on rules the
agent must not violate live in [\`AGENTS.md\`](AGENTS.md).

## Gates

\`\`\`sh
pnpm install
pnpm test                 # the scenario, including the denials
pnpm lint:boundaries      # the layer rules (also: npx @substrat-run/boundary-lint)
pnpm typecheck
\`\`\`
`;
}

function blankReadme(name) {
  return `# ${name}

A multi-tenant business app built on [Substrat](${DOCS}), from the blank template: one module, one
permission (\`app:use\`), one role (\`owner\`), one entity (\`note\`) with its table and two operations.
\`npm test\` is green and \`pnpm dev\` runs it.

The instruction layer (\`AGENTS.md\`, \`.substrat/playbook.md\`, the editor commands) is the same as the
sample template's and still speaks of its bike-repair shop as the worked example. This project does
not carry that shop: \`demos/todo\` in the Substrat repository is the smallest worked example of the
chain you add next, an entity in \`src/entities.ts\`, its table in \`src/migrations.ts\`, its operations
in \`src/operations.ts\` and their handlers in \`src/module.ts\`. Re-emit the generated files after a
change to what they are read from: \`substrat entry\` (\`src/worker.generated.ts\`) and
\`substrat surface\` (\`model.json\`, \`PERMISSIONS.md\`).

## Gates

\`\`\`sh
pnpm install
pnpm test                 # the scenario, including the denial
pnpm lint:boundaries      # the layer rules (also: npx @substrat-run/boundary-lint)
pnpm typecheck
\`\`\`
`;
}

/** `[dir, template]` from the command line: `--template blank` or `--template=blank`, in either order with the directory. */
function parseArgs(argv) {
  let target;
  let template = 'sample';
  let seenTemplate = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') return { help: true };
    // `npm create substrat -- <dir>` may hand a bare `--` on: it ends options, and means nothing here.
    if (arg === '--') continue;
    const named = arg === '--template' ? argv[++i] : arg.startsWith('--template=') ? arg.slice('--template='.length) : undefined;
    if (arg === '--template' || arg.startsWith('--template=')) {
      if (!Object.hasOwn(TEMPLATES, named ?? '')) fail(`--template takes ${Object.keys(TEMPLATES).join(' or ')}, not ${JSON.stringify(named ?? '')}`);
      if (template !== 'sample' || seenTemplate) fail('--template was given twice');
      seenTemplate = true;
      template = named;
    } else if (arg.startsWith('-')) {
      fail(`unknown option ${arg}`);
    } else if (target === undefined) {
      target = arg;
    } else {
      fail(`one directory only, but ${JSON.stringify(target)} and ${JSON.stringify(arg)} were given`);
    }
  }
  return { target, template };
}

async function main() {
  const { help, target, template } = parseArgs(process.argv.slice(2));
  if (help) {
    usage();
    process.exit(0);
  }
  if (!target) {
    usage();
    fail('a target directory is required — e.g. `npm create substrat my-app` (or `.` for here).');
  }

  const dest = resolve(target);
  if (existsSync(dest) && readdirSync(dest).some((f) => f === 'package.json')) {
    fail(`${target} already looks like a project (package.json present). Refusing to overwrite.`);
  }
  if (!existsSync(TEMPLATE)) {
    fail('template payload is missing from the package — please report this.');
  }

  mkdirSync(dest, { recursive: true });

  // The static instruction layer: AGENTS.md, CLAUDE.md, .substrat/, and the per-tool stubs.
  const blank = template === 'blank';
  // The blank template is the sample's files less the sample: what it replaces is never copied, and its
  // own come in after; everything else (the instruction layer, the editor configs, the pattern-limit
  // wiring in test/) is the one copy the sample has. Nothing already in the directory is removed: a
  // file of the project's own that the template does not write is left, as the default template leaves it.
  const left = (rel) => rel.split(sep).join('/');
  cpSync(TEMPLATE, dest, {
    recursive: true,
    filter: (source) => {
      const rel = left(relative(TEMPLATE, source));
      if (!blank || rel === '' || !BLANK_REPLACES.includes(rel.split('/')[0])) return true;
      return BLANK_SHARED.some((file) => file === rel || file.startsWith(`${rel}/`));
    },
  });
  if (blank) cpSync(TEMPLATE_BLANK, dest, { recursive: true });

  // Generated configs — these need the project name, so they aren't in the template.
  const name = toPackageName(target);
  const was = TEMPLATES[template].name;
  writeFileSync(join(dest, 'package.json'), packageJson(name, template));
  // The gate key is the project's registry slug (the package name): a vertical may declare only
  // its own slug and the engines' keys (#2388), so the template's `bikeshop` becomes the name.
  // The blank template's module takes it too, as its id.
  const named = new RegExp(`(entitlementKey: |ENTITLEMENT_KEYS = \\[[^\\]]*${blank ? "|\\bid: " : ''})'${was}'`, 'g');
  for (const file of ['src/manifest.ts', 'src/provision.ts']) {
    const path = join(dest, file);
    writeFileSync(path, readFileSync(path, 'utf8').replace(named, `$1'${name}'`));
  }
  // The generated entry's header names the vertical as `substrat entry` does, by the package name, so
  // `substrat entry --check` is clean on a fresh scaffold.
  const entry = join(dest, 'src', 'worker.generated.ts');
  writeFileSync(entry, readFileSync(entry, 'utf8').replace(` * ${was}'s worker entry:`, ` * ${name}'s worker entry:`));
  // The permission snapshot names the package in its heading, as `substrat surface` renders it, so a
  // fresh scaffold carries the model.json and PERMISSIONS.md the platform's build re-emits (D-76).
  const snapshot = join(dest, 'PERMISSIONS.md');
  const surface = permissionsMdFor(readFileSync(snapshot, 'utf8'), name, was);
  // The blank template's module is named for the project too, and the snapshot names the module
  // where it says who declares a key and which module an operation is in.
  writeFileSync(snapshot, blank ? surface.replaceAll(`\`${was}\``, `\`${name}\``) : surface);
  writeFileSync(join(dest, 'tsconfig.json'), TSCONFIG);
  writeFileSync(join(dest, 'vitest.config.ts'), VITEST_CONFIG);
  writeFileSync(join(dest, '.gitignore'), GITIGNORE);
  writeFileSync(join(dest, 'README.md'), blank ? blankReadme(name) : readme(name));

  const where = target === '.' ? '' : `  cd ${target}\n`;
  process.stdout.write(
    [
      '',
      `  Scaffolded ${name}.`,
      '',
      '  The instruction layer is in place — Claude Code, Cursor, and opencode all',
      '  read the same rules (AGENTS.md) and build flow (.substrat/playbook.md).',
      '',
      '  Next:',
      where + '  pnpm install',
      '  Then open the project in your AI editor and start the build flow:',
      '    Claude Code:      /substrat',
      '    Cursor / opencode: the new-vertical command',
      '',
      '',
    ].join('\n'),
  );

  // Windows only, and only when the setting is off: one question, then Windows' own prompt.
  const longPaths = await offerLongPaths();
  if (longPaths.length) process.stdout.write(`${longPaths.join('\n')}\n`);
}

main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
