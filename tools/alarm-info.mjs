#!/usr/bin/env node
/**
 * An `alarm` method that hands the wake on to another alarm passes the wake's info with it.
 *
 * The kernel's `runAlarm` (`@substrat-run/kernel/alarm`) keeps the time the running alarm is for, and a
 * set made inside it is placed after that time. A class that overrides `alarm()` over a platform class and
 * calls `super.alarm()`, or a forwarder that calls its inner object's `alarm`, without the info hands the
 * inner handler no time: its next alarm is then judged against now alone.
 *
 * Refused: an `alarm` method, or the private `#alarm` a handler hands its body to, that calls
 * `super.alarm(…)` or forwards `'alarm'` (`#call('alarm', [ … ])`) while taking no parameter, or without
 * passing the one it takes. An `alarm` that forwards nothing is not judged: it is a handler of its own. A
 * method or a call that must drop it says why on the line above it with `alarm-info-allow: <reason>`.
 *
 * Text, not an AST: the method's body is found by matching braces, strings and comments included, so a
 * loud false positive beats a silent pass. Not seen: a forward through a property (`this.#impl.alarm()`),
 * and a brace inside a string, which ends the body early. Neither is in the repository today.
 */
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HEADER = /^[ \t]*(?:(?:public|protected|override|async)\s+)*(#?alarm)\s*\(([^)]*)\)\s*(?::[^{;]*)?\{/gm;
const SUPER_CALL = /super\.alarm\s*(?:\?\.)?\s*\(([^)]*)\)/g;
const FORWARD_CALL = /\(\s*['"]alarm['"]\s*,\s*\[([^\]]*)\]/g;
const ALLOW = /alarm-info-allow:\s*\S/;

/** Every `alarm` or `#alarm` method in `src` that forwards the wake without its info: `[{ line, why }]`. */
export function findDroppedInfo(src) {
  const out = [];
  for (const m of src.matchAll(HEADER)) {
    const open = m.index + m[0].length - 1;
    let depth = 0;
    let end = open;
    for (; end < src.length; end++) {
      if (src[end] === '{') depth++;
      else if (src[end] === '}' && --depth === 0) break;
    }
    const body = src.slice(open, end);
    const lines = src.split('\n');
    const line = src.slice(0, m.index).split('\n').length;
    if (ALLOW.test(lines[line - 2] ?? '')) continue;
    const param = /^\s*([A-Za-z_$][\w$]*)/.exec(m[2])?.[1];
    for (const call of [...body.matchAll(SUPER_CALL), ...body.matchAll(FORWARD_CALL)]) {
      const callLine = src.slice(0, open + call.index).split('\n').length;
      if (ALLOW.test(lines[callLine - 2] ?? '')) continue;
      const passes = param !== undefined && new RegExp(`(^|[^\\w$.])${param.replace('$', '\\$')}($|[^\\w$])`).test(call[1]);
      if (!passes) {
        out.push({ line, name: m[1], why: param === undefined ? 'takes no info and forwards the wake' : `forwards the wake without '${param}'` });
        break;
      }
    }
  }
  return out;
}

function main() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const files = execFileSync('git', ['ls-files', '*.ts', '*.mts', '*.tsx'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter((f) => f && !f.endsWith('.d.ts') && !/\.generated\./.test(f) && !f.split('/').includes('dist'));
  const found = [];
  for (const f of files) {
    let src;
    try {
      src = readFileSync(join(root, f), 'utf8');
    } catch {
      continue;
    }
    if (!src.includes('alarm')) continue;
    for (const d of findDroppedInfo(src)) found.push(`${f}:${d.line}: ${d.name}() ${d.why}`);
  }
  if (found.length > 0) {
    console.error(`lint:alarm-info: ${found.length} alarm method(s) hand the wake on without its info:\n  ${found.join('\n  ')}`);
    console.error("Take `info?: AlarmInvocationInfo` and pass it on, or say why on the line above with `alarm-info-allow: <reason>`.");
    process.exit(1);
  }
  console.log(`lint:alarm-info: ${files.length} files, every forwarded alarm passes its info.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
