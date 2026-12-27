import { appearance, type Mode } from '../appearance';
import { useAppearance } from '../use-appearance';
import { Dropdown, IconButton } from './controls';

const SR_ONLY = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' } as const;
const LABEL: Record<Mode, string> = { system: 'System', light: 'Light', dark: 'Dark' };
const ORDER: Mode[] = ['system', 'light', 'dark'];

const svg = (d: string) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden dangerouslySetInnerHTML={{ __html: d }} />
);
const ICON: Record<Mode, string> = {
  system: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/>',
  light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  dark: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
};

/**
 * The appearance choice for a top bar: System, Light or Dark, with the one in force ticked and
 * named on the button. A `wa-dropdown`, so the keyboard and a phone's touch both reach it; it
 * sits in the top bar rather than the sidebar, which on a phone is behind a drawer.
 */
export function AppearanceMenu() {
  const state = useAppearance();
  return (
    <Dropdown
      placement="bottom-end"
      heading="Appearance"
      trigger={
        <span slot="trigger" style={{ display: 'inline-flex' }}>
          <IconButton label={`Appearance: ${LABEL[state.mode]}${state.forced ? ' (this page is set by its link)' : ''}`}>{svg(ICON[state.mode])}</IconButton>
        </span>
      }
      items={ORDER.map((m) => ({
        value: m,
        label: (
          <>
            {LABEL[m]}
            {m === state.mode && <span style={SR_ONLY}>, selected</span>}
          </>
        ),
        icon: svg(ICON[m]),
        details: m === state.mode ? <span aria-hidden="true">✓</span> : undefined,
      }))}
      onSelect={(v) => appearance().setMode(v as Mode)}
    />
  );
}
