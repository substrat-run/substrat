import { describe, expect, it } from 'vitest';
import { moneyOf } from '@substrat-run/contracts';
import { CP437_HIGH, DECODE_BLOCK_BYTES, SIE_STAMP_MAX_CHARS, parseSie4, sieAmount, sieDate, sieReader, sieWithoutExportStamp, splitSieLine, decodeSie, decodeSieStream, type SieVoucher } from '../src/sie4.js';
import { financialYearFor, summarizeLedger } from '../src/aggregate.js';
import { SIE_FIXTURE } from './fixture.js';
import { pc8Bytes } from '../src/mock.js';

describe('splitSieLine', () => {
  it('keeps a quoted field with spaces whole', () => {
    expect(splitSieLine('#KONTO 3010 "Hyresintäkter bostäder"')).toEqual([
      '#KONTO',
      '3010',
      'Hyresintäkter bostäder',
    ]);
  });

  it('honours backslash escapes inside a quoted field', () => {
    // Without this the field ends at the inner quote and the voucher text is truncated
    // to `Hyra ` — which looks like data, not a parse bug.
    expect(splitSieLine('#VER A 12 20260615 "Hyra \\"juni\\""')).toEqual([
      '#VER',
      'A',
      '12',
      '20260615',
      'Hyra "juni"',
    ]);
  });

  it('keeps a brace object list as one field, quotes and all', () => {
    expect(splitSieLine('#TRANS 4160 {"1" "2002" "6" "P1"} 7499.50')).toEqual([
      '#TRANS',
      '4160',
      '{"1" "2002" "6" "P1"}',
      '7499.50',
    ]);
  });

  it('keeps an empty object list as a field rather than dropping it', () => {
    // Dropping `{}` would shift every later field left by one, so the AMOUNT would be
    // read from the date column — a silent, total corruption.
    expect(splitSieLine('#TRANS 1510 {} 50000.00')).toEqual(['#TRANS', '1510', '{}', '50000.00']);
  });
});

describe('sieAmount', () => {
  it('normalizes to a plain signed decimal string, never a float', () => {
    expect(sieAmount('-50000.00')).toBe('-50000.00');
    expect(sieAmount('+120')).toBe('120');
    expect(sieAmount('1 234.50')).toBe('1234.50');
    expect(sieAmount('12,50')).toBe('12.50');
  });

  it('answers 0 for junk rather than NaN', () => {
    expect(sieAmount('abc')).toBe('0');
    expect(sieAmount('-')).toBe('0');
    expect(sieAmount(undefined)).toBe('0');
  });

  it('answers 0 for a digit-free value rather than passing it to moneyOf', () => {
    // These matched the old pattern and were returned verbatim. `moneyAmount` is
    // `/^-?\\d+(\\.\\d{1,6})?$/`, so `'.'` reaching it throws — one malformed field
    // killing a whole year's sync instead of costing a single row.
    expect(sieAmount('.')).toBe('0');
    expect(sieAmount('+.')).toBe('0');
    expect(sieAmount('+')).toBe('0');
  });

  it('always emits a leading digit, because moneyAmount demands one', () => {
    expect(sieAmount('.5')).toBe('0.5');
    expect(sieAmount('-.75')).toBe('-0.75');
    // A trailing dot carries no information and is equally invalid downstream.
    expect(sieAmount('12.')).toBe('12');
  });

  it('emits only values moneyOf accepts, for every shape SIE can carry', () => {
    // The property that matters: whatever this returns must survive `moneyOf`. Asserting
    // it here means a future loosening of the regex cannot quietly reintroduce a crash.
    for (const raw of ['.', '+.', '-', '', 'abc', '.5', '12.', '1 234,50', '-50000.00', '+120']) {
      expect(() => moneyOf(sieAmount(raw), 'SEK')).not.toThrow();
    }
  });
});

describe('sieDate', () => {
  it('normalizes YYYYMMDD and passes anything else through', () => {
    expect(sieDate('20260615')).toBe('2026-06-15');
    expect(sieDate('2026-06-15')).toBe('2026-06-15');
  });
});

