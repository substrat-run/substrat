// The start dialog on the homepage, and the two pages a link opens (a shared draft, a saved one).
// No framework and no build step: the page is a static file the vertical serves from the edge.
// Every text the visitor or the model wrote is set with textContent, never as HTML.
(function () {
  'use strict';
  const LANG = document.documentElement.lang.startsWith('en') ? 'en' : 'sv';

  // "Boka ett samtal" stays hidden until the page names where a call is booked: one
  // <meta name="booking-url"> per page, an https address. Nothing is shown that leads nowhere.
  const boka = (document.querySelector('meta[name="booking-url"]')?.content || '').trim();
  if (/^https:\/\/[^\s"<>]+$/.test(boka)) {
    for (const a of document.querySelectorAll('a[data-boka]')) {
      a.href = boka;
      a.hidden = false;
    }
  }
  const T = {
    sv: {
      parts: {
        arbetssatt: 'Så jobbar ni',
        roller: 'Vem gör vad',
        regler: 'Det som måste hålla',
        kopplingar: 'Kopplingar',
        nasta_ar: 'Nästa år',
      },
      empty: 'Fylls i medan ni pratar …',
      titlePh: 'Ert system',
      kicker: 'Utkast till specifikation',
      version: (v) => `Version ${v}`,
      steps: 'Skiss: stegen ett ärende går igenom',
      noSketch: 'Skissen växer fram när ni berättat hur ni jobbar.',
      typing: 'Skriver …',
      keys: 'Enter skickar · Shift+Enter ger ny rad',
      placeholder: 'Skriv här …',
      reply: 'Ert svar',
      send: 'Skicka',
      start: 'Börja',
      honest: 'Uppgifterna lagras i EU. Svaren skrivs av en AI-modell som körs på Cloudflares nätverk. Ni kan glömma samtalet när som helst.',
      forget: 'Glöm samtalet',
      forgetAsk: 'Allt ni skrivit här och utkastet raderas för gott, och en delad länk slutar gälla. Det går inte att ångra.',
      forgetAskClaimed: 'Samtalet försvinner från den här webbläsaren. Utkastet ni sparat finns kvar på ert konto.',
      forgetYes: 'Ja, glöm samtalet',
      cancel: 'Avbryt',
      forgotten: 'Samtalet är glömt. Ni kan börja om här.',
      guided: 'Resten av frågorna är fasta frågor. Utkastet blir lika fullständigt.',
      done: 'Utkastet är klart. Ni kan ändra i det direkt, dela det eller spara det och gå vidare.',
      share: 'Dela utkastet',
      copy: 'Kopiera',
      copied: 'Kopierad',
      save: 'Spara och bygg',
      claimed: 'Utkastet är sparat på ett konto.',
      claimedLink: 'Öppna det',
      error: 'Något gick fel. Försök igen om en stund; det ni skrev finns kvar.',
      unread: 'Vi når inte samtalet just nu. Har ni redan börjat finns det ni skrev kvar. Försök igen om en stund.',
      unreadDraft: 'Vi kan inte visa utkastet just nu. Försök igen om en stund.',
      retry: 'Försök igen',
      gone: 'Länken gäller inte längre.',
      notSignedIn: 'Logga in för att se ert sparade utkast.',
      login: 'Logga in',
      savedPath: '/sparat/',
    },
    en: {
      parts: {
        arbetssatt: 'How you work',
        roller: 'Who does what',
        regler: 'What must hold',
        kopplingar: 'Connections',
        nasta_ar: 'Next year',
      },
      empty: 'Filled in as you talk …',
      titlePh: 'Your system',
      kicker: 'Draft specification',
      version: (v) => `Version ${v}`,
      steps: 'Sketch: the steps a job goes through',
      noSketch: 'The sketch takes shape once you have told us how you work.',
      typing: 'Writing …',
      keys: 'Enter sends · Shift+Enter for a new line',
      placeholder: 'Write here …',
      reply: 'Your answer',
      send: 'Send',
      start: 'Start',
      honest: "Your data is stored in the EU. The replies are written by an AI model running on Cloudflare's network. You can forget the conversation at any time.",
      forget: 'Forget this conversation',
      forgetAsk: 'Everything you wrote here and the draft are deleted for good, and a shared link stops working. This cannot be undone.',
      forgetAskClaimed: 'The conversation leaves this browser. The draft you saved stays on your account.',
      forgetYes: 'Yes, forget it',
      cancel: 'Cancel',
      forgotten: 'The conversation is forgotten. You can start again here.',
      guided: 'The rest of the questions are fixed ones. The draft will be just as complete.',
      done: 'The draft is done. You can edit it directly, share it, or save it and carry on.',
      share: 'Share the draft',
      copy: 'Copy',
      copied: 'Copied',
      save: 'Save and build',
      claimed: 'This draft is saved to an account.',
      claimedLink: 'Open it',
      error: 'Something went wrong. Try again in a moment; what you wrote is still here.',
      unread: "We can't reach the conversation right now. If you have already started, what you wrote is still saved. Try again in a moment.",
      unreadDraft: "We can't show the draft right now. Try again in a moment.",
      retry: 'Try again',
      gone: 'This link is no longer valid.',
      notSignedIn: 'Sign in to see your saved draft.',
      login: 'Sign in',
      savedPath: '/en/saved/',
    },
  }[LANG];
  const DELAR = ['arbetssatt', 'roller', 'regler', 'kopplingar', 'nasta_ar'];

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  async function api(method, path, body) {
    const res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const err = new Error((data && (data.detail || data.title)) || res.statusText);
      err.status = res.status;
      throw err;
    }
    if (data === null) throw new Error('the answer is not JSON');
    return data;
  }

  /**
   * Whether the cookie opens no dialog: the scope says so, or the key is malformed and never will.
   * A hostname that is not serving is a 404 too, and says nothing about the dialog.
   */
  const noDialog = (e) => e.status === 400 || (e.status === 404 && e.message === 'dialog not found');

  /** A read that failed for now: the text, and a button that runs `again`. */
  function tryAgain(text, again) {
    const go = el('button', 'btn btn-primary', T.retry);
    go.type = 'button';
    go.addEventListener('click', () => {
      go.disabled = true;
      again();
    });
    return [el('p', null, text), go];
  }

  // ── The draft, read-only or editable ─────────────────────────────────────

  function renderSketch(box, skiss, onEdit) {
    box.replaceChildren(el('div', 'sketch-k', T.steps));
    if (!skiss.steg.length && !skiss.roller.length) {
      box.append(el('div', 'sk-empty', T.noSketch));
      return;
    }
    const flow = el('div', 'sk-flow');
    // Each chip carries the arrow after it, so a wrapped line never starts with an arrow.
    skiss.steg.forEach((steg, i) => {
      const group = el('span', 'sk-step');
      if (onEdit) {
        const input = el('input');
        input.value = steg;
        input.size = Math.max(4, steg.length);
        input.maxLength = 40;
        input.setAttribute('aria-label', `${T.steps} ${i + 1}`);
        input.addEventListener('change', () => {
          const v = input.value.trim();
          if (!v || v === steg) return;
          const steg2 = skiss.steg.slice();
          steg2[i] = v;
          onEdit({ steg: steg2, roller: skiss.roller });
        });
        group.append(input);
      } else {
        group.append(el('span', 'st', steg));
      }
      if (i < skiss.steg.length - 1) group.append(el('span', 'ar', '→'));
      flow.append(group);
    });
    box.append(flow);
    if (skiss.roller.length) {
      const roles = el('div', 'sk-roles');
      skiss.roller.forEach((r) => roles.append(el('span', null, r)));
      box.append(roles);
    }
  }

  /** A draft card. `edit(andring)` makes it editable; without it, it is read-only. */
  function draftCard(card, utkast, edit) {
    card.replaceChildren();
    const top = el('div', 'draft-top');
    top.append(el('span', 'draft-kicker', T.kicker), el('span', 'draft-ver', T.version(utkast.version)));
    card.append(top);
    if (edit) {
      // A textarea so a long title wraps on a phone; it is still one line of text: Enter leaves
      // the field and a pasted line break becomes a space.
      const title = el('textarea', 'draft-title');
      title.rows = 1;
      title.value = utkast.titel || '';
      title.placeholder = T.titlePh;
      title.maxLength = 80;
      title.setAttribute('aria-label', T.titlePh);
      const fit = () => {
        if (CSS.supports?.('field-sizing', 'content')) return;
        title.style.height = 'auto';
        title.style.height = `${title.scrollHeight}px`;
      };
      title.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          title.blur();
        }
      });
      title.addEventListener('input', () => {
        if (/\n/.test(title.value)) title.value = title.value.replace(/\s*\n\s*/g, ' ');
        fit();
      });
      title.addEventListener('change', () => edit({ del: 'titel', text: title.value.trim() }));
      card.append(title);
      requestAnimationFrame(fit);
    } else {
      card.append(el('h2', 'draft-title', utkast.titel || T.titlePh));
    }
    for (const del of DELAR) {
      const part = el('div', 'part');
      const id = `del-${del}`;
      const label = el('label', null, T.parts[del]);
      label.htmlFor = id;
      part.append(label);
      if (edit) {
        const ta = el('textarea');
        ta.id = id;
        ta.rows = 1;
        ta.value = utkast[del];
        ta.placeholder = T.empty;
        ta.maxLength = 4000;
        const fit = () => {
          ta.style.height = 'auto';
          ta.style.height = `${ta.scrollHeight}px`;
        };
        ta.addEventListener('input', fit);
        ta.addEventListener('change', () => edit({ del, text: ta.value }));
        part.append(ta);
        requestAnimationFrame(fit);
      } else {
        part.append(el('p', null, utkast[del] || '—'));
      }
      card.append(part);
    }
    const sketch = el('div', 'sketch');
    renderSketch(sketch, utkast.skiss, edit ? (skiss) => edit({ del: 'skiss', skiss }) : null);
    card.append(sketch);
  }

  // ── The homepage dialog ──────────────────────────────────────────────────

  function dialog(root) {
    const chat = root.querySelector('.chat');
    const card = root.querySelector('.draft');
    const sec = root.parentElement; // the error line and the intro template sit beside the grid
    const err = sec.querySelector('.dlg-err');
    let state = null; // { dialog, turer, utkast }
    let busy = false;
    let refocus = false; // after a send, the next field gets the focus back
    let unsure = null; // the answer whose send failed: it may be stored all the same
    let carry = ''; // what was typed while a reply was pending, for the field render() builds next

    function fail(e) {
      console.error(e);
      err.textContent = T.error;
    }

    function setBusy(b) {
      busy = b;
      root.querySelectorAll('[data-send]').forEach((x) => (x.disabled = b));
    }

    /**
     * Sends an answer to a dialog that holds `known` of the visitor's. The server stores an answer
     * before the reply is written, so a send that failed may be stored: the next one reads the dialog
     * first, and sends nothing when it is. What was added meanwhile goes back in the field.
     */
    async function answer(text, known) {
      if (unsure !== null) {
        const now = await api('GET', '/api/start/dialog');
        const sent = unsure;
        unsure = null;
        // By its text: another tab may have added a turn while this answer was not stored.
        if (now.turer.filter((t) => t.sida === 'besokare').slice(known).some((t) => t.text === sent)) {
          carry = text.startsWith(sent) ? text.slice(sent.length).trim() : text;
          return now;
        }
      }
      try {
        return await api('POST', '/api/start/dialog/svar', { text });
      } catch (e) {
        unsure = text;
        throw e;
      }
    }

    /**
     * The field the visitor writes in: as wide as the column, growing with the text up to a limit,
     * Enter to send and Shift+Enter for a new line (never while an input method is composing).
     */
    function composer({ label, button, rows, honest, onSend }) {
      const ask = el('div', 'ask');
      const box = el('div', 'composer');
      const ta = el('textarea');
      ta.maxLength = 2000;
      ta.rows = rows;
      ta.placeholder = T.placeholder;
      ta.enterKeyHint = 'send';
      ta.setAttribute('aria-label', label);
      const go = el('button', 'btn btn-primary');
      go.type = 'button';
      go.setAttribute('aria-label', button);
      go.append(el('span', 'lbl', button));
      go.insertAdjacentHTML('beforeend', '<svg class="arrow" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M9 14.5V3.5M4.5 8 9 3.5 13.5 8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>');
      go.dataset.send = '';
      box.append(ta, go);
      const foot = el('div', 'ask-foot');
      if (honest) foot.append(el('span', 'honest', T.honest));
      foot.append(el('span', 'keys', T.keys));
      const ts = el('div', 'ask-ts');
      ask.append(box, foot, ts);
      // Browsers without `field-sizing: content` grow the field here instead.
      const fit = () => {
        if (CSS.supports?.('field-sizing', 'content')) return;
        ta.style.height = 'auto';
        ta.style.height = `${ta.scrollHeight + 2}px`;
      };
      ta.addEventListener('input', fit);
      const send = () => {
        const text = ta.value.trim();
        if (text && !busy) onSend(text, ta, fit);
      };
      go.addEventListener('click', send);
      ta.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        send();
      });
      return { ask, ta, ts, fit };
    }

    function intro() {
      root.dataset.state = 'intro';
      const box = el('div', 'intro');
      const h = sec.querySelector('template[data-intro]');
      box.append(h.content.cloneNode(true));
      let ts;
      let started = false; // the dialog exists, and only its first answer is left to send
      const c = composer({
        label: box.querySelector('h3')?.textContent || T.start,
        button: T.start,
        rows: 3,
        honest: true,
        onSend: async (text) => {
          err.textContent = '';
          setBusy(true);
          try {
            // Each start replaces the cookie, so a retry after a failed answer starts no second dialog.
            if (!started) {
              try {
                await api('POST', '/api/start/dialog', { sprak: LANG, turnstile: ts.token() });
                started = true;
              } finally {
                // The token is spent whether the check passed or not: a retry needs a fresh one.
                ts.reset();
              }
            }
            state = await answer(text, 0);
            refocus = true;
            render();
          } catch (e) {
            if (started && noDialog(e)) {
              // Forgotten in another tab: the next try starts anew.
              started = false;
              unsure = null;
            }
            fail(e);
          } finally {
            setBusy(false);
          }
        },
      });
      ts = turnstileSlot(c.ts);
      chat.replaceChildren(box, c.ask);
    }

    /** The question the intro asked, as the conversation's first turn. */
    function opening() {
      const t = sec.querySelector('template[data-intro]').content;
      const q = [t.querySelector('h3')?.textContent, t.querySelector('p')?.textContent].filter(Boolean);
      return el('div', 'turn assistent opening', q.join(' '));
    }

    function render() {
      root.dataset.state = 'open';
      const { dialog: d, turer, utkast } = state;
      const pending = carry;
      carry = '';
      const list = el('div', 'turns');
      // A guided dialog records its first question as a turn; otherwise the intro's question opens it.
      if (turer[0]?.sida === 'besokare' || !turer.length) list.append(opening());
      turer.forEach((t, i) => list.append(el('div', `turn ${t.sida}${i === 0 && t.sida !== 'besokare' ? ' opening' : ''}`, t.text)));
      const note = el('div', 'mode-note', d.status === 'utkast-klart' ? T.done : d.lage === 'guidad' ? T.guided : '');
      chat.replaceChildren(list, note);
      const last = () => list.lastElementChild;
      // The newest turn into view: inside the list when it scrolls on its own (wide), else on the page.
      // `force` on a send: the visitor's turn and the typing dots come into view while the reply is
      // pending, not only once it has arrived.
      const reveal = (force = false) => {
        if (list.scrollHeight > list.clientHeight + 1) list.scrollTop = list.scrollHeight;
        else if (refocus || force) last()?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      };

      if (d.status !== 'overtagen') {
        const c = composer({
          label: T.reply,
          button: T.send,
          rows: 1,
          honest: d.lage === 'ai',
          onSend: async (text, ta, fit) => {
            err.textContent = '';
            setBusy(true);
            const mine = el('div', 'turn besokare', text);
            list.append(mine);
            const typing = el('div', 'turn assistent typing');
            typing.setAttribute('aria-label', T.typing);
            typing.append(el('i'), el('i'), el('i'));
            if (d.lage === 'ai') list.append(typing);
            ta.value = '';
            fit();
            reveal(true);
            try {
              state = await answer(text, turer.filter((t) => t.sida === 'besokare').length);
              refocus = true;
              // The field stays open while the reply is pending; render() builds a new one, so
              // anything typed meanwhile moves into it.
              carry = [carry, ta.value].filter((x) => x.trim()).join('\n\n');
              render();
            } catch (e) {
              // What they wrote goes back in the field, so nothing is lost, ahead of anything they
              // typed while waiting.
              mine.remove();
              typing.remove();
              ta.value = ta.value.trim() ? `${text}\n\n${ta.value}` : text;
              fit();
              fail(e);
            } finally {
              setBusy(false);
            }
          },
        });
        chat.append(c.ask);
        if (pending) {
          c.ta.value = pending;
          c.fit();
        }
        // A guided dialog whose draft is complete takes no more answers: edit the draft instead.
        if (d.status === 'utkast-klart' && d.lage === 'guidad') c.ask.hidden = true;
        else if (refocus) c.ta.focus({ preventScroll: true });
      }
      chat.append(forget(d));
      requestAnimationFrame(() => {
        reveal();
        refocus = false;
      });

      // Each edit saves on its own. Only the sketch re-renders after it (a renamed step moves the
      // layout); a text part keeps its focus and caret, so only the version label changes.
      const editor = async (andring) => {
        try {
          state.utkast = await api('POST', '/api/start/dialog/utkast', { andring });
          if (andring.del === 'skiss') {
            draftCard(card, state.utkast, editor);
            actions(d, state.utkast);
          } else card.querySelector('.draft-ver').textContent = T.version(state.utkast.version);
        } catch (e) {
          fail(e);
        }
      };
      // A claimed draft is its owner's: the key gets only its id, so the card is just the way to it.
      if (d.status === 'overtagen') card.replaceChildren();
      else draftCard(card, utkast, editor);
      actions(d, utkast);
    }

    /**
     * "Forget this conversation": a confirmation first, since it cannot be undone. The server deletes
     * the dialog's turns, draft and share link (a claimed draft stays its owner's; only the key stops
     * working) and clears the cookie that names it, so a reload starts blank.
     */
    function forget(d) {
      const box = el('div', 'forget');
      const ask = el('button', 'forget-open', T.forget);
      ask.type = 'button';
      const confirm = el('div', 'forget-confirm');
      confirm.hidden = true;
      confirm.setAttribute('role', 'group');
      confirm.setAttribute('aria-label', T.forget);
      const yes = el('button', 'btn btn-danger', T.forgetYes);
      yes.type = 'button';
      const no = el('button', 'btn btn-line', T.cancel);
      no.type = 'button';
      const btns = el('div', 'forget-btns');
      btns.append(yes, no);
      confirm.append(el('p', null, d.status === 'overtagen' ? T.forgetAskClaimed : T.forgetAsk), btns);
      ask.addEventListener('click', () => {
        ask.hidden = true;
        confirm.hidden = false;
        no.focus();
      });
      no.addEventListener('click', () => {
        confirm.hidden = true;
        ask.hidden = false;
        ask.focus();
      });
      yes.addEventListener('click', async () => {
        if (busy) return;
        err.textContent = '';
        setBusy(true);
        yes.disabled = true;
        try {
          await api('POST', '/api/start/dialog/glom');
          blank();
        } catch (e) {
          // Already gone (another tab forgot it, or it expired): what the visitor asked for holds.
          if (noDialog(e)) blank();
          else fail(e);
        } finally {
          yes.disabled = false;
          setBusy(false);
        }
      });
      box.append(ask, confirm);
      return box;

      // Back to an empty intro, with the note saying so where the dialog's top is in view: the open
      // layout was taller, so without the scroll the page would land somewhere below it.
      function blank() {
        state = null;
        unsure = null;
        card.replaceChildren();
        intro();
        const note = el('p', 'forgot-note', T.forgotten);
        note.setAttribute('role', 'status');
        chat.prepend(note);
        root.scrollIntoView({ block: 'start' });
        chat.querySelector('textarea')?.focus({ preventScroll: true });
      }
    }

    function actions(d, utkast) {
      const bar = el('div', 'draft-actions');
      const share = el('div', 'share');
      share.hidden = true;
      if (d.status === 'overtagen') {
        const saved = el('div', 'saved', `${T.claimed} `);
        const a = el('a', null, T.claimedLink);
        a.href = `${T.savedPath}#${utkast.id}`;
        saved.append(a);
        card.append(saved);
        return;
      }
      const shareBtn = el('button', 'btn btn-line', T.share);
      shareBtn.addEventListener('click', async () => {
        try {
          const { lank } = await api('POST', '/api/start/dialog/dela', { sprak: LANG });
          const input = el('input');
          input.readOnly = true;
          input.value = new URL(lank, location.origin).href;
          const copy = el('button', 'btn btn-line', T.copy);
          copy.addEventListener('click', async () => {
            input.select();
            try {
              await navigator.clipboard.writeText(input.value);
              copy.textContent = T.copied;
            } catch {
              /* the selected text is there to copy by hand */
            }
          });
          share.replaceChildren(input, copy);
          share.hidden = false;
        } catch (e) {
          fail(e);
        }
      });
      const save = el('a', 'btn btn-primary', T.save);
      save.href = `/api/start/ta-over?sprak=${LANG}`;
      bar.append(save, shareBtn);
      card.append(bar, share);
    }

    /**
     * The start view only when the cookie opens no dialog. Any other failure may hide one, and starting a new dialog
     * replaces the cookie that is the only way back to it, so the page offers the read again and
     * nothing to write in.
     */
    async function load(retried) {
      try {
        state = await api('GET', '/api/start/dialog');
      } catch (e) {
        if (noDialog(e)) return intro();
        console.error(e);
        root.dataset.state = 'intro';
        const box = el('div', 'intro unread');
        box.append(...tryAgain(T.unread, () => load(true)));
        chat.replaceChildren(box);
        if (retried) box.querySelector('button').focus({ preventScroll: true });
        return;
      }
      render();
    }
    load(false);
  }

  // ── Turnstile, when the page names a site key ───────────────────────────

  /**
   * Renders the widget into `parent` when a site key is configured. Returns `{ token, reset }`:
   * a token is good for one check, so `reset` asks for a fresh one after every attempt.
   */
  function turnstileSlot(parent) {
    const key = document.querySelector('meta[name="turnstile-sitekey"]')?.content;
    if (!key) return { token: () => undefined, reset: () => {} };
    const slot = el('div');
    parent.append(slot);
    let token;
    let widgetId;
    const mount = () => {
      widgetId = window.turnstile.render(slot, {
        sitekey: key,
        action: 'start',
        size: 'flexible',
        callback: (t) => (token = t),
        'expired-callback': () => (token = undefined),
      });
    };
    if (window.turnstile) mount();
    else {
      const s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js';
      s.async = true;
      s.onload = mount;
      document.head.append(s);
    }
    return {
      token: () => token,
      reset: () => {
        token = undefined;
        if (window.turnstile && widgetId !== undefined) window.turnstile.reset(widgetId);
      },
    };
  }

  // ── The pages a link opens ───────────────────────────────────────────────

  /** What no retry changes: the link is cut short, is another person's draft, or names nothing. */
  const GONE = [400, 403, 404];

  /** Shows the draft `read` answers, or says why not: gone, not signed in, or try again. */
  async function linked(card, lead, read) {
    const words = [...lead.childNodes];
    const load = async () => {
      let utkast;
      try {
        if (!location.hash.slice(1)) throw Object.assign(new Error('no key in the link'), { status: 404 });
        utkast = await read(location.hash.slice(1));
      } catch (e) {
        card.hidden = true;
        if (e.status === 401) {
          const p = el('p', null, `${T.notSignedIn} `);
          const a = el('a', null, T.login);
          a.href = `/api/auth/login?returnTo=${encodeURIComponent(location.pathname + location.hash)}`;
          p.append(a);
          lead.replaceChildren(p);
        } else if (GONE.includes(e.status)) lead.replaceChildren(el('p', null, T.gone));
        else {
          console.error(e);
          lead.replaceChildren(...tryAgain(T.unreadDraft, load));
        }
        return;
      }
      lead.replaceChildren(...words);
      card.hidden = false;
      draftCard(card, utkast, null);
    };
    await load();
  }

  const READS = {
    shared: (delnyckel) => api('POST', '/api/start/delat', { delnyckel }),
    saved: (id) => api('GET', `/api/start/utkast/${encodeURIComponent(id)}`),
  };

  const root = document.querySelector('.dlg');
  if (root) dialog(root);
  const page = document.querySelector('[data-page]');
  if (page) {
    // The key or id is in the fragment; the other language's page needs it too.
    document.querySelectorAll('.lang a').forEach((a) => (a.href = a.getAttribute('href') + location.hash));
    const card = page.querySelector('.draft');
    const lead = page.querySelector('.lead-msg');
    linked(card, lead, READS[page.dataset.page]);
  }
})();
