/**
 * Start's entity-check claim, in the one place both the test and the trust page read it (#866).
 */
import { declareEntityChecks } from '@substrat-run/contract-tests/conformance';
import { startOperations } from '../src/operations.js';

export const conformance = declareEntityChecks({
  subject: 'start',
  operations: startOperations,
  // Only what the schema REQUIRES beyond the id: the kit asks for nothing it can supply itself.
  inputs: {
    'start/andra-mitt-utkast': { andring: { del: 'arbetssatt', text: 'Ändrat av konformitetssviten' } },
  },
  // All three checks this vertical declares take their id from the input, so the kit drives every
  // one of them. The other entity-scoped operations are keyed by the dialog key a visitor holds,
  // not by a grant, and declare a node key: there is no entity check of theirs to honour here.
  uncovered: {},
});
