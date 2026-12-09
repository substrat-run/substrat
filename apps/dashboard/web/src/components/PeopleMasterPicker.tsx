import { Dialog, Select } from '@substrat-run/ui/wa';
import { useState } from 'react';
import type { PeopleMasterChoices } from '../lib/api';

/**
 * K-63: whether a choice of master is owed. Only when the app takes its people from another and the
 * team has more than one install of that one: with exactly one, the install binds it by itself, and
 * with none there is nothing to choose.
 */
export function peopleChoiceOwed(choices: PeopleMasterChoices | null | undefined): choices is PeopleMasterChoices & { master: string } {
  return !!choices?.master && choices.candidates.length > 1;
}

/** Each install's label: its name, with the tail of its id where two installs share a name. */
function optionsOf(choices: PeopleMasterChoices): { value: string; label: string }[] {
  const names = new Map<string, number>();
  for (const c of choices.candidates) names.set(c.name, (names.get(c.name) ?? 0) + 1);
  return [
    { value: '', label: 'Choose later, under this app’s peers' },
    ...choices.candidates.map((c) => ({
      value: c.scopeId,
      label: (names.get(c.name) ?? 0) > 1 ? `${c.name} · ${c.scopeId.slice(-6).toLowerCase()}` : c.name,
    })),
  ];
}

/**
 * The choice itself: which of the team's installs of the master this app takes its people from.
 * Left on "choose later", the app installs unbound, and nobody can sign in to it until it is chosen
 * under the app's peers.
 */
export function PeopleMasterPicker({
  choices,
  value,
  onChange,
}: {
  choices: PeopleMasterChoices & { master: string };
  value: string;
  onChange: (scopeId: string) => void;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <Select
        label="People from"
        options={optionsOf(choices)}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{ maxWidth: 420 }}
      />
      <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
        This app takes its people from {choices.master}, and this team has {choices.candidates.length} installs of it. The
        one you choose is the one it asks about who may sign in; it is not changed by a later install.
      </div>
    </div>
  );
}

/** The same choice, asked when an install stuck provisioning is resumed: its first choice is not kept. */
export function ResumePeopleDialog({
  appName,
  choices,
  onAnswer,
}: {
  appName: string;
  choices: PeopleMasterChoices & { master: string };
  /** The chosen install ('' for later), or null if the person backed out. */
  onAnswer: (peopleMaster: string | null) => void;
}) {
  const [value, setValue] = useState('');
  return (
    <Dialog
      open
      width={520}
      title={`Resume ${appName}`}
      description="Finishing this install also binds where its people come from."
      confirmLabel="Resume"
      onConfirm={() => onAnswer(value)}
      onCancel={() => onAnswer(null)}
    >
      <PeopleMasterPicker choices={choices} value={value} onChange={setValue} />
    </Dialog>
  );
}
