/** A subject erasure in this engine's own table (K-46): the hash of the address goes, that somebody joined stays. */
import { dataSubjectId, orgId, platformActorId } from '@substrat-run/contracts';
import { engineHarness } from '@substrat-run/engine-test-kit';
import { ulid } from '@substrat-run/kernel';
import { expect, it } from 'vitest';
import { INVITES_PERM as PERM, acceptInvite, invitesModule, sendInvite } from '../src/index.js';

it('blanks the hash on the invitation the person accepted, and an open one can still be accepted', async () => {
  const h = await engineHarness({ modules: [invitesModule] });
  try {
    const all = Object.values(PERM);
    const org = orgId.parse(ulid());
    const send = (identifier: string) => h.run((ctx) => sendInvite(ctx, { orgId: org, identifier, roleKey: 'm' }), all);
    const accept = (invitationId: string, identifier: string) =>
      h.run(async (ctx) => {
        await acceptInvite(ctx, { invitationId, identifier });
        return ctx.principal as string;
      }, all);
    const read = () => h.run((ctx) => ctx.sql.query<{ identifier_hash: string }>('SELECT * FROM invites_invitation ORDER BY rowid'), all);

    const [ada, bo, open] = [await send('ada@example.com'), await send('bo@example.com'), await send('cy@example.com')];
    const who = await accept(ada.id, 'ada@example.com');
    await accept(bo.id, 'bo@example.com');
    const before = await read();
    await h.host.admin.shredSubject(platformActorId.parse(ulid()), h.tenant, h.scope, dataSubjectId.parse(who));
    expect(await read()).toEqual([{ ...before[0], identifier_hash: '' }, before[1], before[2]]);
    await accept(open.id, 'cy@example.com');
  } finally {
    await h.close();
  }
});
