import { Select } from '@substrat-run/ui/wa';
import type { ContractChoice, ContractChoices, PeopleMasterChoices } from '../lib/api';

/**
 * App-contracts §5 guard 2: whether the install form owes a contract choice. A plugin's host when
 * several installs could host it; an app's install for each use that several installs fit. With one
 * candidate the install binds it by itself, and the platform never picks among several.
 */
export function contractChoiceOwed(choices: ContractChoices | null | undefined): choices is ContractChoices {
  if (!choices || choices.refusal !== null) return false;
  return choices.plugin ? choices.hosts.length > 1 : choices.uses.some((u) => u.candidates.length > 1);
}

/**
 * Whether every choice owed has been made, so the install will not be refused for a missing one. An
 * optional use (D-89) owes none: left unchosen, the install leaves it unbound for the peers panel.
 */
export function contractChoiceComplete(choices: ContractChoices | null | undefined, value: ContractChoice): boolean {
  if (!contractChoiceOwed(choices)) return true;
  if (choices.plugin) return !!value.host;
  return choices.uses.every((u) => u.optional || u.candidates.length <= 1 || !!value.uses?.[u.contract]);
}

/**
 * What the install posts: only the choices made, and none when none was owed. With them, every other install's
 * optional use the form showed (D-89): installing on the form is what binds them.
 */
export function contractChoiceSent(choices: ContractChoices | null | undefined, value: ContractChoice): ContractChoice | undefined {
  const own = ownChoiceSent(choices, value);
  const hostUses = choices && choices.refusal === null ? choices.hostUses.map(({ scopeId, contract }) => ({ scopeId, contract })) : [];
  return hostUses.length > 0 ? { ...own, hostUses } : own;
}

function ownChoiceSent(choices: ContractChoices | null | undefined, value: ContractChoice): ContractChoice | undefined {
  if (!contractChoiceOwed(choices)) return undefined;
  if (choices.plugin) return value.host ? { host: value.host } : undefined;
  const uses = Object.fromEntries(Object.entries(value.uses ?? {}).filter(([, v]) => v));
  return Object.keys(uses).length > 0 ? { uses } : undefined;
}

/** One other install's optional use, as the form says the install binds it: whose, which contract, and how it calls. */
export function hostUseText(use: ContractChoices['hostUses'][number]): string {
  const how = [use.as === 'person' ? 'calls as the signed-in person' : null, use.personalData ? 'receives personal data' : null].filter(Boolean);
  return `${use.name} uses ${use.contract} when an install offers it${how.length > 0 ? `, and ${how.join(' and ')}` : ''}: this install is bound for it.`;
}

/**
 * The people question, where a plugin's host answers it: the host is one of the installs its people can come
 * from, and an install is bound to one install of each app. The host's id, '' while it is still to be chosen,
 * or null where the people are a question of their own.
 */
export function peopleFromHost(choices: ContractChoices | null | undefined, value: ContractChoice, people: PeopleMasterChoices | null | undefined): string | null {
  if (!choices?.plugin || choices.refusal !== null || !people) return null;
  const master = (scopeId: string) => people.candidates.some((c) => c.scopeId === scopeId);
  const host = choices.hosts.length === 1 ? choices.hosts[0]!.scopeId : value.host;
  if (host) return master(host) ? host : null;
  return choices.hosts.some((h) => master(h.scopeId)) ? '' : null;
}

/** Each install's label: its name, with the tail of its id where two installs share a name. */
function optionsOf(candidates: readonly { scopeId: string; name: string }[]): { value: string; label: string }[] {
  const names = new Map<string, number>();
  for (const c of candidates) names.set(c.name, (names.get(c.name) ?? 0) + 1);
  return [
    { value: '', label: 'Choose an install' },
    ...candidates.map((c) => ({
      value: c.scopeId,
      label: (names.get(c.name) ?? 0) > 1 ? `${c.name} · ${c.scopeId.slice(-6).toLowerCase()}` : c.name,
    })),
  ];
}

/**
 * The install form's contract section: why an install would be refused whatever is chosen, or the
 * choice it owes. A plugin binds every use to one host; an app binds each use to one install, and the
 * uses one app offers to the same install of it.
 */
export function ContractPicker({
  choices,
  value,
  onChange,
}: {
  choices: ContractChoices;
  value: ContractChoice;
  onChange: (value: ContractChoice) => void;
}) {
  const hint = (text: string) => <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{text}</div>;
  if (choices.refusal !== null) {
    return (
      <div style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>
        This app cannot be installed in this team yet: {choices.refusal}.
      </div>
    );
  }
  const hostUses = choices.hostUses.length > 0 && (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {choices.hostUses.map((u) => (
        <div key={`${u.scopeId} ${u.contract}`} style={{ fontSize: 12.5 }}>
          {hostUseText(u)}
        </div>
      ))}
      {hint('Remove a binding on that app\'s Peers panel.')}
    </div>
  );
  if (!contractChoiceOwed(choices)) return hostUses || null;
  if (choices.plugin) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {hostUses}
        <Select
          label="Host"
          options={optionsOf(choices.hosts)}
          value={value.host ?? ''}
          onChange={(e) => onChange({ host: e.target.value || undefined })}
          style={{ maxWidth: 420 }}
        />
        {hint(`This app is a plugin, and ${choices.hosts.length} installs of this team offer what it uses. It runs against the one you choose.`)}
      </div>
    );
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {hostUses}
      {choices.uses
        .filter((u) => u.candidates.length > 1)
        .map((u) => (
          <Select
            key={u.contract}
            label={u.optional ? `${u.contract} (optional: left unbound if none is chosen)` : u.contract}
            options={optionsOf(u.candidates)}
            value={value.uses?.[u.contract] ?? ''}
            onChange={(e) => onChange({ uses: { ...value.uses, [u.contract]: e.target.value } })}
            style={{ maxWidth: 420 }}
          />
        ))}
      {hint('Several installs of this team offer what this app uses. Each choice is the install it calls for that contract.')}
    </div>
  );
}
