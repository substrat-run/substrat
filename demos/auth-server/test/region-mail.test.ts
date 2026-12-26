import { describe, expect, it } from 'vitest';
import { MockEmailTransport } from '@substrat-run/adapter-email';
import { transportFor } from '../src/email.js';

const message = { from: { email: 'a@example.com' }, to: [{ email: 'b@example.com' }], subject: 's', text: 't' } as never;

describe('mail in a region that offers none (#4648)', () => {
  it('a send is refused in the region’s words, where without the value the mock still accepts', async () => {
    await expect(transportFor({ SUBSTRAT_REGION_UNAVAILABLE: 'ai,files,mail,telemetry' }).send(message)).rejects.toMatchObject({
      code: 'unavailable',
      extensions: { reason: 'region_does_not_offer_mail' },
    });
    expect(transportFor({})).toBeInstanceOf(MockEmailTransport);
    expect(transportFor({ SUBSTRAT_REGION_UNAVAILABLE: 'ai' })).toBeInstanceOf(MockEmailTransport);
  });
});