describe('parseSie4', () => {
  const ledger = parseSie4(SIE_FIXTURE);

  it('reads the header, including Swedish characters', () => {
    expect(ledger.company).toBe('Fastighets AB Älvsjö');
    expect(ledger.organizationNumber).toBe('556677-8899');
    expect(ledger.currency).toBe('SEK');
  });

  it('takes the range from #RAR 0 and ignores the comparison year', () => {
    expect(ledger.range).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  });

  it('reads accounts and dimension-1 objects with their names', () => {
    expect(ledger.accounts).toContainEqual({ number: '4160', name: 'Reparationer och underhåll' });
    expect(ledger.objects).toContainEqual({
      dimension: '1',
      code: '2002',
      name: 'Kvarteret Önskan',
    });
    expect(ledger.objects).toContainEqual({ dimension: '6', code: 'P1', name: 'Stambyte' });
  });

  it('attaches transactions to their voucher and unpacks the object list', () => {
    const b3 = ledger.vouchers.find((v) => v.series === 'B' && v.number === '3')!;
    expect(b3.transactions).toHaveLength(3);
    expect(b3.transactions[1]!.objects).toEqual({ '1': '2002', '6': 'P1' });
    expect(b3.transactions[2]!.objects).toEqual({});
  });

  it('lets a #TRANS date override its voucher date', () => {
    const b3 = ledger.vouchers.find((v) => v.series === 'B' && v.number === '3')!;
    expect(b3.date).toBe('2026-06-30');
    expect(b3.transactions[0]!.date).toBe('2026-06-10');
    expect(b3.transactions[1]!.date).toBe('2026-07-05');
  });

  it('keeps SIE debit-positive signs rather than normalizing them', () => {
    const a12 = ledger.vouchers.find((v) => v.series === 'A')!;
    // A revenue account is a credit, so it is negative. Normalizing here would put
    // business meaning in a format reader.
    expect(a12.transactions[0]!.amount).toBe('-50000.00');
    expect(a12.transactions[1]!.amount).toBe('50000.00');
  });

  it('ends a voucher at its brace, at the next #VER and at the end of the file, and keeps its rows', () => {
    const rows = parseSie4('#VER A 1 20260101\n{\n#TRANS 1 {} 1\n}\n#TRANS 9 {} 9\n#VER A 2 20260102\n{\n#TRANS 2 {} 2\n#VER A 3 20260103\n{\n#TRANS 3 {} 3').vouchers;
    expect(rows.map((v) => [v.number, v.transactions.map((t) => t.account)])).toEqual([['1', ['1']], ['2', ['2']], ['3', ['3']]]);
  });

  it('ignores #IB / #UB / #RES — including them double-counts every figure', () => {
    // The fixture carries an #IB and #UB on 3010 and a #RES on 4160. If any leaked in
    // as a transaction, these totals would be wrong.
    const all = ledger.vouchers.flatMap((v) => v.transactions);
    expect(all).toHaveLength(9);
    expect(all.filter((t) => t.account === '3010')).toHaveLength(1);
  });
});

