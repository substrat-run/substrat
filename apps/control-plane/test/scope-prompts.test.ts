/**
 * K-58 step 6 (#3374): the drain door. The app is the binding's props, so a script can have its own
 * app's scopes drained and no other's, whatever it sends.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import type { Scope } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import config from '../wrangler.jsonc?raw';
import { pruneAskRefusal } from '../src/prune-ask.js';
import { answerScopePrompt, SCOPE_PROMPT_NO_APP, scopePromptsUploadOptions, type ScopePromptDeps } from '../src/scope-prompts.js';

describe('the drain door (K-58 step 6)', () => {
  const [t, s] = [ulid(), ulid()];
  const app = 'team/todo';
  const rec = { id: s, tenantId: t, vertical: app } as Scope;
  const ask = async (over: Partial<ScopePromptDeps> = {}, body: unknown = {}, path = '/internal/drain-scope') => {
    const drain = vi.fn<ScopePromptDeps['drain']>(async () => Response.json({ drained: 0 }));
    const res = await answerScopePrompt(
      { props: { app }, record: async () => rec, drain, pruneRefusal: () => null, ...over },
      new Request(`https://control-plane${path}`, { method: 'POST', body: JSON.stringify({ tenantId: t, scopeId: s, ...(body as object) }) }),
    );
    return { status: res.status, drain };
  };

  it('drains the app’s own scope from the record it read, without the two asks only the router makes', async () => {
    const { status, drain } = await ask({}, { platformRequests: true, broker: true, exports: true, namedScopeId: ulid() });
    expect(status).toBe(200);
    expect(drain.mock.calls).toEqual([[{ tenantId: t, scopeId: s, platformRequests: true, broker: true }, rec]]);
  });

  it.each<[string, Partial<ScopePromptDeps>, unknown, string | undefined, number]>([
    ['another app’s scope', { record: async () => ({ ...rec, vertical: 'team/notes' }) }, {}, undefined, 403],
    ['a scope of another tenant than the one named', { record: async () => ({ ...rec, tenantId: ulid() as Scope['tenantId'] }) }, {}, undefined, 403],
    ['a scope on no record', { record: async () => undefined }, {}, undefined, 403],
    ['a binding that names no app', { props: {} }, {}, undefined, 503],
    // Every other refusal would be final to a broker, so a failed read must not look like one.
    ['a record that could not be read', { record: async () => Promise.reject(new Error('directory')) }, {}, undefined, 503],
    ['ids that are not ULIDs', {}, { scopeId: 'x' }, undefined, 400],
    ['any other path', {}, {}, '/internal/email/send', 404],
  ])('refuses %s and drains nothing', async (_, over, body, path, status) => {
    const answered = await ask(over, body, path);
    expect(answered.status).toBe(status);
    expect(answered.drain).not.toHaveBeenCalled();
  });

  // K-74: an ask for the outbox prune the setting refuses for every scope reads nothing, so no directory call and no audited read.
  it.each<[string, string | undefined, string | undefined]>([
    ['the setting unset', undefined, undefined],
    ['compare', 'compare:all', undefined],
    ['on that still reads as compare', 'on:all', undefined],
    ['a value refused', 'nonsense', undefined],
  ])('refuses a prune ask under %s before the record is read', async (_, setting, since) => {
    const record = vi.fn<ScopePromptDeps['record']>(async () => rec);
    const answered = await ask({ record, pruneRefusal: () => pruneAskRefusal(setting, since) }, { prune: { versionId: 'v' }, events: false, platformRequests: false });
    expect(answered.status).toBe(200);
    expect(answered.drain).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('answers a refused prune ask `not selected`, and reads the record and drains where the setting can select a scope', async () => {
    expect(pruneAskRefusal('on:all', '2020-01-01')).toBeNull();
    expect(pruneAskRefusal(undefined, undefined)).toBe('not selected');
    const record = vi.fn<ScopePromptDeps['record']>(async () => rec);
    const drain = vi.fn<ScopePromptDeps['drain']>(async () => Response.json({ drained: 0 }));
    const door = (over: Partial<ScopePromptDeps>, extra: object = {}) =>
      answerScopePrompt({ props: { app }, record, drain, pruneRefusal: () => null, ...over }, new Request('https://control-plane/internal/drain-scope', { method: 'POST', body: JSON.stringify({ tenantId: t, scopeId: s, prune: { versionId: 'v' }, events: false, platformRequests: false, ...extra }) }));
    expect(await (await door({ pruneRefusal: () => 'not selected' })).json()).toEqual({ pruneHandOff: { refused: 'not selected' } });
    expect(record).not.toHaveBeenCalled();
    await door({ pruneRefusal: () => pruneAskRefusal('on:all', '2020-01-01') });
    expect(record).toHaveBeenCalledTimes(1);
    expect(drain.mock.calls).toEqual([[{ tenantId: t, scopeId: s, events: false, platformRequests: false }, rec, { versionId: 'v' }]]);
    // An ask that also carries drain work is not refused early, so the work is not lost with the refusal.
    await door({ pruneRefusal: () => 'not selected' }, { events: true });
    expect(drain).toHaveBeenCalledTimes(2);
    expect(record).toHaveBeenCalledTimes(2);
  });

  it('writes one line when a binding names no app: the scope asked for and its app from the directory, and the same refusal whatever that read gave', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const record = vi.fn<ScopePromptDeps['record']>(async () => rec);
    const refused = async (over: Partial<ScopePromptDeps>, body: unknown = {}) => {
      const answered = await ask({ props: undefined, record, ...over }, body);
      expect(answered.status).toBe(503);
      expect(answered.drain).not.toHaveBeenCalled();
    };
    await refused({}, { exports: true });
    await refused({ props: {}, record: async () => undefined });
    await refused({ record: async () => ({ ...rec, tenantId: ulid() as Scope['tenantId'] }) });
    await refused({ record: async () => Promise.reject(new Error('directory')) });
    await refused({}, { tenantId: 'x' });
    // Read once, for the first ask alone: one that names no scope reads nothing.
    expect(record).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
      { message: SCOPE_PROMPT_NO_APP, app, record: 'read', tenantId: t, scopeId: s },
      { message: SCOPE_PROMPT_NO_APP, app: null, record: 'none', tenantId: t, scopeId: s },
      { message: SCOPE_PROMPT_NO_APP, app: null, record: 'none', tenantId: t, scopeId: s },
      { message: SCOPE_PROMPT_NO_APP, app: null, record: 'unreadable', tenantId: t, scopeId: s },
      { message: SCOPE_PROMPT_NO_APP, app: null, record: 'not-asked', tenantId: null, scopeId: s },
    ]);
    // An admitted ask reads the record once, as before.
    await ask({ record });
    expect(record).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('gives scripts the door the config names, the old secret only where it names none (saying so once, with the name), and warns once where neither does', () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(scopePromptsUploadOptions({ SCOPE_PROMPTS_WORKER: ' substrat-control-plane-test ' })).toEqual({ scopePrompts: { service: 'substrat-control-plane-test' } });
    expect(scopePromptsUploadOptions({ SCOPE_PROMPTS_WORKER: 'substrat-control-plane-test', SCOPE_PROMPTS_SERVICE: 'other' })).toEqual({ scopePrompts: { service: 'substrat-control-plane-test' } });
    expect(warned).not.toHaveBeenCalled();
    for (let i = 0; i < 2; i++) expect(scopePromptsUploadOptions({ SCOPE_PROMPTS_SERVICE: 'substrat-control-plane' })).toEqual({ scopePrompts: { service: 'substrat-control-plane' } });
    expect(warned.mock.calls).toEqual([[JSON.stringify({ substrat: 'scope-prompts-door', source: 'SCOPE_PROMPTS_SERVICE', service: 'substrat-control-plane' })]]);
    warned.mockClear();
    for (const value of [undefined, ' ', 'https://cp']) expect(scopePromptsUploadOptions({ SCOPE_PROMPTS_WORKER: value })).toEqual({});
    // The off switch: an empty var binds nothing, even over the old secret.
    expect(scopePromptsUploadOptions({ SCOPE_PROMPTS_WORKER: '', SCOPE_PROMPTS_SERVICE: 'substrat-control-plane' })).toEqual({});
    expect(warned).toHaveBeenCalledTimes(1);
    warned.mockRestore();
  });

  it('is a name in wrangler.jsonc, never a var sharing the old secret\'s name, and TEST states it first', () => {
    // A var and a secret of one name refuse the deploy, and an environment may hold the old secret.
    expect(config).not.toMatch(/"SCOPE_PROMPTS_SERVICE"\s*:/);
    // TEST's line alone: production states its own after the door has answered in TEST.
    expect(config.match(/"SCOPE_PROMPTS_WORKER": "[^"]*"/g)).toEqual(['"SCOPE_PROMPTS_WORKER": "substrat-control-plane-test"']);
    // The env is named `test`, so wrangler deploys it as `<name>-test`.
    expect(config).toMatch(/^\t"name": "substrat-control-plane",$/m);
    // The pool loads the top-level vars, which state none yet.
    expect((env as { SCOPE_PROMPTS_WORKER?: string }).SCOPE_PROMPTS_WORKER).toBeUndefined();
  });
});
