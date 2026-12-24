/**
 * A person's words in a team agent's copy of a chat (#4379), and erasing them.
 *
 * Besides the studio's record (record.ts), each chat's history is kept in the team's
 * `BuilderAgent`: every message and answer, whole, read back to the model each turn (the last
 * 24) and served to the browser by `GET /api/history`. Its title, while automatic, is the first
 * line of the first message. Both are a person's words.
 *
 * So each user entry says whose it is: `sender` (the id `studioSenderOf` derives) for the message
 * a person typed, `studio` for a prompt the turn loop wrote (a continuation, a repair). A chat's
 * automatic title names the sender of the message it was cut from (`titleSender`). Entries and
 * titles written before this carry neither: they are counted as unattributed and never guessed.
 *
 * Erasing a sender replaces the text of each of their entries with `ERASED_MESSAGE` and drops the
 * sender. The entry stays, so the history keeps the turn's shape the model reads (a message, then
 * its answer). An automatic title they gave goes back to the default; a title a person typed stays.
 * The answers stay, as they do in the studio's record.
 */
import type { GeneratorTurn } from '@substrat-run/builder-generator';
import type { ChatEntry } from './chats.js';

/** One entry as the agent stores it. Only `role` and `text` ever leave it (`plainHistory`). */
export interface HistoryEntry {
	role: 'user' | 'assistant';
	text: string;
	/** Who typed it: their studio sender id. */
	sender?: string;
	/** A prompt the turn loop wrote, not a person. */
	studio?: true;
	/** Its words were erased at their sender's request. */
	erased?: true;
}

export const ERASED_MESSAGE = '[This message was erased at its sender’s request.]';

/** A chat's title before any message named it (`newChat`, `withChats`). */
const DEFAULT_TITLES = new Set(['New chat', 'First chat']);

/** What the model and the browser see of the history: role and text. */
export function plainHistory(history: readonly HistoryEntry[]): GeneratorTurn[] {
	return history.map(({ role, text }) => ({ role, text }));
}

const unattributed = (e: HistoryEntry) => e.role === 'user' && !e.sender && !e.studio && !e.erased;
const autoTitle = (chat: ChatEntry) => chat.titleSource === 'auto' && !DEFAULT_TITLES.has(chat.title);

export interface ChatFootprint {
	/** Entries the sender typed. */
	entries: number;
	/** Whether the chat's automatic title was cut from their message. */
	title: boolean;
	/** User entries nobody can be named for: written before senders were recorded. */
	unattributedEntries: number;
	/** An automatic title from a message written before senders were recorded. */
	unattributedTitle: boolean;
}

export function senderInChat(history: readonly HistoryEntry[], chat: ChatEntry, sender: string): ChatFootprint {
	return {
		entries: history.filter((e) => e.role === 'user' && e.sender === sender).length,
		title: autoTitle(chat) && chat.titleSender === sender,
		unattributedEntries: history.filter(unattributed).length,
		unattributedTitle: autoTitle(chat) && !chat.titleSender,
	};
}

export function eraseSenderInChat(
	history: readonly HistoryEntry[],
	chat: ChatEntry,
	sender: string,
): { history: HistoryEntry[]; chat: ChatEntry; erased: { entries: number; title: boolean } } {
	let entries = 0;
	const next = history.map((e): HistoryEntry => {
		if (e.role !== 'user' || e.sender !== sender) return e;
		entries += 1;
		return { role: 'user', text: ERASED_MESSAGE, erased: true };
	});
	const title = autoTitle(chat) && chat.titleSender === sender;
	let out = chat;
	if (title || chat.titleSender === sender) {
		const { titleSender: _gone, ...rest } = chat;
		out = title ? { ...rest, title: 'New chat' } : rest;
	}
	return { history: next, chat: out, erased: { entries, title } };
}
