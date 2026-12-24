/**
 * The reserved event types (#1864) and the two checks that read them: `ctx.emit` refuses a
 * member from module code, and the kernel's writer refuses a NON-member — so a kernel event
 * added without joining the set fails the first contract test that drives it.
 */
import { describe, expect, it } from 'vitest';
import {
  ATTACHMENT_ADDED,
  ATTACHMENT_REMOVED,
  ATTACHMENT_DOWNLOAD_LINK_MINTED,
  ATTACHMENT_DOWNLOAD_LINK_REVOKED,
  ATTACHMENT_UPLOAD_LINK_MINTED,
  ATTACHMENT_UPLOAD_LINK_REDEEMED,
  ATTACHMENT_UPLOAD_LINK_REVOKED,
} from '../src/attachments.js';
import { CAPABILITY_BECOME_MINTED, CAPABILITY_BIND_MINTED, CAPABILITY_EXERCISED, CAPABILITY_MINTED, CAPABILITY_REVOKED } from '../src/capability.js';
import { CONNECTION_CREDENTIAL_REFUSED, CONNECTION_CREDENTIAL_STORED, CONNECT_LINK_SEND_REFUSED, CONNECT_LINK_SENT } from '../src/connect-intent.js';
import { EMAIL_DEAD_LETTERED, EMAIL_REFUSED, EMAIL_SENT } from '../src/email-intent.js';
import { errorCodeOf } from '../src/errors.js';
import { JOB_PASS_ENDED, JOB_RUN_ENDED, JOB_STEP_RECORDED } from '../src/job-run.js';
import {
  CONNECTION_BINDING_APPLIED,
  CONNECTION_BINDING_REFUSED,
  CONNECTION_REVOKED,
  CONNECTION_REVOKE_REFUSED,
  CONNECT_LINK_REVOKED,
  CONNECT_LINK_REVOKE_REFUSED,
  MAIL_IN_ADDRESS_APPLIED,
  MAIL_IN_ADDRESS_REFUSED,
} from '../src/relay-intents.js';
import { PEER_CALL_DONE, PEER_CALL_REFUSED } from '../src/peer-call-outcome.js';
import {
  KERNEL_AUTHORED_EVENT_TYPES,
  assertKernelAuthoredType,
  assertModuleEmittableType,
  isKernelAuthoredEventType,
} from '../src/kernel-events.js';
import {
  ENTITY_GRANTS_RETIRED,
  ENTITY_GRANTS_TOPPED_UP,
  ENTITY_HOLDER_BOUND,
  ENTITY_HOLDER_UNBOUND,
  ENTITY_LINKED,
  ENTITY_RELINKED,
  MEMBERSHIP_ROLES_CHANGED,
} from '../src/permission.js';
import { ENTITY_ARCHIVED, ENTITY_RESTORED, ENTITY_TRASHED, ENTITY_UNARCHIVED } from '../src/entity-state.js';

const codeOf = (fn: () => void): string | undefined => {
  try {
    fn();
  } catch (err) {
    return errorCodeOf(err);
  }
  return undefined;
};

