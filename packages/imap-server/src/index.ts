/**
 * `@substrat-run/imap-server` — IMAP4rev1 for the inbound-connection contract (docs/rfc/region-tcp-bridge.md §14).
 * Knows no app, no mailbox table and no deployment.
 */
export { ImapSyntaxError } from './errors.js';
export { CommandReader, type ReaderEvent, type ReaderLimits } from './reader.js';
export { parseSequenceSet, resolveSequenceSet, MAX_SEQUENCE_PARTS, type SequenceSet } from './sequence.js';
export { MAX_DEPTH, MAX_TAG, parseCommand, type ParsedCommand, type Part, type Token } from './tokens.js';
export { MAX_MAILBOX_NAME, decodeMailboxName, encodeMailboxName } from './utf7.js';
export type { Connection, ConnectionInfo, Handler } from './contract.js';
export { MAX_WILDCARDS, collapseWildcards, matchGlob, wildcardCount, type Meter } from './glob.js';
export { DEFAULT_MAX_SESSIONS_PER_ACCOUNT, DEFAULT_PRE_AUTH_MS, IDLE_SILENCE_MS, ImapHandler, MAX_FAILURES, accountTopic, quote, type ImapDeps, type ImapState, type SessionRegistry } from './handler.js';
export { checkAttemptStore } from './attempt-store-check.js';
export { DEFAULT_LOGIN_LIMITS, MemoryAttemptStore, ceilingOf, limitLogins, passwordAuthenticator, sourceKeys, type AttemptChange, type AttemptRow, type AttemptStore, type LoginLimiterOptions, type LoginLimits, type SlowKey } from './login-limit.js';
export { MemoryStore } from './memory-store.js';
export type { Authenticator, FolderInfo, LoginResult, MailStore } from './store.js';
export { MAX_ADDRESSES, MAX_BOUNDARY, MAX_HEADERS, MAX_HEADER_BLOCK, MAX_HEADER_VALUE, MAX_PARAMS, type ParseMeter, MAX_NESTING, MAX_PARTS, bodyStructure, envelope, nstring, parseAddresses, parseMessage, sectionOf, toBinaryString, fromBinaryString, type Header, type MimePart, type ParsedMessage } from './mime.js';
export { MAX_FETCH_ITEMS, MAX_HEADER_FIELDS, after, imapDate, parseFetchItems, type FetchItem } from './fetch.js';
export type { MessageInfo, MessageRange } from './store.js';
