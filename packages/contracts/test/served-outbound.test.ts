import { describe, expect, it } from 'vitest';
import { EGRESS_GATE_BINDING, SERVED_OUTBOUND_BINDING, egressGateBindingProps, servedOutboundOfBinding, servedOutboundText } from '../src/index.js';

/**
 * The served version's outbound hosts as a platform binding (#3476 M2). The writer reads a version's
 * VALIDATED manifest; the reader reads what the writer wrote. Invalid or unavailable data gets no
 * binding, never a partial list, and no binding reads as `absent`, so a gate can refuse it rather
 * than run unenforced.
 */
describe('the served outbound binding (#3476 M2)', () => {
  it('is in the platform namespace a vertical cannot declare', () => {
    expect(SERVED_OUTBOUND_BINDING).toBe('SUBSTRAT_OUTBOUND_HOSTS');
  });

  it.each([
    ['a declared list', { outbound: ['api.example.com', '*.crm.example'] }, '["api.example.com","*.crm.example"]', { kind: 'hosts', hosts: ['api.example.com', '*.crm.example'] }],
    ['a version declaring no hosts', { outbound: [] }, '[]', { kind: 'hosts', hosts: [] }],
    ['a manifest without the declaration', { entry: 'worker.js', outbound: undefined }, 'null', { kind: 'legacy' }],
    ['a field that is not a list', { outbound: 'api.example.com' }, undefined, { kind: 'absent' }],
    ['a null field, which no push writes', { outbound: null }, undefined, { kind: 'absent' }],
    ['a list with one entry that is not a string: nothing, never the rest', { outbound: ['api.example.com', 7] }, undefined, { kind: 'absent' }],
    ['a host a push would refuse', { outbound: ['https://api.example.com/'] }, undefined, { kind: 'absent' }],
    ['no manifest', null, undefined, { kind: 'absent' }],
  ])('%s: written as the uploader writes it, and read back', (_what, manifest, text, read) => {
    expect(servedOutboundText(manifest)).toBe(text);
    expect(servedOutboundOfBinding(text)).toEqual(read);
  });

  it.each([
    ['not JSON', 'api.example.com'],
    ['a host the grammar refuses', '["API.example.com/x"]'],
    ['an object', '{"hosts":[]}'],
    ['not a string', ['api.example.com']],
  ])('reads a value the uploader never writes as invalid: %s', (_what, raw) => {
    expect(servedOutboundOfBinding(raw)).toEqual({ kind: 'invalid' });
  });

  it.each([
    ['declared hosts', '["api.example.com"]', { app: 'acme/shop', version: '01V', hosts: ['api.example.com'] }],
    ['no hosts declared', '[]', { app: 'acme/shop', version: '01V', hosts: [] }],
    ['a version from before the declaration', 'null', { app: 'acme/shop', version: '01V', hosts: null }],
    ['no carrier', undefined, null],
    ['a carrier the uploader never writes', '{"hosts":[]}', null],
  ])('gives the egress gate its props from the carrier, or none: %s', (_what, raw, props) => {
    expect(EGRESS_GATE_BINDING).toBe('SUBSTRAT_EGRESS_GATE');
    expect(egressGateBindingProps('acme/shop', '01V', raw)).toEqual(props);
  });
});
