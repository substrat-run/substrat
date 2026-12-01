import { Button, Dropdown } from '@substrat-run/ui/wa';
import type { AppEnvironmentRow } from '../lib/api';
import { PRODUCTION_ENVIRONMENT, environmentLabel } from '../lib/app-objects';
import { Ic } from '../lib/icons';

/**
 * Which of the app's environments the page shows, in the app's header (D-83, #3648).
 *
 * It lists the app's environments as the platform answers them, production first. A team that
 * installed somebody else's listed app is answered with production alone, its own install. Until
 * the list is read, or when it cannot be, the menu holds production alone and says why, so the
 * reader is never offered a name the platform did not give. `shown` is the environment the page's
 * address names; choosing another changes the address, and production writes none.
 */
export function EnvironmentSwitcher({
  environments,
  shown = PRODUCTION_ENVIRONMENT,
  onSelect,
}: {
  /** `undefined` while reading, `null` when the read failed. */
  environments?: readonly AppEnvironmentRow[] | null | undefined;
  /** The environment's name the page's address names: `prod` for production. */
  shown?: string;
  onSelect?: (name: string) => void;
}) {
  const production = shown === PRODUCTION_ENVIRONMENT;
  const listed = environments ?? [];
  const names = listed.length ? listed.map((e) => e.name) : [PRODUCTION_ENVIRONMENT];
  const items = names.map((name, i) => {
    const env = listed.find((e) => e.name === name);
    return {
      value: name,
      label: environmentLabel(name),
      // The named ones under a rule: production is the one that runs, the rest sit beside it.
      separated: i === 1,
      details: (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>
          {env && !env.production && env.hostname ? env.hostname : name}
          {name === shown && <Ic name="check" size={12} />}
        </span>
      ),
    };
  });
  if (environments === null) {
    items.push({ value: '', label: 'Environments could not be read', separated: true, details: <span /> });
  } else if (environments === undefined && onSelect) {
    items.push({ value: '', label: 'Reading environments…', separated: true, details: <span /> });
  }
  return (
    <Dropdown
      trigger={
        <Button slot="trigger" variant="secondary" size="sm" title={`Environment: ${environmentLabel(shown)}`}>
          <span data-environment={shown} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span aria-hidden style={{ width: 6, height: 6, borderRadius: 3, background: production ? 'var(--status-success-fg)' : 'var(--status-warning-fg)' }} />
            {environmentLabel(shown)}
            <Ic name="chevronDown" size={12} />
          </span>
        </Button>
      }
      heading="Environment"
      items={items}
      onSelect={(name) => {
        if (name && name !== shown) onSelect?.(name);
      }}
    />
  );
}
