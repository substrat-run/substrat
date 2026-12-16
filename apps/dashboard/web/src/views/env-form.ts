import type { AppEnvView } from '../lib/api';

/** One value the Environment tab saves. */
export interface EnvSaveEntry {
  key: string;
  value: string;
  secret: boolean;
}

/**
 * The Environment tab's inputs as a fresh view seeds them: a non-secret setting shows its stored value,
 * or its declared default; a secret starts blank, since its value is never returned.
 */
export function envInputsOf(view: Pick<AppEnvView, 'spec' | 'values'>): Record<string, string> {
  const byKey = new Map(view.values.map((v) => [v.key, v]));
  const next: Record<string, string> = {};
  for (const s of view.spec) next[s.key] = s.secret ? '' : byKey.get(s.key)?.value ?? s.default ?? '';
  for (const v of view.values) if (!view.spec.some((s) => s.key === v.key)) next[v.key] = v.isSecret ? '' : v.value ?? '';
  return next;
}

/**
 * What a save sends: every non-blank input, except a model setting the team did not change. A model
 * setting's input is unchanged when it equals the stored value, or the declared default where nothing is
 * stored (the binding applies the default anyway). Sent again, such a value would be judged as a new
 * choice, so a deprecated or replaced model shown as the current state would fail a save of another key.
 */
export function envSaveEntries(view: Pick<AppEnvView, 'spec' | 'values'>, inputs: Readonly<Record<string, string>>): EnvSaveEntry[] {
  const byKey = new Map(view.values.map((v) => [v.key, v]));
  const specKeys = new Set(view.spec.map((s) => s.key));
  const entries: EnvSaveEntry[] = [];
  for (const s of view.spec) {
    const value = inputs[s.key] ?? '';
    if (value === '') continue;
    if (s.kind === 'model') {
      const stored = byKey.get(s.key)?.value;
      if (stored != null ? value === stored : value === s.default) continue;
    }
    entries.push({ key: s.key, value, secret: s.secret });
  }
  for (const v of view.values) {
    if (specKeys.has(v.key)) continue;
    const value = inputs[v.key] ?? '';
    if (value !== '') entries.push({ key: v.key, value, secret: v.isSecret });
  }
  return entries;
}
