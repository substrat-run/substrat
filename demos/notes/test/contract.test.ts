/**
 * The first pair of app-contracts §11 step 3: Notes uses the person contract, Todo offers it. An
 * install binds the one to the other only when every member Notes uses is offered with a fitting
 * shape, compared as install and push compare it (`contractOperationFits`). A narrowed Todo
 * operation, or a Notes use relying on a field Todo does not send, goes red here, in the PR that
 * makes it, rather than at the next install.
 */
import { describe, expect, it } from 'vitest';
import { contractOperationFits } from '@substrat-run/contracts';
import { todoContracts } from '@substrat-run/demo-todo/spec/model.js';
import { notesContracts } from '../spec/model.js';

describe('Notes uses the person contract Todo offers (app contracts)', () => {
  it('every operation Notes uses is offered by Todo, and fits', () => {
    expect(notesContracts.plugin).toBe(true);
    const uses = Object.entries(notesContracts.uses ?? {});
    expect(uses.length).toBeGreaterThan(0);
    for (const [contract, use] of uses) {
      const offer = todoContracts.offers?.[contract];
      expect(offer, `Todo offers ${contract}`).toBeDefined();
      for (const [member, shape] of Object.entries(use.operations ?? {})) {
        const served = offer?.operations?.[member];
        expect(served, `Todo serves ${contract} ${member}`).toBeDefined();
        expect(contractOperationFits(shape, served!)).toEqual([]);
      }
    }
  });
});
