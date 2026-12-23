/**
 * Notes' declarative surface — assembled from `spec/model.ts`, not written.
 */
import {
  listsDeclaredBy,
  offersDeclaredBy,
  manifestEntities,
  manifestOperations,
  moduleManifest,
  permissionKey,
  usesDeclaredBy,
} from '@substrat-run/contracts';
import { notesContracts, notesEntities, notesOperations } from '../spec/model.js';

export const NOTES_PERM = {
  noteRead: permissionKey.parse('note:read'),
  noteWrite: permissionKey.parse('note:write'),
  itemNoteRead: permissionKey.parse('item-note:read'),
  itemNoteWrite: permissionKey.parse('item-note:write'),
} as const;

const surface = manifestOperations(notesOperations, {
  permissions: {
    'note:read': 'Read the notes in this workspace',
    'note:write': 'Write a note',
    'item-note:read': 'Read the notes on Todo items, once Todo has vouched for the list',
    'item-note:write': 'Write a note on a Todo item, once Todo has vouched for it',
  },
});

export const notesManifest = moduleManifest.parse({
  id: '@substrat-run/demo-notes',
  version: '0.1.0',
  kernelContract: '^0.0.1',
  migrations: { journalDir: './migrations', compatibleFrom: '0.1.0' },
  ...surface,
  ...manifestEntities(notesEntities, {}),
  lists: listsDeclaredBy(notesOperations, notesEntities),
  // D-89 Q3: the contracts it uses from the app it is bound to, as the app and without personal
  // data, read off the model so PERMISSIONS.md shows whom each use acts as.
  ...usesDeclaredBy(notesContracts),
  // D-89 part C: the contract it offers, the notepad. The install a tenant binds here for it (Todo's,
  // whose use is as the person) reads and writes with its keys only for the person signed in there,
  // and is switched off here under the name its binding recorded. Nothing here names Todo: the
  // `delegations` and `peers` entries that did are replaced by this offer and that binding.
  ...offersDeclaredBy(notesOperations, notesContracts),
  entitlementKey: 'notes',
});
