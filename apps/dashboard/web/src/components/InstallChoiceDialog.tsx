import { Dialog } from '@substrat-run/ui/wa';
import { useState } from 'react';
import type { ContractChoice, ContractChoices, PeopleMasterChoices } from '../lib/api';
import { ContractPicker, contractChoiceComplete, contractChoiceOwed, contractChoiceSent, peopleFromHost } from './ContractPicker';
import { PeopleMasterPicker, peopleChoiceOwed } from './PeopleMasterPicker';

/** What a finished or repeated install is sent: each choice only when the person made it. */
export interface InstallChoice {
  peopleMaster?: string;
  contracts?: ContractChoice;
}

/** Whether finishing or repeating an install has a choice to ask at all. */
export function installChoiceOwed(people: PeopleMasterChoices | null, contracts: ContractChoices | null): boolean {
  return peopleChoiceOwed(people) || contractChoiceOwed(contracts);
}

/**
 * The install form's two choices, asked again when a stuck install is resumed or a failed one is
 * retried: neither keeps what its first attempt chose. An app whose contract uses nothing in the team
 * can serve is not asked about them here, since no answer helps; the server says why.
 */
export function InstallChoiceDialog({
  verb,
  appName,
  people,
  contracts,
  onAnswer,
}: {
  verb: 'Resume' | 'Retry';
  appName: string;
  people: PeopleMasterChoices | null;
  contracts: ContractChoices | null;
  /** The choices made, or null if the person backed out. */
  onAnswer: (choice: InstallChoice | null) => void;
}) {
  const [peopleMaster, setPeopleMaster] = useState('');
  const [picked, setPicked] = useState<ContractChoice>({});
  // A plugin whose host is also where its people come from is asked once, as the install form does.
  const hostPeople = peopleFromHost(contracts, picked, people);
  const answer = () => {
    const master = peopleChoiceOwed(people) ? hostPeople ?? peopleMaster : '';
    const sent = contractChoiceSent(contracts, picked);
    onAnswer({ ...(master ? { peopleMaster: master } : {}), ...(sent ? { contracts: sent } : {}) });
  };
  return (
    <Dialog
      open
      width={520}
      title={`${verb} ${appName}`}
      description="This install also binds the app to other installs of this team."
      confirmLabel={verb}
      confirmDisabled={!contractChoiceComplete(contracts, picked)}
      onConfirm={answer}
      onCancel={() => onAnswer(null)}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {peopleChoiceOwed(people) && hostPeople === null && (
          <PeopleMasterPicker choices={people} value={peopleMaster} onChange={setPeopleMaster} />
        )}
        {contractChoiceOwed(contracts) && <ContractPicker choices={contracts} value={picked} onChange={setPicked} />}
      </div>
    </Dialog>
  );
}
