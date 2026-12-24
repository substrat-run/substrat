import { readAssistantStreamEvent } from '@substrat-run/contracts/assistant-stream';
import { QUERY_RAN_KIND, historyFor, lookLabel, readName } from '@substrat-run/contracts/assistant-turn';
import type { AssistantEvent, AssistantHistoryEntry, AssistantLabels, AssistantSource } from '@substrat-run/elements';
import { writtenAtLabel } from './explanations';

/**
 * Ask in the ⌘K overlay (#2283): the dashboard's route as the source `<sub-assistant>` reads.
 * Pure, so what the reader is told (which reads the answer came from, whether the budget ran
 * out, what went wrong) is asserted without drawing anything.
 *
 * Events are read with `readAssistantStreamEvent`, the protocol's forward-compatible reader: an
 * event this page does not know is skipped, not a crash, so a newer dashboard worker can add
 * one without breaking an older page.
 */

/** What the overlay calls to ask: the dashboard's `dashboard/ask` route, or the preview's stand-in. */
export type AskFn = (input: { messages: AssistantHistoryEntry[] }) => Promise<{ events: Array<Record<string, unknown>> }>;

/**
 * A read as a line in the reader's words, since a tool's name and output are the dashboard's to
 * say. A tool's input says nothing until it has answered, so it is not drawn at all.
 */
function inWords(event: AssistantEvent): AssistantEvent | null {
  if (event.t === 'tool-input') return null;
  if (event.t === 'tool-output') return { t: 'host-event', kind: 'read', text: lookLabel(event.tool, event.output) };
  if (event.t === 'tool-error') return { t: 'host-event', kind: 'read', text: `Could not read ${readName(event.tool)}` };
  return event;
}

/**
 * The "query it ran" of one answer (#1749): the line of totals and the numbered reads. The route
 * sends it only to people it is for, so a page holding one has been given it, not chosen to.
 */
export interface QueryRan {
  total: string;
  reads: string[];
}

/** The block, if the event is one and carries what a page can draw. */
function queryRanOf(event: AssistantEvent): QueryRan | null {
  if (event.t !== 'host-event' || event.kind !== QUERY_RAN_KIND) return null;
  const reads = (event.data as { reads?: unknown } | undefined)?.reads;
  return Array.isArray(reads) && reads.every((r) => typeof r === 'string') ? { total: event.text, reads: reads as string[] } : null;
}

/**
 * The route, one question at a time: a whole-body POST, played into the element as events. The
 * "query it ran" is not an event the element draws, so it goes to `onQuery` instead, once per answer.
 */
export function askSource(ask: AskFn, onQuery?: (query: QueryRan) => void): AssistantSource {
  return {
    async *send({ text, history }) {
      const { events } = await ask({ messages: historyFor(history, text) });
      for (const raw of events) {
        const read = readAssistantStreamEvent(raw);
        if (read.known && read.event.t === 'host-event' && read.event.kind === QUERY_RAN_KIND) {
          const query = queryRanOf(read.event);
          if (query) onQuery?.(query);
          continue;
        }
        const event = read.known ? inWords(read.event) : null;
        if (event) yield event;
      }
    },
  };
}

/** What Ask says that the element would say differently. */
export const ASK_LABELS: Partial<AssistantLabels> = {
  conversation: 'Ask',
  working: 'Reading…',
  budgetOut: 'You have used today’s AI answers; they reset at midnight UTC.',
  budgetLast: 'That was today’s last AI answer.',
  provenance: (p) => {
    const reads = p.sources ?? 0;
    return `Answered ${writtenAtLabel(p.producedAt)} from ${reads} ${reads === 1 ? 'read' : 'reads'}${p.model ? ` · model ${p.model.split('/').pop()}` : ''}`;
  },
};

/** The preview's assistant (DEV_MOCK): two reads and an answer, after a moment, and nothing leaves the page. */
export function mockAsk(): AskFn {
  return async ({ messages }) => {
    await new Promise((r) => setTimeout(r, 700));
    const question = messages[messages.length - 1]!.text;
    const at = new Date().toISOString();
    const events: Array<Record<string, unknown>> = [
      { t: 'user-message', text: question },
      { t: 'turn-start', v: 1 },
      { t: 'step-start', step: 'look-1' },
      { t: 'tool-input', callId: 'c1', tool: 'list_findings', input: { status: 'open' } },
      { t: 'tool-output', callId: 'c1', tool: 'list_findings', output: { available: true, entries: [{}, {}], nextCursor: null, cut: false } },
      { t: 'step-end', step: 'look-1' },
      { t: 'text-start', pid: 'answer' },
      {
        t: 'text-delta',
        pid: 'answer',
        delta: 'Two findings are open. The critical one is a conflict on helpdesk/assign-ticket, which began 41 seconds after v14 went live, so that deploy is the likely cause; it is on your app’s side.',
      },
      { t: 'text-end', pid: 'answer' },
      { t: 'data-provenance', producedAt: at, model: 'cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast', sources: 1 },
      { t: 'turn-finish', reason: 'done' },
    ];
    return { events: events.map((e, i) => ({ ...e, id: i + 1 })) };
  };
}
