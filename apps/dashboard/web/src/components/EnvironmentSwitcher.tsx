import { Button, Dropdown } from '@substrat-run/ui/wa';
import { APP_ENVIRONMENTS, PRODUCTION } from '../lib/app-objects';
import { Ic } from '../lib/icons';

/**
 * Which of the app's environments the page shows, in the app's header (D-83, #3530).
 *
 * An app has a production environment, which is everything that runs today, and named
 * environments beside it are a later step. So the menu lists Production alone and the page
 * is always production's; a link or a route that names no environment means production,
 * which is every link there is. The control is drawn now so the header has the shape it will
 * keep: a page about one environment of an app, with the four tabs below it.
 */
export function EnvironmentSwitcher() {
  return (
    <Dropdown
      trigger={
        <Button slot="trigger" variant="secondary" size="sm" title={`Environment: ${PRODUCTION.label}`}>
          <span data-environment={PRODUCTION.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span aria-hidden style={{ width: 6, height: 6, borderRadius: 3, background: 'var(--status-success-fg)' }} />
            {PRODUCTION.label}
            <Ic name="chevronDown" size={12} />
          </span>
        </Button>
      }
      heading="Environment"
      items={APP_ENVIRONMENTS.map((env) => ({
        value: env.id,
        label: env.label,
        details: <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>{env.id}</span>,
      }))}
      // One environment, and it is the one shown: nothing to switch to yet.
      onSelect={() => {}}
    />
  );
}
