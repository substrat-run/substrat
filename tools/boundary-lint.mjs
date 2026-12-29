#!/usr/bin/env node
/**
 * Repo entry point for the layer rules. The implementation lives in
 * `packages/boundary-lint` and ships to strangers as
 * `@substrat-run/boundary-lint` — this monorepo lints itself with the same code
 * a from-scratch vertical runs, so the rules can never drift between what we
 * enforce on ourselves and what we enforce on the product.
 *
 * Kept as `tools/boundary-lint.mjs` because CI, CLAUDE.md, and
 * `.claude/settings.local.json` all name this path.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  lint,
  loadConfig,
  formatViolations,
} from '../packages/boundary-lint/dist/index.js';
import { templates } from './template-sync.mjs';
import { repoRoot } from './repo-path.mjs';

const root = repoRoot(import.meta.url);

let failed = false;

function report(label, found, where) {
  // A warning (R14 in an app that declares no client) is printed and fails nothing.
  const warned = found.filter((v) => v.warning);
  if (warned.length) {
    console.log(`boundary-lint (${label}): ${warned.length} warning(s)`);
    console.log(formatViolations(warned));
    console.log('');
  }
  const violations = found.filter((v) => !v.warning);
  if (!violations.length) return;
  failed = true;
  console.error(`boundary-lint (${label}): ${violations.length} violation(s)`);
  if (where) console.error(`  paths below are relative to ${where}`);
  console.error('');
  console.error(formatViolations(violations));
  console.error('');
}

report('workspace', lint(root, loadConfig(root)));

// The create-substrat template — module code by every rule that matters, and until
// #878 the one body of it nothing in this repo linted. It is not a workspace member
// (deliberately: #797 needs it to install from npm), so it is materialized into
// `packages/template-check` and linted there as a STANDALONE vertical — the same
// discovery path `substrat-boundary-lint` takes inside a real scaffold, which is how
// this can promise that what we enforce on ourselves is what a new project gets.
//
// This is the gate that caught `config-do.ts` missing from DEFAULT_HARNESS — after
// the release, on a user's machine, because nothing here had ever looked.
const checked = templates();
if (checked.length === 0) {
  console.error('boundary-lint: no template to check — a gate that checked nothing.');
  process.exit(2);
}

// A standalone lint whose engines did not resolve passes by scanning nothing, which is the one way
// this check could go quietly useless. A template that composes engines (the sample declares two) must
// resolve them. One that says it composes none (`engines: false` in the list) is held to it the other
// way: it names no engine in its package.json and imports none, so the mark cannot hide a real one.
let engines = [];
for (const t of checked) {
  if (t.engines) {
    const engineDir = join(t.dir, 'node_modules', '@substrat-run');
    engines = existsSync(engineDir) ? readdirSync(engineDir).filter((n) => n.startsWith('engine-')) : [];
    if (engines.length === 0) {
      console.error(
        'boundary-lint: the template check resolved NO engines — R5 would pass by scanning\n' +
          '  nothing. Run `pnpm install`, and `pnpm -r build` so the engines have a dist.',
      );
      process.exit(2);
    }
  } else {
    const named = enginesNamedIn(t.dir);
    if (named.length > 0) {
      console.error(`boundary-lint: ${t.rel} is marked \`engines: false\` in tools/template-sync.mjs but names ${named.join(', ')}.\n  Mark it \`engines: true\` so the layer rules resolve them.`);
      process.exit(2);
    }
  }
  report(`create-substrat ${t.id} template`, lint(t.dir), t.rel);
}

/** The engine packages a materialized template names, in its package.json or in any source file it holds. */
function enginesNamedIn(dir) {
  const found = new Set();
  const visit = (path) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const file = join(path, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (/\.(m?[jt]sx?|json)$/.test(entry.name)) for (const m of readFileSync(file, 'utf8').matchAll(/@substrat-run\/(engine-[a-z-]+)/g)) found.add(m[1]);
    }
  };
  visit(dir);
  return [...found];
}

if (failed) process.exit(1);
console.log(
  `boundary-lint: all layer rules hold (workspace + ${checked.length} create-substrat template(s): ${checked.map((t) => t.id).join(', ')}; ${engines.length} engines)`,
);