describe('summarizeLedger', () => {
  const ledger = parseSie4(SIE_FIXTURE);

  it('sums per account, cost centre and month with exact decimals', () => {
    const summary = summarizeLedger(ledger);
    const cell = summary.balances.find(
      (b) => b.account === '4160' && b.costCentre === '2001' && b.month === '2026-06',
    );
    // 12500.50 + 500.25 — added over micro-units, so no float drift.
    expect(cell?.amount).toEqual({ amount: '13000.75', currency: 'SEK' });
  });

  it('buckets by the transaction date, not the voucher date', () => {
    const summary = summarizeLedger(ledger);
    // Voucher B/3 is dated 30 June, but this row carries 5 July.
    const july = summary.balances.find(
      (b) => b.account === '4160' && b.costCentre === '2002' && b.month === '2026-07',
    );
    // Canonical, not the file's formatting: every cell now goes through `addDecimal`,
    // so a one-row cell is shaped like a summed one instead of echoing its input.
    expect(july?.amount.amount).toBe('7499.5');
  });

  it('keeps rows with no cost centre in their own bucket', () => {
    const summary = summarizeLedger(ledger);
    const bank = summary.balances.find((b) => b.account === '6570');
    expect(bank?.costCentre).toBeNull();
    expect(bank?.amount.amount).toBe('95');
  });

  it('selects dimension 1 as the cost centre, not whichever object came first', () => {
    const summary = summarizeLedger(ledger);
    // The 2002 row also carries a dimension-6 object; the cost centre must still be 2002.
    expect(summary.costCentres.map((c) => c.code)).toEqual(['2001', '2002']);
    expect(summary.costCentres).toContainEqual({ code: '2002', name: 'Kvarteret Önskan' });
  });

  it('filters to the window and counts what it dropped', () => {
    const summary = summarizeLedger(ledger, { from: '2026-06-01', to: '2026-06-30' });
    expect(summary.balances.every((b) => b.month === '2026-06')).toBe(true);
    // The July repair and the July bank fee fall outside.
    expect(summary.outOfRange).toBe(3);
  });

  it('is stable — the same ledger summarizes to the same order twice', () => {
    expect(summarizeLedger(ledger)).toEqual(summarizeLedger(ledger));
  });

  it('does not merge two cells whose parts collide under a space delimiter', () => {
    // `#OBJEKT` codes are quoted free text, so a cost centre may contain a space. Keyed
    // on spaces, ('4160 2001', 'X') and ('4160', '2001 X') produce one key and two
    // unrelated balances silently sum into a single cell.
    const collide = parseSie4(
      [
        '#VALUTA SEK',
        '#VER A 1 20260101 "a"',
        '{',
        '#TRANS "4160 2001" {"1" "X"} 100.00',
        '#TRANS 4160 {"1" "2001 X"} 200.00',
        '}',
        '',
      ].join('\r\n'),
    );
    const summary = summarizeLedger(collide);
    expect(summary.balances).toHaveLength(2);
    expect(summary.balances.map((b) => b.amount.amount).sort()).toEqual(['100', '200']);
  });

  it('canonicalizes a single-transaction cell, not only a summed one', () => {
    // A cell with one row used to store the raw SIE string and hand it straight to
    // `moneyOf`, so a >6dp amount — fine for SIE, invalid for `moneyAmount` — threw.
    const precise = parseSie4(
      ['#VALUTA SEK', '#VER A 1 20260101 "a"', '{', '#TRANS 4160 {} 1.1234567', '}', ''].join('\r\n'),
    );
    expect(() => summarizeLedger(precise)).not.toThrow();
    expect(summarizeLedger(precise).balances[0]!.amount.amount).toBe('1.123456');
  });
});

describe('financialYearFor', () => {
  const years = [
    { Id: 1, FromDate: '2025-04-24', ToDate: '2025-12-31' },
    { Id: 2, FromDate: '2026-01-01', ToDate: '2026-12-31' },
  ];

  it('finds a year that only OVERLAPS the period', () => {
    // The PDF's trap: a first financial year starting 24 April. A search for the year
    // *containing* 1 January finds nothing and the sync silently reports empty books.
    expect(financialYearFor(years, { from: '2025-01-01', to: '2025-12-31' })?.Id).toBe(1);
  });

  it('prefers the later year when a period spans a boundary', () => {
    expect(financialYearFor(years, { from: '2025-12-01', to: '2026-01-31' })?.Id).toBe(2);
  });

  it('answers null when nothing overlaps', () => {
    expect(financialYearFor(years, { from: '2020-01-01', to: '2020-12-31' })).toBeNull();
  });
});

/**
 * The charset, held by a test that can actually fail.
 *
 * These bytes are a real Fortnox export's header, byte for byte, taken from
 * api.fortnox.se on 2026-09-03. The connector shipped decoding them as ISO-8859-1 and
 * every test in this package passed, because the mock encoded latin1 too — the two
 * agreed with each other while disagreeing with Fortnox. Cheap to hold here, so the
 * live suite is not the only thing standing between us and mojibake on a screen.
 */
