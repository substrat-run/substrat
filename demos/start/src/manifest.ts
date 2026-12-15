import {
  manifestEntities,
  manifestOperations,
  moduleManifest,
  permissionKey,
  purgeSchedulesOf,
  type EnvVarSpec,
} from '@substrat-run/contracts';
import { startEntities } from './entities.js';
import { startOperations } from './operations.js';

// ============================================================================
// Start's MANIFEST: assembled from the declaration, not written. What is left
// here is deployment facts and the permission DESCRIPTIONS, which are prose and
// feed the permission diff (PERMISSIONS.md).
// ============================================================================

export const START_PERM = {
  starta: permissionKey.parse('dialog:starta'),
  svara: permissionKey.parse('dialog:svara'),
  glomma: permissionKey.parse('dialog:glomma'),
  redigera: permissionKey.parse('utkast:redigera'),
  dela: permissionKey.parse('utkast:dela'),
  lasDelat: permissionKey.parse('utkast:las-delat'),
  assistera: permissionKey.parse('dialog:assistera'),
  taOver: permissionKey.parse('utkast:ta-over'),
  las: permissionKey.parse('utkast:las'),
  andra: permissionKey.parse('utkast:andra'),
  raknare: permissionKey.parse('start:raknare'),
  rensa: permissionKey.parse('start:rensa'),
} as const;

/** No per-install settings yet. The limits are constants in `src/limits.ts`, changed by a deploy. */
export const START_ENV: EnvVarSpec[] = [];

const surface = manifestOperations(startOperations, {
  permissions: {
    'dialog:starta': 'Start a dialog on the homepage',
    'dialog:svara': 'Answer in a dialog and read it, given its dialog key',
    'dialog:glomma':
      'Forget a dialog for good, given its dialog key: its turns, its draft and its share link are deleted. A claimed draft stays its owner’s; only the key stops working',
    'utkast:redigera': "Change a dialog's draft, given its dialog key",
    'utkast:dela': "Make a read-only share link to a dialog's draft, given its dialog key",
    'utkast:las-delat': 'Read a draft, given its share key. Nothing else',
    'dialog:assistera': {
      description:
        "Write the assistant's side of a dialog and fill in its draft, inside a turn the visitor opened. For the assistant's system principal only",
      holder: 'system',
    },
    'utkast:ta-over': 'Claim the draft of a dialog you hold the key to',
    'utkast:las': 'Read a draft you have claimed',
    'utkast:andra': 'Change a draft you have claimed',
    'start:raknare': 'See the counters: dialogs per day and mode, model cost per day, claimed drafts. Never a conversation or a draft',
    'start:rensa': {
      description: 'Expire and delete dialogs nobody claimed. For the schedules’ system principal only',
      holder: 'system',
    },
  },
});

export const startManifest = moduleManifest.parse({
  id: '@substrat-run/demo-start',
  version: '0.1.0',
  kernelContract: '^0.0.1',
  migrations: { journalDir: './migrations', compatibleFrom: '0.1.0' },
  ...surface,
  ...manifestEntities(startEntities, {}),
  schedules: [
    // The purge a day after a dialog is trashed, derived from `trash.purgeAfterDays`.
    ...purgeSchedulesOf(startOperations, startEntities),
    // Expiry: an unclaimed dialog is trashed 30 days after it started. Due by event (#3540): a new dialog
    // writes when its draft runs out and when its day's counts go, and a run writes the earliest it left,
    // so a scope nobody has talked to is not woken every hour. The cadence is what a host without the
    // scope's alarm runs on.
    { operation: 'start/utga', cadence: { everyMinutes: 60 }, permissions: [START_PERM.rensa], due: 'event' },
  ],
  envSpec: START_ENV,
  entitlementKey: 'start',
});
