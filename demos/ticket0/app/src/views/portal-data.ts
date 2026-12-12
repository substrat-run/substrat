/**
 * What the portal conversation shows, named (#4361 row 8). `@substrat-run/app-client` asks for
 * both reads together, again when the scope signals that one changed, and on its poll when it
 * cannot hear signals. `views/legacy/portal-data.ts` is the old path behind `?live=feed`.
 */
import { reads, useLive, type Conversation } from '../api.js';

/** What the portal reads — the customer-facing shape, with no author principal. */
export interface PublicMessage {
  id: string;
  author_kind: 'contact' | 'agent' | 'assistant' | 'system';
  visibility: 'public' | 'internal';
  body_text: string;
  created_at: string;
  delivered_at: string | null;
}

export interface PortalData {
  conv: Conversation | null;
  messages: PublicMessage[];
  /** Why the messages could not be read. The page shows it only while it has nothing else. */
  error: string | null;
}

const NONE: PublicMessage[] = [];

export function usePortalData(id: string): PortalData {
  // The conversation's own row is a nicety here: a customer who may not read it still sees the thread.
  const conv = useLive(reads.getConversation({ conversationId: id }));
  const messages = useLive(reads.myMessages({ conversationId: id }));
  return {
    conv: conv.status === 'ready' ? conv.data : null,
    messages: messages.status === 'ready' ? (messages.data as PublicMessage[]) : NONE,
    error: messages.error?.message ?? null,
  };
}