describe('decodeSie', () => {
  /** `för` as CP437 sends it: o-umlaut is 0x94, which latin1 reads as a control char. */
  const pc8 = (...bytes: number[]) => new Uint8Array(bytes);
  const header = (charset: string) =>
    [...`#FLAGGA 0\n#FORMAT ${charset}\n#SIETYP 4\n`].map((c) => c.charCodeAt(0));

  it('decodes CP437 high bytes to the Swedish letters they stand for', () => {
    // "#KONTO 1011 "f<0x94>r"" — the exact shape a real chart of accounts has.
    const bytes = pc8(...header('PC8'), ...[...'#KONTO 1011 "f'].map((c) => c.charCodeAt(0)), 0x94, 0x72, 0x22);
    expect(decodeSie(bytes)).toContain('för');
  });

  it('maps every Swedish letter Fortnox actually emits', () => {
    // ä å Ä Å ö Ö — the six that appear in a BAS chart of accounts.
    const bytes = pc8(...header('PC8'), 0x84, 0x86, 0x8e, 0x8f, 0x94, 0x99);
    expect(decodeSie(bytes)).toContain('äåÄÅöÖ');
  });

  it('leaves ASCII untouched', () => {
    const text = '#KONTO 1930 "Bank"';
    const bytes = pc8(...header('PC8'), ...[...text].map((c) => c.charCodeAt(0)));
    expect(decodeSie(bytes)).toContain(text);
  });

  it('refuses a charset it does not implement rather than guessing', () => {
    // Guessing is what produced plausible-looking wrong data for a year. A throw is
    // the only failure mode a caller can notice.
    expect(() => decodeSie(pc8(...header('UTF8')))).toThrow(/UTF8 is not supported/);
  });

  it('accepts a file that declares no #FORMAT at all, as PC8', () => {
    const bytes = pc8(...[...'#FLAGGA 0\n#SIETYP 4\n'].map((c) => c.charCodeAt(0)), 0x94);
    expect(decodeSie(bytes)).toContain('ö');
  });

  it('decodes every byte value the same on both sides of a block edge, and in a short or empty file', () => {
    const one = (b: number) => (b < 0x80 ? String.fromCharCode(b) : CP437_HIGH[b - 0x80]);
    const all = Uint8Array.from({ length: 256 }, (_, b) => b);
    // Two blocks and a bit: byte `b` is the last of one block, the first of the next, and the file's last.
    for (const b of all) {
      const bytes = new Uint8Array(2 * DECODE_BLOCK_BYTES + 1).fill(0x41);
      for (const at of [DECODE_BLOCK_BYTES - 1, DECODE_BLOCK_BYTES, 2 * DECODE_BLOCK_BYTES]) bytes[at] = b;
      const text = decodeSie(bytes);
      const fill = 'A'.repeat(DECODE_BLOCK_BYTES - 1);
      expect(text === `${fill}${one(b)}${one(b)}${fill}${one(b)}`, `byte ${b}`).toBe(true);
    }
    expect(decodeSie(all)).toBe(Array.from(all, one).join(''));
    expect(decodeSie(new Uint8Array(0))).toBe('');
  });
});

describe('a file that arrives in pieces (#4189)', () => {
  async function* cut(bytes: Uint8Array, size: number) {
    for (let at = 0; at < bytes.length; at += size) yield bytes.slice(at, at + size);
  }

  // Through a line, a quoted text, a brace, and either side of the 512 bytes the charset is read from.
  it.each([1, 7, 511, 512, 513, 100_000])('reads the same in pieces of %i bytes', async (size) => {
    const bytes = pc8Bytes(SIE_FIXTURE);
    const vouchers: SieVoucher[] = [];
    const reader = sieReader((voucher) => vouchers.push(voucher));
    let text = '';
    for await (const piece of decodeSieStream(cut(bytes, size))) {
      text += piece;
      reader.push(piece);
    }
    expect(text).toBe(decodeSie(bytes));
    expect({ ...reader.end(), vouchers }).toEqual(parseSie4(text));
  });

  it('refuses another charset before it hands on any text, however the header is cut', async () => {
    const read: string[] = [];
    await expect(async () => {
      for await (const piece of decodeSieStream(cut(pc8Bytes('#FORMAT UTF8\n' + 'x'.repeat(2_000)), 5))) read.push(piece);
    }).rejects.toThrow(/UTF8 is not supported/);
    expect(read).toEqual([]);
  });

  it('reads a file shorter than the header it looks in, and an empty one', async () => {
    const all = async (text: string) => {
      let out = '';
      for await (const piece of decodeSieStream(cut(pc8Bytes(text), 3))) out += piece;
      return out;
    };
    expect(await all('#KONTO 1 "ö"')).toBe('#KONTO 1 "ö"');
    expect(await all('')).toBe('');
  });
});

