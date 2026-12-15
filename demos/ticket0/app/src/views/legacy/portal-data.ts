/**
 * The portal conversation's reads as they were before #4361 row 8, kept for one day behind
 * `?live=feed` (`live-mode.ts`). Moved here unchanged from `views/Portal.tsx`; removed with the switch.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type Conversation } from '../../api.js';
import { portalFeed, useLiveReload } from '../../live.js';
import { PACE } from '../../pace.js';
import { latestOnly } from '../../sequence.js';
import type { PortalData, PublicMessage } from '../portal-data.js';

export function useLegacyPortalData(id: string): PortalData {
  const [conv, setConv] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<PublicMessage[]>([]);
  const [error, setError] = useState<string | null>(null);

  // A poll and a push can both be reading; only the latest may write (`sequence.ts`).
  const reads = useRef(latestOnly()).current;
  const load = useCallback(async () => {
    const isLatest = reads();
    try {
      const [c, m] = await Promise.all([
        api.getConversation({ conversationId: id }).catch(() => null),
        api.myMessages({ conversationId: id }),
      ]);
      if (!isLatest()) return;
      if (c) setConv(c);
      setMessages(m.entries as PublicMessage[]);
    } catch (e) {
      if (isLatest()) setError(e instanceof Error ? e.message : String(e));
    }
  }, [id, reads]);

  useEffect(() => {
    void load();
  }, [load]);

  // Kept current (#938): this conversation's own feed nudges when a public message on it
  // changes (`harness/portal-live.ts`), and the poll is the floor under it. Not ended on
  // unmount: the feed closes its socket once nobody has listened for a few seconds.
  useLiveReload(() => void load(), PACE.portal, { feed: portalFeed(id) });

  return { conv, messages, error };
}
