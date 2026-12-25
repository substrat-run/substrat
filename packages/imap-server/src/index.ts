/**
 * `@substrat-run/imap-server` — IMAP4rev1 for the inbound-connection contract (docs/rfc/region-tcp-bridge.md §14).
 * Knows no app, no mailbox table and no deployment.
 */
export { ImapSyntaxError } from './errors.js';
export { CommandReader, type ReaderEvent, type ReaderLimits } from './reader.js';
export { parseSequenceSet, resolveSequenceSet, MAX_SEQUENCE_PARTS, type SequenceSet } from './sequence.js';
export { MAX_DEPTH, MAX_TAG, parseCommand, type ParsedCommand, type Part, type Token } from './tokens.js';
export { MAX_MAILBOX_NAME, decodeMailboxName, encodeMailboxName } from './utf7.js';