describe('a file read without its export stamp', () => {
  const read = (pieces: string[]) => {
    const books = sieWithoutExportStamp();
    return pieces.map((piece) => books.push(piece)).join('') + books.end();
  };
  const longest = '#GEN '.padEnd(SIE_STAMP_MAX_CHARS, 'x');
  const long = `${longest}x`;

  it.each([
    ['CRLF', '#FORMAT PC8\r\n#GEN 20260101 "Åsa"\r\n#SIETYP 4\r\n', '#FORMAT PC8\r\n\r\n#SIETYP 4\r\n'],
    ['LF, on the first line', '#GEN\t20260101\n#SIETYP 4\n', '\n#SIETYP 4\n'],
    ['both checksum lines, the last without a line break', '#KSUMMA\r\n#GEN 1\r\n#KSUMMA -12', '\r\n\r\n'],
    ['no record, and lines that only begin like one', '#G\n#GENX 1\n#KSUMMAN 2\n#KSU', '#G\n#GENX 1\n#KSUMMAN 2\n#KSU'],
    ['a label inside a line', '#VER A 1 20260101 "#GEN 1"\n #KSUMMA 2\n', '#VER A 1 20260101 "#GEN 1"\n #KSUMMA 2\n'],
    ['the longest line that is a record', `a\n${longest}\nb`, 'a\n\nb'],
    ['a line too long to be a record, and a record after it', `a\n${long}\n#KSUMMA 1\n`, `a\n${long}\n\n`],
  ])('%s, however it is cut', (_case, text, books) => {
    // Three pieces, so one that starts mid-line can also end inside a record.
    const wrong: string[] = [];
    for (let from = 0; from <= text.length; from += 1) {
      for (let to = from; to <= text.length; to += 1) {
        if (read([text.slice(0, from), text.slice(from, to), text.slice(to)]) !== books) wrong.push(`${from}, ${to}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(read([...text])).toBe(books);
  });

  it.each([
    ['no line break at all', 'x'],
    ['a record that never ends', '#KSUMMA '],
  ])('holds back no more than a record of a file with %s', (_case, start) => {
    const books = sieWithoutExportStamp();
    let [read, handedOn] = [0, 0];
    for (const piece of [start, ...Array<string>(50).fill('x'.repeat(100))]) {
      read += piece.length;
      handedOn += books.push(piece).length;
      expect(read - handedOn).toBeLessThanOrEqual(SIE_STAMP_MAX_CHARS);
    }
  });
});

describe('pc8Bytes', () => {
  it('round-trips Swedish text through decodeSie', () => {
    const text = '#KONTO 3010 "Hyresintäkter bostäder"';
    expect(decodeSie(pc8Bytes(`#FORMAT PC8\n${text}`))).toContain(text);
  });

  it('emits one ? per unsupported CODE POINT, not per UTF-16 unit', () => {
    // An emoji is two UTF-16 units and one code point. Indexing by `.length` would
    // split it and emit two bytes, which is one more `?` than the contract promises.
    expect(pc8Bytes('😀')).toEqual(new Uint8Array([0x3f]));
    expect(pc8Bytes('a😀b')).toEqual(new Uint8Array([0x61, 0x3f, 0x62]));
  });

  it('encodes the Swedish letters to the bytes Fortnox actually sends', () => {
    expect(pc8Bytes('äåÄÅöÖ')).toEqual(new Uint8Array([0x84, 0x86, 0x8e, 0x8f, 0x94, 0x99]));
  });
});
