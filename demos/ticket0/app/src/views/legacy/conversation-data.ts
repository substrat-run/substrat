/**
 * The conversation's reads as they were before #4361 row 8, kept for one day behind `?live=feed`
 * (`live-mode.ts`). Moved here unchanged from `views/Conversation.tsx`; removed with the switch.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type Contact, type Conversation } from '../../api.js';
import { contactsWith } from '../../contacts.js';
import { useLiveReload } from '../../live.js';
import { PACE } from '../../pace.js';
import { latestOnly } from '../../sequence.js';
import type {
  ConversationData,
  ConversationTag,
  Csat,
  DeskTag,
  MessageWithCitations,
  Participant,
  Turn,
  Usage,
  WidgetSession,
} from '../conversation-data.js';

export function useLegacyConversationData(id: string, money: boolean | undefined): ConversationData {
  const [conv, setConv] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<MessageWithCitations[]>([]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [visitor, setVisitor] = useState<WidgetSession>(null);
  const [tags, setTags] = useState<ConversationTag[]>([]);
  const [vocabulary, setVocabulary] = useState<DeskTag[]>([]);
  const [csat, setCsat] = useState<Csat>(null);
  const [error, setError] = useState<string | null>(null);
  const [who, setWho] = useState<Contact | undefined>(undefined);
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [people, setPeople] = useState<Map<string, Contact>>(new Map());

  // A poll and a push can both be reading; only the latest may write (`sequence.ts`).
  const reads = useRef(latestOnly()).current;
  const load = useCallback(async () => {
    const isLatest = reads();
    try {
      const [c, m, t, tg, vocab, rating, on] = await Promise.all([
        api.getConversation({ conversationId: id }),
        api.listMessages({ conversationId: id }),
        api.listTurns({ conversationId: id }),
        api.listConversationTags({ conversationId: id }),
        api.listTags(),
        // The staff half of `submit-csat`. Null for an unrated conversation, which
        // is most of them — the card is simply absent rather than empty.
        api.getCsat({ conversationId: id }),
        api.listParticipants({ conversationId: id }),
      ]);
      if (!isLatest()) return;
      setConv(c);
      // Everyone this conversation names, resolved even when the directory's page missed
      // them: the customer, every participant, and whoever wrote or was forwarded to.
      const directory = await contactsWith([
        c.contact_id,
        ...on.participants.map((p) => p.contact_id),
        ...m.entries.flatMap((x) => [x.author_contact_id, x.third_party_contact_id]),
      ]);
      if (!isLatest()) return;
      setWho(directory.get(c.contact_id));
      // A copy: the directory is one shared, growing Map, and React compares by reference.
      setPeople(new Map(directory));
      setParticipants(on.participants);
      setMessages(m.entries as MessageWithCitations[]);
      setTurns(t.entries as Turn[]);
      setTags(tg.tags);
      setVocabulary(vocab.tags);
      setCsat(rating.csat);
      // Only a widget conversation has a browser behind it; an email one is not asked.
      const visitor = c.channel === 'widget' ? (await api.widgetSession({ conversationId: id })).session : null;
      if (!isLatest()) return;
      setVisitor(visitor);
      // Constraint 2: the cost read is only attempted when the caller holds the key,
      // and a refusal leaves `usage` null — which is what makes the card absent.
      if (money) {
        const usage = (await api.usageSummary({ conversationId: id })) as Usage;
        if (isLatest()) setUsage(usage);
      }
    } catch (e) {
      if (isLatest()) setError(e instanceof Error ? e.message : String(e));
    }
  }, [id, money, reads]);

  useEffect(() => {
    void load();
  }, [load]);

  // Faster than the inbox: somebody reading one conversation is waiting on this one.
  // A frame about ANOTHER conversation is skipped. A message or an assistant turn names
  // only its own id, which says nothing about whose thread it is on, so those always
  // count: one extra read is cheaper than a reply that shows up a minute late.
  useLiveReload(
    () => void load(),
    PACE.conversation,
    { hears: (frame) => frame.kind !== 'change' || frame.entityType !== 'conversation' || frame.entityId === id },
  );

  return {
    conv, messages, turns, usage, visitor, tags, vocabulary, csat, who, participants, people, error,
    after: async (write) => {
      // Cleared as before: a write that went through is a fresh start for the banner.
      setError(null);
      await write();
      await load();
    },
  };
}
