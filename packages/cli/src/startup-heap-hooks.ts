/**
 * Module hooks for `startup-heap-child.ts`: each `cloudflare:*` import is answered by a stub exporting
 * the names its importer asks for, so a worker bundle imports in Node. The classes do nothing, which is
 * all module scope needs: it defines subclasses and never constructs them.
 */
import { readFileSync } from 'node:fs';
import type { LoadHook, ResolveHook } from 'node:module';

const asked = new Map<string, Set<string>>();
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const resolve: ResolveHook = async (spec, ctx, next) => {
  if (!spec.startsWith('cloudflare:')) return next(spec, ctx);
  const names = asked.get(spec) ?? new Set<string>();
  if (ctx.parentURL?.startsWith('file:')) {
    const src = readFileSync(new URL(ctx.parentURL), 'utf8');
    for (const m of src.matchAll(new RegExp(`import\\s*\\{([^}]*)\\}\\s*from\\s*["']${escaped(spec)}["']`, 'g'))) {
      for (const part of m[1]!.split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0]!.trim();
        if (name) names.add(name);
      }
    }
  }
  asked.set(spec, names);
  return { url: `stub:${spec}`, shortCircuit: true };
};

export const load: LoadHook = async (url, ctx, next) => {
  if (!url.startsWith('stub:')) return next(url, ctx);
  const source = [...(asked.get(url.slice(5)) ?? [])]
    .map((n) => (n === 'env' ? 'export const env = {};' : `export class ${n} { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }`))
    .join('\n');
  return { format: 'module', source, shortCircuit: true };
};
