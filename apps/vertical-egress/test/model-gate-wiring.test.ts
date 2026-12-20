/**
 * D-101: the model gate as the exit's wrangler configuration wires it, against the names the contracts
 * give. A configuration names an entrypoint as a string, so two copies of one name drift silently
 * unless something refuses the drift; this is that thing. It also holds the switch off in every
 * environment until it is turned on on purpose.
 */
import { MODEL_GATE_CALLS_ENTRYPOINT, MODEL_GATE_ENTRYPOINT } from '@substrat-run/contracts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { unstable_readConfig } from 'wrangler';

interface Resolved {
  vars: Record<string, unknown>;
  services: { binding: string; service: string; entrypoint?: string }[];
  durable_objects: { bindings: { name: string; class_name: string }[] };
  migrations: { tag: string; new_sqlite_classes?: string[] }[];
  ai?: { binding: string };
}

const config = fileURLToPath(new URL('../wrangler.jsonc', import.meta.url).href);
const readConfig = (env?: string): Resolved => unstable_readConfig({ config, env }) as unknown as Resolved;
const entry = readFileSync(fileURLToPath(new URL('../src/index.ts', import.meta.url).href), 'utf8');

describe('the model gate’s wiring (D-101)', () => {
  it.each([undefined, 'test'])('binds the control plane’s door by the contract’s name, with the gate switched off (env %s)', (env) => {
    const read = readConfig(env);
    expect(read.services.find((s) => s.binding === 'MODEL_GATE_CALLS')?.entrypoint).toBe(MODEL_GATE_CALLS_ENTRYPOINT);
    // Production states no switch, so it is a secret and off while unset; TEST states it off.
    expect(read.vars['MODEL_GATE']).toBe(env === 'test' ? 'off' : undefined);
    expect(read.ai?.binding).toBe('AI');
    expect(read.durable_objects.bindings).toContainEqual(expect.objectContaining({ name: 'MODEL_BUDGET', class_name: 'ModelBudget' }));
    expect(read.migrations.flatMap((m) => m.new_sqlite_classes ?? [])).toContain('ModelBudget');
  });

  it('exports the gate’s entrypoint and its budget object from the main module, by the names bindings use', () => {
    expect(entry).toMatch(new RegExp(`export \\{ ${MODEL_GATE_ENTRYPOINT} \\} from '\\./model-gate-entry\\.js';`));
    expect(entry).toMatch(/export \{ ModelBudget \} from '\.\/model-budget\.js';/);
  });
});
