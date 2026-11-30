/**
 * The confirmation mail a signup queues, and the two links in it (#3374 B1).
 *
 * Module code now, rather than the harness's: the mail is written by `ticket0/submit-signup` as
 * an email intent (`requestEmail`), in the operation's own transaction, so a signup that rolls back
 * sends nothing and one that commits is delivered by the platform's drain. It used to be built by
 * the worker after the operation returned the token, and sent up to the control plane's relay with
 * the shared credential. Pure string work, so it is as safe here as anywhere.
 */

/** What one confirmation mail needs. */
export interface ConfirmationMail {
  readonly kind: 'waitlist' | 'newsletter';
  readonly confirmUrl: string;
  /**
   * The way out, in the very first message.
   *
   * Not an afterthought: the signup form promises "an unsubscribe link that always works", and a
   * confirmation mail is a message like any other — somebody whose address was typed in by a
   * stranger should not have to confirm first in order to get out.
   */
  readonly unsubscribeUrl: string;
}

/** `https://desk.example/confirm?t=…` — built once, so the mail and the route agree. */
export function confirmUrl(publicOrigin: string, token: string): string {
  return `${publicOrigin.replace(/\/+$/, '')}/confirm?t=${encodeURIComponent(token)}`;
}

/** `https://desk.example/unsubscribe?t=…`. */
export function unsubscribeUrl(publicOrigin: string, token: string): string {
  return `${publicOrigin.replace(/\/+$/, '')}/unsubscribe?t=${encodeURIComponent(token)}`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/**
 * The confirmation email, both parts.
 *
 * `text` is not a courtesy: `sendEmailRequest` refuses a message without one, because a missing
 * text part is a deliverability signal and some clients render nothing else. So the two are built
 * together, from the same words, where they cannot drift.
 *
 * The link is the whole message. There is no marketing above it, no tracking pixel, and no second
 * call to action — this mail exists to be clicked once, and every extra thing in it is a reason for
 * a spam filter to hold it.
 *
 * No `List-Unsubscribe` header, and that is a decision rather than an omission: RFC 8058 is for
 * bulk mail, and this is one message, sent because somebody typed their address. There is nothing
 * to unsubscribe FROM yet — a pending row is sent nothing — so it belongs on the newsletter itself.
 */
export function confirmationEmail(mail: ConfirmationMail): {
  subject: string;
  html: string;
  text: string;
} {
  const waitlist = mail.kind === 'waitlist';
  const subject = waitlist ? 'Confirm your place on the Substrat beta list' : 'Confirm your Substrat changelog subscription';
  const lead = waitlist
    ? 'Somebody asked for an invite to the Substrat private beta with this address.'
    : 'Somebody asked for the weekly Substrat changelog at this address.';
  const action = waitlist ? 'Confirm and join the list' : 'Confirm and subscribe';
  const url = mail.confirmUrl;
  return {
    subject,
    text:
      `${lead}\n\nIf that was you, confirm here:\n${url}\n\n` +
      `If it was not, ignore this — the address goes nowhere unless the link is clicked. ` +
      `To make sure nothing ever reaches it:\n${mail.unsubscribeUrl}\n`,
    html: `<!doctype html><html><body style="margin:0;padding:24px;font:16px/1.55 ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif;color:#1c1c1a;background:#fbfbfa">
<div style="max-width:34rem;margin:0 auto">
<p style="margin:0 0 1rem">${escapeHtml(lead)}</p>
<p style="margin:0 0 1.4rem">If that was you, confirm it:</p>
<p style="margin:0 0 1.4rem"><a href="${escapeHtml(url)}" style="display:inline-block;padding:10px 18px;border-radius:6px;background:#1c1c1a;color:#fff;text-decoration:none">${escapeHtml(action)}</a></p>
<p style="margin:0 0 .8rem;color:#5c5c57;font-size:14px">If it was not you, ignore this — the address goes nowhere unless the link is clicked.</p>
<p style="margin:0;color:#5c5c57;font-size:13px"><a href="${escapeHtml(mail.unsubscribeUrl)}" style="color:#5c5c57">Make sure nothing ever reaches this address</a></p>
</div></body></html>`,
  };
}
