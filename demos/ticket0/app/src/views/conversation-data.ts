/**
 * What the conversation screen shows, named (#4361 row 8). `@substrat-run/app-client` asks for all of
 * it in one request, again when the scope signals that one of the reads changed, and on its poll when
 * it cannot hear signals. A write goes through `after`, and everything shown is asked for again once
 * it has ended. `views/legacy/conversation-data.ts` is the old path behind `?live=feed`.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { act, api, reads, useLive, type Contact, type Conversation, type Message } from '../api.js';
import { contactsWith } from '../contacts.js';

export interface Turn {
  id: string;
  message_id: string | null;
  model: string;
  confidence: number | null;
  outcome: 'drafted' | 'answered' | 'escalated' | 'failed';
  /** Why, when `outcome` is `failed`. */
  error: string | null;
  citations: { id: string; title: string; url: string; headingPath: string }[];
}

/** What `list-messages` actually returns: the row plus its resolved citations. */
export type MessageWithCitations = Message & {
  citations: { id: string; title: string; url: string; headingPath: string }[];
};

export interface Usage {
  total: string;
  currency: string;
  lines: { meterKey: string; qty: string; unitPrice: string; amount: string }[];
}

/** What `widget-session` returns: the browser behind a widget conversation, or nothing. */
export type WidgetSession = Awaited<ReturnType<typeof api.widgetSession>>['session'];

/** The tags on this conversation, and the desk's whole vocabulary behind the input. */
export type ConversationTag = Awaited<ReturnType<typeof api.listConversationTags>>['tags'][number];
export type DeskTag = Awaited<ReturnType<typeof api.listTags>>['tags'][number];

/** The rating the customer left, read back by the people it is about. */
export type Csat = Awaited<ReturnType<typeof api.getCsat>>['csat'];

/** Who is on the conversation (#1086): ids and roles, named through the directories. */
export type Participant = Awaited<ReturnType<typeof api.listParticipants>>['participants'][number];

export interface ConversationData {
  conv: Conversation | null;
  messages: MessageWithCitations[];
  turns: Turn[];
  usage: Usage | null;
  visitor: WidgetSession;
  tags: ConversationTag[];
  vocabulary: DeskTag[];
  csat: Csat;
  who: Contact | undefined;
  participants: Participant[];
  /** The contact directory, so a CC's or a third party's id has a name (#1086). */
  people: Map<string, Contact>;
  /** Why a read failed. The screen replaces itself with it only while it has no conversation. */
  error: string | null;
  /** A write, after which everything shown is read again. Throws what the write threw. */
  after(write: () => Promise<unknown>): Promise<void>;
}

const NO_ROWS: never[] = [];

export function useConversationData(id: string, money: boolean | undefined): ConversationData {
  const conversationId = id;
  const c = useLive(reads.getConversation({ conversationId }));
  const m = useLive(reads.listMessages({ conversationId }));
  const t = useLive(reads.listTurns({ conversationId }));
  const tg = useLive(reads.listConversationTags({ conversationId }));
  const vocab = useLive(reads.listTags());
  // The staff half of `submit-csat`. Null for an unrated conversation, which is most of them.
  const rating = useLive(reads.getCsat({ conversationId }));
  const on = useLive(reads.listParticipants({ conversationId }));
  const conv = c.status === 'ready' ? c.data : null;
  // Only a widget conversation has a browser behind it; an email one is not asked.
  const visitor = useLive(conv?.channel === 'widget' ? reads.widgetSession({ conversationId }) : undefined);
  // Constraint 2: the cost read is only asked for when the caller holds the key, and a refusal
  // leaves `usage` null, which is what makes the card absent.
  const usage = useLive(money ? reads.usageSummary({ conversationId }) : undefined);

  const messages = m.status === 'ready' ? (m.data as MessageWithCitations[]) : NO_ROWS;
  const participants = on.status === 'ready' ? on.data.participants : NO_ROWS;

  // Everyone this conversation names, resolved even when the directory's page missed them: the
  // customer, every participant, and whoever wrote or was forwarded to.
  const named = useMemo(
    () =>
      conv
        ? [
            conv.contact_id,
            ...participants.map((p) => p.contact_id),
            ...messages.flatMap((x) => [x.author_contact_id, x.third_party_contact_id]),
          ]
        : [],
    [conv, participants, messages],
  );
  const namedKey = named.join(' ');
  const [people, setPeople] = useState<Map<string, Contact>>(new Map());
  const [who, setWho] = useState<Contact | undefined>(undefined);
  // An id the lookup could not name (a failed `get-contact`, say) is asked for again after each
  // re-read of the conversation, as the old reload did. The data alone cannot be the trigger: an
  // unchanged re-read hands back the same objects.
  const [unnamed, setUnnamed] = useState(false);
  const busy = c.status === 'ready' && c.refreshing;
  const wasBusy = useRef(false);
  const [rounds, setRounds] = useState(0);
  useEffect(() => {
    if (wasBusy.current && !busy) setRounds((n) => n + 1);
    wasBusy.current = busy;
  }, [busy]);
  useEffect(() => {
    if (!conv) return;
    let current = true;
    void contactsWith(named).then((directory) => {
      if (!current) return;
      setWho(directory.get(conv.contact_id));
      // A copy: the directory is one shared, growing Map, and React compares by reference.
      setPeople(new Map(directory));
      setUnnamed(named.some((id) => typeof id === 'string' && !directory.has(id)));
    });
    return () => {
      current = false;
    };
    // `named` is the same list whenever its key is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [namedKey, unnamed ? rounds : 0]);

  const failed = [c, m, t, tg, vocab, rating, on, visitor, usage].find((s) => s.error !== undefined)?.error;
  return {
    conv,
    messages,
    turns: t.status === 'ready' ? (t.data as Turn[]) : NO_ROWS,
    usage: usage.status === 'ready' ? (usage.data as Usage) : null,
    visitor: visitor.status === 'ready' ? visitor.data.session : null,
    tags: tg.status === 'ready' ? tg.data.tags : NO_ROWS,
    vocabulary: vocab.status === 'ready' ? vocab.data.tags : NO_ROWS,
    csat: rating.status === 'ready' ? rating.data.csat : null,
    who,
    participants,
    people,
    error: failed ? failed.message : null,
    after: async (write) => {
      await act(write);
    },
  };
}
