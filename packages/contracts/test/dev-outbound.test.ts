import { describe, expect, it } from 'vitest';
import { devOutboundOf } from '../src/index.js';

describe('devOutboundOf (#3379)', () => {
  it.each([
    ['the list `substrat dev` handed over', '["api.example.com","*.box.example"]', ['api.example.com', '*.box.example']],
    ['a dev script nothing handed a list', undefined, null],
    ['a value that is not JSON', 'api.example.com', null],
    ['a host a push would refuse', '["https://api.example.com/"]', null],
  ])('reads %s', (_what, raw, expected) => {
    expect(devOutboundOf(raw)).toEqual(expected);
  });
});
