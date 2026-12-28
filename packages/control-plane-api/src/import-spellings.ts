/** How many imports the warning names before it counts the rest. */
const NAMED = 5;

/**
 * D-89 (row 14): the warning a push is answered with while the version still imports another app's
 * event by naming that app (`consumes[].from`, the registry's `imports`), the declaration a contract
 * use replaces: the sending app offers the event as a member of a contract, and the receiving module
 * names the contract and the member in `events.uses` (#4554), delivered to whichever install the
 * tenant binds. Null when the version imports nothing.
 *
 * Only the receiving half is warned about. The sending half is not replaced: an offered event member
 * must still be one the module exports, since the export carries its schema and read key.
 *
 * The old spelling keeps working; a later release refuses it once no running version writes one
 * (D-89 Q5), which is what this warning starts.
 */
export function importSpellingWarning(
  imports: readonly { readonly from: string; readonly type: string }[] | undefined,
): string | null {
  if (!imports?.length) return null;
  const named = imports.slice(0, NAMED).map((i) => `'${i.type}' from '${i.from}'`).join(', ');
  const more = imports.length > NAMED ? ` and ${imports.length - NAMED} more` : '';
  return (
    `this version imports ${imports.length === 1 ? 'an event' : `${imports.length} events`} by naming the app that sends ` +
    `${imports.length === 1 ? 'it' : 'them'} (\`consumes[].from\`): ${named}${more}. That is a spelling the one dependency ` +
    `replaces (D-89): receive an event through a contract its sender offers with the event as a member, written ` +
    `\`events.uses: [{ use: '<contract>', event: '<member>' }]\` in the module, with the contract's use in spec/model.ts. ` +
    `The old spelling keeps working; a later release refuses it once no running version writes one.`
  );
}
