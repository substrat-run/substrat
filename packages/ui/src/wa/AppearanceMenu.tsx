import { appearance, type Mode } from '../appearance';
import { useAppearance } from '../use-appearance';
import { IconTile } from '../components/AppShell';
import { SubIcon, SubIcons, type SubIconName } from '../components/icons';
import { Dropdown } from './controls';

const SR_ONLY = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' } as const;
const LABEL: Record<Mode, string> = { system: 'System', light: 'Light', dark: 'Dark' };
const ORDER: Mode[] = ['system', 'light', 'dark'];

const ICON: Record<Mode, SubIconName> = { system: 'monitor', light: 'sun', dark: 'moon' };
const icon = (name: SubIconName) => <SubIcon d={SubIcons[name]} />;

/**
 * The appearance choice for a top bar: System, Light or Dark, with the one in force ticked. The
 * button draws the look showing now (sun or moon) and names the choice. A `wa-dropdown`, so the keyboard and a phone's touch both reach it; it
 * sits in the top bar rather than the sidebar, which on a phone is behind a drawer.
 */
export function AppearanceMenu() {
  const state = useAppearance();
  const shown = state.dark ? 'dark' : 'light';
  const choice = state.mode === 'system' ? `System, ${shown} now` : LABEL[state.mode];
  return (
    <Dropdown
      placement="bottom-end"
      heading="Appearance"
      trigger={
        // The same button as the notifications bell beside it, so size, hover and centring match.
        <IconTile slot="trigger" size={28} label={state.forced ? `Change appearance (this page is ${shown}, set by its link)` : `Change appearance (${choice})`}>
          {icon(state.dark ? 'moon' : 'sun')}
        </IconTile>
      }
      items={ORDER.map((m) => ({
        value: m,
        label: (
          <>
            {LABEL[m]}
            {m === state.mode && <span style={SR_ONLY}>, selected</span>}
          </>
        ),
        icon: icon(ICON[m]),
        details: m === state.mode ? <span aria-hidden="true">✓</span> : undefined,
      }))}
      onSelect={(v) => appearance().setMode(v as Mode)}
    />
  );
}
