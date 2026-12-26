import { describe, expect, it } from 'vitest';
import type { AppEnvironmentView } from '@substrat-run/contracts';
import { confirmDeleteData, deleteDataLines, type DeleteDataIo } from '../src/environment-rm.js';

const staging = { name: 'staging', production: false, url: 'https://x--staging.example.test', serving: { ref: 'app-staging' }, earlierMajors: [{ ref: 'app-staging-v1' }] } as unknown as AppEnvironmentView;
const prod = { name: 'production', production: true } as unknown as AppEnvironmentView;

/** A fake terminal and plane: what was printed and asked, and the answers given. */
const io = (over: Partial<DeleteDataIo> & { answer?: string | undefined } = {}) => {
  const printed: string[] = [];
  const asked: string[] = [];
  const out: DeleteDataIo = {
    list: async () => [prod, staging],
    print: (l) => printed.push(l),
    ask: async (q) => (asked.push(q), 'answer' in over ? over.answer : 'staging'),
    isTerminal: true,
    ...over,
  };
  return { out, printed, asked };
};
const run = (name: string, yes: boolean, i: ReturnType<typeof io>) => confirmDeleteData({ slug: 'acme-app', name, yes }, i.out);

describe('environment rm --delete-data: no delete is reachable without the list and the answer', () => {
  it('lists what goes, then asks for the name, and goes only on the name', async () => {
    const i = io();
    expect(await run('staging', false, i)).toEqual({ go: true });
    const text = i.printed.join('\n');
    for (const part of ["environment 'staging' of acme-app", 'no copy is taken', 'app-staging', 'unless something else holds it', '1 script it left', 'Production is not touched']) expect(text).toContain(part);
    expect(i.asked).toHaveLength(1);
  });

  it('--yes skips the question, never the list', async () => {
    const i = io({ isTerminal: false });
    expect(await run('staging', true, i)).toEqual({ go: true });
    expect([i.printed.length > 0, i.asked]).toEqual([true, []]);
  });

  it.each([
    ['a list that cannot be read', io({ list: async () => { throw new Error('down'); } }), /could not read the environments/],
    ['a name that is not an environment', io(), /not an environment of acme-app/],
    ['production', io(), /not an environment of acme-app/],
    ['no terminal and no --yes', io({ isTerminal: false }), /type its name at a terminal/],
    ['a wrong name', io({ answer: 'stagin' }), /nothing was deleted/],
    ['the end of input', io({ answer: undefined }), /nothing was deleted/],
  ])('refuses with %s, and says nothing was deleted', async (what, i, words) => {
    const name = what === 'a name that is not an environment' ? 'nope' : what === 'production' ? 'production' : 'staging';
    const r = await run(name, false, i);
    expect(r).toMatchObject({ go: false, message: expect.stringMatching(words) });
    expect(JSON.stringify(r)).toContain('nothing was deleted');
  });

  it('names a script left for a newer major in the singular and plural', () => {
    expect(deleteDataLines('a', { ...staging, earlierMajors: [{ ref: 'x' }, { ref: 'y' }] } as unknown as AppEnvironmentView).join('\n')).toContain('2 scripts it left');
  });
});
