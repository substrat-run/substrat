import { describe, expect, it } from 'vitest';
import type { Scope, Tenant, Vertical } from '@substrat-run/contracts';
import { answeredTurn, endedTurn, type AskStep } from '@substrat-run/contracts/assistant-turn';
import { AssistantModel, answerOf, type AssistantTurn } from '@substrat-run/elements/assistant-model';
import { askSource, placesOf, targetOf, type AssistantPlaces } from '../src/lib/assistant';

/** The route's events, played into the model the palette draws: what the reader is told, and where it leads. */
const ACME = '01JZ00000000000000000ACME0';
const places: AssistantPlaces = {
  tenants: [{ id: ACME, slug: 'acme', name: 'Acme Industries' }, { id: '01JZ00000000000000000NRDN0', slug: 'nordan', name: 'Nordan' }] as unknown as Tenant[],
  scopes: [{ id: '01JZ00000000000000000SC0P0', tenantId: ACME, slug: 'desk', name: 'Desk' }] as unknown as Scope[],
  apps: [{ slug: 'acme/desk', name: 'Help desk' }] as unknown as Vertical[],
  origin: 'https://console.test',
  search: '?actor=A',
};

const step = (tool: string, output: unknown, input: unknown = {}): AskStep => ({ text: '', toolCalls: [{ callId: tool, tool, input }], toolResults: [{ callId: tool, tool, output }] });

async function ask(events: unknown[]): Promise<AssistantTurn> {
  const model = new AssistantModel({ source: askSource(async () => ({ events }), () => places) });
  const ended = new Promise<AssistantTurn>((resolve) => model.subscribe((s) => s.turns[0] && s.turns[0].status !== 'running' && resolve(s.turns[0])));
  model.send('Why?');
  return ended;
}
const answered = (steps: AskStep[], text: string) => ask(answeredTurn({ question: 'Why?', steps, text, producedAt: '2026-12-19T09:00:00.000Z', model: 'test/model', budgetExhausted: false }));
const notes = (turn: AssistantTurn) => turn.parts.flatMap((p) => (p.kind === 'note' ? [p.text] : []));

describe('the console’s assistant', () => {
  it('says what was read and what was not, beside the answer', async () => {
    const turn = await answered(
      [step('list_tenants', { entries: [{ id: ACME }], truncated: true }), step('list_findings', { refused: 'this read is not open to you' }), step('list_issues', { error: 'this read failed' })],
      'Acme is suspended.',
    );
    expect(answerOf(turn)).toBe('Acme is suspended.');
    expect(notes(turn)).toEqual(['Read tenants (1+)', 'Could not read findings: not open to you', 'Could not read issues: this read failed']);
    expect(turn.provenance).toMatchObject({ model: 'test/model', sources: 1 });
  });

  it('links the records an answer names, then the pages it was read from, each to its own view', async () => {
    const turn = await answered(
      [step('list_scopes', { entries: [{ id: places.scopes[0]!.id, tenantId: ACME, vertical: 'acme/desk' }] }), step('list_issues', { entries: [] }), step('fleet_migrations', { total: 1 })],
      'The help desk at Acme Industries has not migrated.',
    );
    expect(turn.citations.map((c) => [c.title, c.detail, targetOf(c.ref), c.url])).toEqual([
      ['Acme Industries', 'tenant', { view: 'tenants', detail: ACME }, `https://console.test/tenants/${ACME}?actor=A`],
      ['acme/desk', 'scope', { view: 'scopes', detail: places.scopes[0]!.id }, `https://console.test/scopes/${places.scopes[0]!.id}?actor=A`],
      ['Help desk', 'app', { view: 'verticals', detail: 'acme/desk' }, 'https://console.test/verticals/acme/desk?actor=A'],
      ['Scopes', 'page', { view: 'scopes' }, 'https://console.test/scopes?actor=A'],
      // Neither has an address, so it opens here only.
      ['Issues', 'page', { view: 'issues' }, null],
      ['Apps › Migrations', 'page', { view: 'verticals', tab: 'migrations' }, null],
    ]);
  });

  it('links nothing a read did not return, and no page whose read failed', () => {
    const look = (tool: string, output: unknown) => ({ tool, input: {}, output });
    // Nordan is in the answer and not in what was read; Acme was read and only part of a word names it.
    expect(placesOf([look('list_failures', { error: 'no' }), look('list_findings', { entries: [{ tenantId: ACME }] })], 'Nordan shows acmetrics.', places)).toEqual([]);
  });

  it('leads to the list, never to an id the directory does not hold', () => {
    const look = (tool: string, input: Record<string, unknown>) => ({ tool, input, output: {} });
    const looks = [look('list_vertical_versions', { slug: 'made/up' }), look('get_scope', { scopeId: 'call +1 555' }), look('get_tenant', { tenantId: ACME })];
    expect(placesOf(looks, 'Nothing there.', places).map((p) => [p.title, p.target])).toEqual([
      ['Apps', { view: 'verticals' }],
      ['Scopes', { view: 'scopes' }],
      ['Acme Industries', { view: 'tenants', detail: ACME }],
    ]);
  });

  it('draws no link the server sent', async () => {
    const turn = await ask([
      { t: 'turn-start', v: 1, id: 1 },
      { t: 'source', sid: 'x', title: 'Open', url: 'https://evil.test/', id: 2 },
      { t: 'turn-finish', reason: 'done', id: 3 },
    ]);
    expect(turn).toMatchObject({ status: 'done', citations: [] });
  });

  it('shows a turn that failed, and a day’s questions used up, as neither being an answer', async () => {
    expect(await ask(endedTurn('Why?', { error: { code: 'timeout', message: 'The assistant ran out of time.' } }))).toMatchObject({ status: 'failed', failure: { message: 'The assistant ran out of time.' }, citations: [] });
    expect(await ask(endedTurn('Why?', { budget: true }))).toMatchObject({ status: 'budget', parts: [] });
  });
});
