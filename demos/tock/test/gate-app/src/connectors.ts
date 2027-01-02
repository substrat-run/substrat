/**
 * Three credentials of one provider, one per way the gate puts a secret in a request (D-91), and the code
 * the platform runs for the connection: the key's trial, and a sweep that makes the calls its binding names.
 */
import { credentialRefHeader } from '@substrat-run/contracts';
import { defineConnectors } from '@substrat-run/vertical-host/connectors';
import { attempt } from './try.js';

const sentTo = { hosts: ['api.declared.example'] };
const ORDERS = 'https://api.declared.example/orders';
const withKey = { 'x-substrat-credential': credentialRefHeader({ provider: 'gate.crm', field: 'apiKey' }) };

/** What an earlier call was handed, kept past its end: it must act for nobody. */
let kept: { scope: string; fetch: (url: string) => Promise<unknown>; land: (input: unknown) => Promise<unknown> } | undefined;
const refused = (call: Promise<unknown>) => call.then(() => 'answered', (e: unknown) => (e instanceof Error ? e.message : String(e)));

export const connectors = defineConnectors({
  'gate.crm': {
    label: 'CRM',
    description: 'A provider only this suite answers for.',
    fields: [
      { key: 'apiKey', label: 'API key', secret: true, sentTo, injectAs: { as: 'bearer' } },
      { key: 'login', label: 'Login', secret: false },
      { key: 'pairSecret', label: 'Secret', secret: true, sentTo, injectAs: { as: 'pair', name: 'x-auth', login: 'login', encoding: 'plain' } },
      { key: 'password', label: 'Password', secret: true, sentTo, injectAs: { as: 'json', member: ['password'], encodings: ['plain'] } },
    ],
    grants: ['gate:land'],
    sessionKey: true,
    probeCandidate: async (secret, io) => {
      const res = await io.fetch(ORDERS, { headers: withKey });
      return { ok: res.status === 200, accountRef: 'a', accountLabel: Object.keys(secret).join() };
    },
    probe: async (ctx) => {
      const res = await ctx.fetch(ORDERS, { headers: withKey });
      return { ok: res.status === 200, accountRef: 'a', accountLabel: Object.keys(ctx.secret).join() };
    },
    // Lands one line per call its binding names, then what is beside `ctx.fetch`, then what an ended call may do.
    sweep: async (ctx) => {
      const lines: string[] = [];
      for (const { url, init } of JSON.parse(String(ctx.scope.options.tries)) as { url: string; init?: RequestInit }[]) {
        lines.push(await attempt(url, init, ctx.fetch as never));
        lines.push(`beside: ${await attempt(url, init)}`);
      }
      if (ctx.scope.options.files) {
        // A file it holds, and one it hands on as it comes in from the provider.
        const answer = (await ctx.fetch(ORDERS)) as unknown as Response;
        const length = Number(ctx.scope.options.files);
        for (const body of [new TextEncoder().encode('held'), { stream: answer.body as never, length }]) {
          const { id } = await ctx.attachments.upload({ entity: { entityType: 'note', entityId: 'n1' }, filename: 'a.txt', contentType: 'text/plain', visibility: 'internal', body });
          lines.push(`file: ${new TextDecoder().decode((await ctx.attachments.open(id))?.body)}`);
        }
      }
      if (kept && ctx.scope.options.afterEnd) {
        const before = kept;
        lines.push(`kept fetch: ${await refused(before.fetch(ORDERS))}`, `kept land: ${await refused(before.land({ line: 'from an ended call' }))}`);
      }
      kept = { scope: ctx.scope.scopeId, fetch: ctx.fetch as never, land: (input) => ctx.land(input) };
      await ctx.state.put('runs', Number((await ctx.state.get('runs')) ?? 0) + 1);
      lines.push(`session key: ${ctx.sessionKey?.length}`, `runs: ${await ctx.state.get('runs')}`);
      await ctx.land({ line: JSON.stringify(lines) });
      return { landed: 1 };
    },
  },
});
