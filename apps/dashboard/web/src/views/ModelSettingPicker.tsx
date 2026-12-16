import { Select } from '@substrat-run/ui/wa';
import type { ModelCatalogOption } from '../lib/api';

interface Props {
  value: string;
  /** What the setting's model is for: only the catalog's models of this purpose are listed. */
  purpose: string;
  catalog: readonly ModelCatalogOption[];
  onChange(value: string): void;
  /** The time a replaced model's sunset is read against, in ms since the epoch; now where not given. */
  now?: number;
}

function inputBound(tokens: number): string {
  return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 }).format(tokens).toLowerCase();
}

function tierPrices(tiers: ModelCatalogOption['tiers']): string {
  return tiers.map((tier, index) => {
    const previous = tiers[index - 1]?.upToInputTokens;
    const range = tier.upToInputTokens === null
      ? previous == null ? '' : `above ${inputBound(previous)} total input: `
      : previous == null
        ? `up to ${inputBound(tier.upToInputTokens)} total input: `
        : `above ${inputBound(previous)} to ${inputBound(tier.upToInputTokens)} total input: `;
    return `${range}$${tier.inputPer1M} input / $${tier.outputPer1M} output`;
  }).join('; ');
}

/** The one model-setting control shared by any vertical that declares kind: model. */
export function ModelSettingPicker({ value, purpose, catalog, onChange, now = Date.now() }: Props) {
  const active = catalog.filter((entry) => entry.purpose === purpose && entry.status === 'active');
  const current = active.find((entry) => entry.id === value);
  // A stored value the catalog still lists for this purpose but no setting newly takes: a replaced
  // embedding model, which answers until the UTC day of its sunset and is retired from then on, or a
  // deprecated chat model.
  const kept = current ? undefined : catalog.find((entry) => entry.purpose === purpose && entry.id === value);
  const today = new Date(now).toISOString().slice(0, 10);
  const keptLabel = !kept ? undefined
    : kept.status === 'replaced' && kept.sunset
      ? today >= kept.sunset ? `Retired on ${kept.sunset}` : `Replaced, answers until ${kept.sunset}`
      : 'Deprecated';
  const groups = new Map<string, ModelCatalogOption[]>();
  for (const entry of active) (groups.get(entry.servedBy) ?? groups.set(entry.servedBy, []).get(entry.servedBy)!).push(entry);

  return (
    <>
      <Select
        ariaLabel="Model"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        style={{ width: '100%', maxWidth: 460 }}
        options={[
          ...(!value ? [{ value: '', label: 'Choose a model' }] : []),
          ...(value && !current ? [{ value, label: kept && keptLabel ? `${keptLabel}: ${kept.label}` : `Unlisted: ${value}` }] : []),
          ...[...groups.entries()].flatMap(([servedBy, entries]) =>
            entries.map((entry) => ({ value: entry.id, label: entry.dimensions === null ? entry.label : `${entry.label} (${entry.dimensions} dimensions)`, group: servedBy }))),
        ]}
      />
      {current ? (
        <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 6 }}>
          {current.servedBy} · {current.dimensions !== null
            ? `${current.dimensions} dimensions per vector`
            : current.tiers.length === 1
              ? `List price from ${tierPrices(current.tiers)} per 1M tokens`
              : `List price per 1M tokens. One tier bills all input and output in each request, chosen by its total input tokens (including cached input): ${tierPrices(current.tiers)}`}
        </div>
      ) : value ? (
        <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 6 }}>
          {keptLabel
            ? `${keptLabel}. Choose a current model to move to.`
            : 'Unlisted value already saved. Choose a listed model to replace it.'}
        </div>
      ) : null}
    </>
  );
}
