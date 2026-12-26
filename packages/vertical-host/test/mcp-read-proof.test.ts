/**
 * #4315 §4.2: a read proof for a file at a customer's storage never reaches an agent's context. A
 * delegated call mints none; a person's OWN token used by an agent through the MCP surface reaches
 * the scope as the person, so the MCP mount withholds an answer that carries one.
 */
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { z } from '@substrat-run/contracts';
import { mountOperations } from '../src/operations-routes.js';

const operations = {
  'files/open': {
    summary: 'Open a file',
    output: z.object({ name: z.string(), proof: z.string() }),
    http: { method: 'POST', path: '/files/open' },
  },
} as const;

const proof = `sbsr_${'A'.repeat(43)}`;
const uploadProof = `sbsu_${'B'.repeat(43)}`;

function harness(result: unknown) {
  const app = new Hono();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mountOperations(app, operations, async () => ({ invoke: async () => result }) as any);
  const call = async () => {
    const res = await app.request('/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'files_open', arguments: {} } }),
    });
    return ((await res.json()) as { result: { content: { text: string }[]; isError?: boolean } }).result;
  };
  return { app, call };
}

describe('a tool whose answer carries a read proof', () => {
  it('is withheld whole from the agent, while the app’s own HTTP route still answers it', async () => {
    const { app, call } = harness({ name: 'report.pdf', proof });
    const answer = await call();
    expect(answer.isError).toBe(true);
    expect(JSON.stringify(answer)).not.toContain(proof);
    expect(JSON.stringify(answer)).not.toContain('report.pdf');
    expect(answer.content[0]!.text).toContain('mcp: false');
    expect(await (await app.request('/api/files/open', { method: 'POST' })).json()).toEqual({ name: 'report.pdf', proof });
  });

  it('withholds an upload proof the same way, whichever step it is for', async () => {
    const { app, call } = harness({ name: 'clip.mov', proof: uploadProof });
    const answer = await call();
    expect(answer.isError).toBe(true);
    expect(JSON.stringify(answer)).not.toContain(uploadProof);
    expect(JSON.stringify(answer)).not.toContain('clip.mov');
    expect(answer.content[0]!.text).toContain('mcp: false');
    expect(await (await app.request('/api/files/open', { method: 'POST' })).json()).toEqual({ name: 'clip.mov', proof: uploadProof });
  });

  it('answers a value that only resembles one, too short to be a proof', async () => {
    const { call } = harness({ name: 'sbsr_notes.txt', proof: 'sbsr_short' });
    expect(await call()).toEqual({ content: [{ type: 'text', text: '{"name":"sbsr_notes.txt","proof":"sbsr_short"}' }] });
  });
});
