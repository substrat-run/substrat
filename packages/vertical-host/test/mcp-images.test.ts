/**
 * #3459: a tool answers with MCP image content for the output fields its operation declares
 * in `mcp.images`, and an image that cannot be sent is refused rather than cut.
 */
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { z, mcpImage, MCP_IMAGE_MAX_BYTES, MCP_REQUEST_IMAGES_MAX_BYTES } from '@substrat-run/contracts';
import { INVOCATION_RECORD_KEY, type InvocationRecord } from '../src/invocation-log.js';
import { mountOperations } from '../src/operations-routes.js';

const output = z.object({ title: z.string(), picture: mcpImage.nullable(), legend: mcpImage.optional() });
const operations = {
  'draw/render': {
    summary: 'Draw a diagram',
    output,
    mcp: { images: ['picture', 'legend'] },
    http: { method: 'GET', path: '/diagram' },
  },
  /** The same answer from an operation that opts into nothing. */
  'draw/raw': { summary: 'The diagram as data', output, http: { method: 'GET', path: '/raw' } },
} as const;

/** `bytes` zero bytes, as the base64 a handler would answer. */
const image = (bytes: number, mimeType = 'image/png') => ({
  data: Buffer.alloc(bytes).toString('base64'),
  mimeType,
});

function harness(result: unknown) {
  const record: InvocationRecord = {};
  const app = new Hono();
  app.use('*', async (c, next) => {
    (c as unknown as { set: (k: string, v: unknown) => void }).set(INVOCATION_RECORD_KEY, record);
    await next();
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mountOperations(app, operations, async () => ({ invoke: async () => result }) as any);
  const post = async (body: unknown) => {
    const res = await app.request('/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return (await res.json()) as any;
  };
  const request = (id: number, name: string, args: unknown = {}) => ({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  const call = async (name: string, args?: unknown) => (await post(request(1, name, args))).result;
  return { app, record, post, request, call };
}

describe('a tool answering with images', () => {
  const answer = { title: 'Flow', picture: image(3), legend: image(4, 'image/webp') };

  it('sends the declared fields as image blocks, in declared order, then the rest as text', async () => {
    const { app, call } = harness(answer);
    expect((await call('draw_render')).content).toEqual([
      { type: 'image', ...answer.picture },
      { type: 'image', ...answer.legend },
      { type: 'text', text: '{"title":"Flow"}' },
    ]);
    // Only the MCP rendering differs: HTTP answers the declared output whole.
    expect(await (await app.request('/api/diagram')).json()).toEqual(answer);
  });

  it('leaves a tool that declares no images answering text alone', async () => {
    const { call } = harness(answer);
    expect(await call('draw_raw')).toEqual({ content: [{ type: 'text', text: JSON.stringify(answer) }] });
  });

  it('sends no block for a null or absent image, and keeps the null in the text', async () => {
    const { call } = harness({ title: 'Empty', picture: null });
    expect(await call('draw_render')).toEqual({
      content: [{ type: 'text', text: '{"title":"Empty","picture":null}' }],
    });
  });

  it('sends only the images `fields` keeps', async () => {
    const { call } = harness(answer);
    expect((await call('draw_render', { fields: ['title', 'legend'] })).content).toEqual([
      { type: 'image', ...answer.legend },
      { type: 'text', text: '{"title":"Flow"}' },
    ]);
  });

  it('accepts an image of exactly the limit', async () => {
    const picture = image(MCP_IMAGE_MAX_BYTES);
    const { call } = harness({ title: 'Big', picture });
    const result = await call('draw_render');
    expect(result.isError).toBeUndefined();
    expect(result.content[0].data).toBe(picture.data);
  });

  it.each([
    ['one byte over the limit', image(MCP_IMAGE_MAX_BYTES + 1), `is ${MCP_IMAGE_MAX_BYTES + 1} bytes, over the limit`],
    ['of a type not allowed', image(3, 'image/svg+xml'), 'has a mimeType that is not one of'],
    ['base64 with a line break', { data: 'AA\nA', mimeType: 'image/png' }, 'is not standard base64'],
    ['not an image object', 'AAAA', 'is not an image'],
  ])('refuses an image that is %s, naming the field and keeping the rest', async (_label, legend, why) => {
    // The first image is fine: one refusal withholds them all rather than sending a part.
    const { call, record } = harness({ title: 'Flow', picture: image(3), legend });
    const result = await call('draw_render');
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      { type: 'text', text: expect.stringContaining(`image "legend" ${why}`) },
      { type: 'text', text: '{"title":"Flow"}' },
    ]);
    expect(record.problemCode).toBe('internal');
  });

  it('holds the calls of one batch to a shared byte limit', async () => {
    const { post, request } = harness({ title: 'Big', picture: image(MCP_IMAGE_MAX_BYTES) });
    const fit = MCP_REQUEST_IMAGES_MAX_BYTES / MCP_IMAGE_MAX_BYTES;
    const replies = await post(Array.from({ length: fit + 1 }, (_, i) => request(i, 'draw_render')));
    expect(replies.map((r: any) => r.result.isError ?? false)).toEqual([...Array(fit).fill(false), true]);
    expect(replies[fit].result.content[0].text).toMatch(/image "picture" would bring .* per request/);
  });
});
