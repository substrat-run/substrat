/**
 * Notes' declarative surface — assembled from `spec/model.ts`, not written.
 */
import {
  listsDeclaredBy,
  offersDeclaredBy,
  manifestEntities,
  manifestOperations,
  moduleManifest,
  peersDeclaredBy,
  permissionKey,
  usesDeclaredBy,
} from '@substrat-run/contracts';
import { notesContracts, notesEntities, notesOperations } from '../spec/model.js';

export const NOTES_PERM = {
  noteRead: permissionKey.parse('note:read'),
  noteWrite: permissionKey.parse('note:write'),
  itemNoteRead: permissionKey.parse('item-note:read'),
  itemNoteWrite: permissionKey.parse('item-note:write'),
  todoPeerAdmit: permissionKey.parse('todo-peer:admit'),
} as const;

const surface = manifestOperations(notesOperations, {
  permissions: {
    'note:read': 'Read the notes in this workspace',
    'note:write': 'Write a note',
    'item-note:read': 'Read the notes on Todo items, once Todo has vouched for the list',
    'item-note:write': 'Write a note on a Todo item, once Todo has vouched for it',
    'todo-peer:admit': {
      description: "Todo's seat here as a peer, which its peer switch takes away; no operation checks it",
      holder: 'system',
    },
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
  // Todo may call here AS the person signed in to it, on a peer call (#3161): the notepad's keys,
  // and reading item notes. A delegated call does not pass the door that asks Todo to vouch, so the
  // item-note read trusts Todo's own check instead, which is the same authority the vouch asks; Todo
  // reads a list's notes only after the person's own read of that list succeeds there. Writing an
  // item note stays out: it would record the person as author on whatever list id the caller named,
  // with nobody asked (`spec/model.ts`).
  delegations: [
    { actor: 'todo', permissions: [NOTES_PERM.noteRead, NOTES_PERM.noteWrite, NOTES_PERM.itemNoteRead], channels: ['peer'] },
  ],
  // ...and only while Todo is a peer here, switched on: such a call also passes Todo's peer
  // admission, so the operator's peer switch stops it. Allowlisted for nothing: Todo calls here
  // only for a person, never as itself.
  ...peersDeclaredBy(notesOperations, { todo: { operations: [], permissions: [NOTES_PERM.todoPeerAdmit] } }),
  // D-89 Q3: the contracts it uses from the app it is bound to, as the app and without personal
  // data, read off the model so PERMISSIONS.md shows whom each use acts as.
  ...usesDeclaredBy(notesContracts),
  // D-89 part C: the contract it offers, the notepad. The install a tenant binds here for it (Todo's,
  // whose use is as the person) reads and writes with its keys only for the person signed in there.
  ...offersDeclaredBy(notesOperations, notesContracts),
  entitlementKey: 'notes',
});