describe('kernel-authored event types (#1864)', () => {
  it('is exactly the thirty-eight types the kernel writes', () => {
    expect([...KERNEL_AUTHORED_EVENT_TYPES].sort()).toEqual(
      [
        ATTACHMENT_ADDED,
        ATTACHMENT_REMOVED,
        // Download links (#3139): minted, revoked. A read spends nothing, so nothing is written for one.
        ATTACHMENT_DOWNLOAD_LINK_MINTED,
        ATTACHMENT_DOWNLOAD_LINK_REVOKED,
        // Upload links: minted, redeemed with the attachment they caused, revoked.
        ATTACHMENT_UPLOAD_LINK_MINTED,
        ATTACHMENT_UPLOAD_LINK_REDEEMED,
        ATTACHMENT_UPLOAD_LINK_REVOKED,
        CAPABILITY_EXERCISED,
        CAPABILITY_MINTED,
        CAPABILITY_REVOKED,
        ENTITY_LINKED,
        ENTITY_RELINKED,
        // #119: an archive or trash move is the kernel's record, never module code's.
        ENTITY_ARCHIVED,
        ENTITY_UNARCHIVED,
        ENTITY_TRASHED,
        ENTITY_RESTORED,
        // #2071: a declared shape's top-up is the kernel's record of a grant nobody's operation made.
        ENTITY_GRANTS_TOPPED_UP,
        // #2082: and so is a retirement — a grant taken back by the reviewed registry, no operation.
        ENTITY_GRANTS_RETIRED,
        // #2102: what became of a requested email — written by the platform's settle, never forged.
        EMAIL_SENT,
        EMAIL_REFUSED,
        EMAIL_DEAD_LETTERED,
        // #3374 (d)(1): what became of a relay write a vertical asked for by writing.
        CONNECTION_BINDING_APPLIED,
        CONNECTION_BINDING_REFUSED,
        // #4828: what became of a scope's revoke of its own connection.
        CONNECTION_REVOKED,
        CONNECTION_REVOKE_REFUSED,
        CONNECT_LINK_REVOKED,
        CONNECT_LINK_REVOKE_REFUSED,
        MAIL_IN_ADDRESS_APPLIED,
        MAIL_IN_ADDRESS_REFUSED,
        // #3374 (b): what became of a mailed connect link a vertical asked for by writing.
        CONNECT_LINK_SENT,
        CONNECT_LINK_SEND_REFUSED,
        // #3374 (b), #3476: what became of a credential typed into the platform's form.
        CONNECTION_CREDENTIAL_STORED,
        CONNECTION_CREDENTIAL_REFUSED,
        // #1686: a principal's `become` mint — a member invite — is on the spine as the kernel wrote it.
        CAPABILITY_BECOME_MINTED,
        // #2817: and a `bind` link's mint.
        CAPABILITY_BIND_MINTED,
        // #1686: a record bound to its claimant, or unbound — the declared shape given or taken back.
        ENTITY_HOLDER_BOUND,
        ENTITY_HOLDER_UNBOUND,
        // D-85: a declared job run's end, written in the transaction of the write that ended it.
        JOB_RUN_ENDED,
        // D-85: a container pass's record closing, written in the transaction that closes it.
        JOB_PASS_ENDED,
        // §6 row 30: a process step's record, as its run's end ships it: who acted, never a memo.
        JOB_STEP_RECORDED,
        // D-90: what became of a queued call to another app.
        PEER_CALL_DONE,
        PEER_CALL_REFUSED,
        // K-82: a person's roles given or taken at a scope whose roles are its own, by any door.
        MEMBERSHIP_ROLES_CHANGED,
      ].sort(),
    );
  });

  it.each([...KERNEL_AUTHORED_EVENT_TYPES])('module code may not emit %s; the kernel may', (type) => {
    expect(codeOf(() => assertModuleEmittableType(type))).toBe('validation_failed');
    expect(codeOf(() => assertKernelAuthoredType(type))).toBeUndefined();
  });

  /**
   * Module code is bundled with contracts into the same worker, so whatever this package
   * exports it can cast and mutate. None of that may change what is refused.
   */
  it('mutating the exported list changes nothing the guards refuse', () => {
    const exported = KERNEL_AUTHORED_EVENT_TYPES as unknown as {
      splice(start: number): unknown;
      push(v: string): unknown;
      length: number;
      delete?: (v: string) => unknown;
      clear?: () => unknown;
      add?: (v: string) => unknown;
    };
    const attempts: (() => unknown)[] = [
      () => exported.splice(0),
      () => exported.push('todo.list-shared'),
      () => (exported.length = 0),
      () => exported.delete?.(ENTITY_RELINKED),
      () => exported.clear?.(),
      () => exported.add?.('todo.list-shared'),
    ];
    for (const attempt of attempts) {
      try {
        attempt();
      } catch {
        // a frozen array throws in strict mode; either way, nothing may have changed
      }
    }
    expect(KERNEL_AUTHORED_EVENT_TYPES).toHaveLength(43);
    for (const type of [ENTITY_RELINKED, ENTITY_LINKED, CAPABILITY_MINTED, ATTACHMENT_ADDED]) {
      expect(codeOf(() => assertModuleEmittableType(type))).toBe('validation_failed');
      expect(isKernelAuthoredEventType(type)).toBe(true);
    }
    // The twin: pushing an ordinary type into the export did not make it kernel-authored.
    expect(codeOf(() => assertKernelAuthoredType('todo.list-shared'))).toBe('internal');
    expect(isKernelAuthoredEventType('todo.list-shared')).toBe(false);
  });

  it('the twin: an ordinary type is module code\'s, and the kernel writer refuses it', () => {
    expect(codeOf(() => assertModuleEmittableType('todo.list-shared'))).toBeUndefined();
    expect(codeOf(() => assertKernelAuthoredType('todo.list-shared'))).toBe('internal');
  });
});
