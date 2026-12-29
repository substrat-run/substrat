import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findDroppedInfo } from './alarm-info.mjs';

const lines = (src) => findDroppedInfo(src).map((f) => f.line);

test('refuses an override that calls super.alarm without the info', () => {
  const src = [
    'class Kick extends Coalescer {',
    '  override async alarm(): Promise<void> {',
    '    if (await this.stale()) return super.alarm?.();',
    '    await super.alarm?.();',
    '  }',
    '}',
  ].join('\n');
  assert.deepEqual(lines(src), [2]);
});

test('refuses one that takes the info and drops it, and a forwarder that drops it', () => {
  const src = [
    'class A extends B {',
    '  async alarm(info?: AlarmInvocationInfo): Promise<void> { await super.alarm(); }',
    '}',
    'class F extends DurableObject {',
    '  async alarm(): Promise<void> {',
    "    await this.#call('alarm', []);",
    '  }',
    '}',
  ].join('\n');
  assert.deepEqual(lines(src), [2, 5]);
});

test('accepts a forward that passes the info, an alarm of its own, and a reasoned exception', () => {
  const src = [
    'class A extends B {',
    '  override async alarm(info?: AlarmInvocationInfo): Promise<void> {',
    '    if (x) { return super.alarm?.(info); }',
    '    await super.alarm?.(info);',
    '  }',
    '}',
    'class F { async alarm(info?: AlarmInvocationInfo) { await this.#call(\'alarm\', [info]); } }',
    'class Own extends DurableObject { async alarm(): Promise<void> { await this.sweep(); } }',
    'class T extends F {',
    '  // alarm-info-allow: the suite drives the forwarded alarm itself',
    '  override async alarm(): Promise<void> { await super.alarm(); }',
    '}',
  ].join('\n');
  assert.deepEqual(lines(src), []);
});

test('judges the private #alarm a handler hands its body to, with a reasoned exception read above the call', () => {
  const src = [
    'class S extends DurableObject {',
    '  async alarm(info?: AlarmInvocationInfo) { await runAlarm(this.ctx.storage, info, () => this.#alarm(info)); }',
    '  async #alarm(info?: AlarmInvocationInfo): Promise<void> {',
    "    await this.#facet().supervisedCall('alarm', []);",
    '  }',
    '}',
    'class T extends DurableObject {',
    '  async #alarm(info?: AlarmInvocationInfo): Promise<void> {',
    '    // alarm-info-allow: the facet never sets an alarm; this object sets it, inside its own runAlarm(info).',
    "    await this.#facet().supervisedCall('alarm', []);",
    '  }',
    '}',
  ].join('\n');
  assert.deepEqual(lines(src), [3]);
});
