import { describe, expect, it } from 'vitest';
import { newChat } from '../src/chats.js';
import { ERASED_MESSAGE, eraseSenderInChat, plainHistory, senderInChat, type HistoryEntry } from '../src/history-erasure.js';

/**
 * A team agent's copy of a chat (#4379): its history, which the model reads back each turn and
 * `GET /api/history` serves, and its title, cut from the first message. Erasing a person reaches
 * both; what was written before senders were recorded is counted, never guessed.
 */
const ANNA = '01JZANNA000000000000000001';
const BEN = '01JZBEN0000000000000000001';

const history: HistoryEntry[] = [
	{ role: 'user', text: 'Build me a shop', sender: ANNA },
	{ role: 'assistant', text: 'Here is the shop.' },
	{ role: 'user', text: 'The gates are red; fix them.', studio: true },
	{ role: 'assistant', text: 'Fixed.' },
	{ role: 'user', text: 'Add a basket', sender: BEN },
	{ role: 'assistant', text: 'Added.' },
	{ role: 'user', text: 'Written before senders' },
	{ role: 'assistant', text: 'Done.' },
	{ role: 'user', text: 'Rename it', sender: ANNA },
];

describe("erasing a person from a team agent's chat", () => {
	it('counts her entries and her automatic title, and what nobody can be named for', () => {
		const chat = { ...newChat('C1', '2030-01-01T00:00:00Z'), title: 'Build me a shop', titleSender: ANNA };
		expect(senderInChat(history, chat, ANNA)).toEqual({ entries: 2, title: true, unattributedEntries: 1, unattributedTitle: false });
		expect(senderInChat(history, chat, BEN)).toMatchObject({ entries: 1, title: false });
		// A title cut from a message before senders were recorded: nobody can be named for it.
		const old = { ...newChat('C2', '2030-01-01T00:00:00Z'), title: 'Build me a shop' };
		expect(senderInChat(history, old, ANNA)).toMatchObject({ title: false, unattributedTitle: true });
		// A default title holds nobody's words.
		expect(senderInChat([], newChat('C3', '2030-01-01T00:00:00Z'), ANNA)).toMatchObject({ unattributedTitle: false });
	});

	it("erases her words in place, keeps every other entry and the turn's shape, and resets her automatic title", () => {
		const chat = { ...newChat('C1', '2030-01-01T00:00:00Z'), title: 'Build me a shop', titleSender: ANNA };
		const out = eraseSenderInChat(history, chat, ANNA);
		expect(out.history.map((e) => e.text)).toEqual([
			ERASED_MESSAGE,
			'Here is the shop.',
			'The gates are red; fix them.',
			'Fixed.',
			'Add a basket',
			'Added.',
			'Written before senders',
			'Done.',
			ERASED_MESSAGE,
		]);
		expect(JSON.stringify(out)).not.toContain(ANNA);
		expect(out.chat).toMatchObject({ title: 'New chat', titleSource: 'auto' });
		expect(out.chat).not.toHaveProperty('titleSender');
		expect(out.erased).toEqual({ entries: 2, title: true });
		// An erased entry is nobody's words any more: not hers, and not unattributed.
		expect(senderInChat(out.history, out.chat, ANNA)).toEqual({ entries: 0, title: false, unattributedEntries: 1, unattributedTitle: false });
		// Repeatable: a second pass changes nothing.
		expect(eraseSenderInChat(out.history, out.chat, ANNA).erased).toEqual({ entries: 0, title: false });
	});

	it('keeps a title a person typed, whoever sent the first message', () => {
		const chat = { ...newChat('C1', '2030-01-01T00:00:00Z'), title: 'Shop v2', titleSource: 'user' as const, titleSender: ANNA };
		expect(eraseSenderInChat(history, chat, ANNA).chat.title).toBe('Shop v2');
		expect(senderInChat(history, chat, ANNA).title).toBe(false);
	});

	it('hands the model and the browser role and text only', () => {
		expect(plainHistory(history.slice(0, 3))).toEqual([
			{ role: 'user', text: 'Build me a shop' },
			{ role: 'assistant', text: 'Here is the shop.' },
			{ role: 'user', text: 'The gates are red; fix them.' },
		]);
	});
});
