import { EmailError, prepareMessage, type EmailMessage, type EmailTransport, type SendResult } from '@substrat-run/adapter-email';
import { SEND_EMAIL_KIND, sendEmailRequest, type SendEmailRequest } from '@substrat-run/contracts';
import type { SqlExec } from './introspect.js';
import { PlatformRequestsFull, enqueuePlatformRequest } from './platform-requests.js';

/**
 * How a HOSTED issuer sends mail (#3374, decision (e)): it writes a `send-email` intent into its
 * own journal (`platform-requests.ts`), and the platform's drain sends it with the handler every
 * other app's mail goes through. It used to POST the message to the control plane's relay with
 * the credential every pushed script shares; nothing here calls anybody.
 *
 * Same `EmailTransport` seam as before, so Better Auth's reset and verification callbacks, the
 * invitation, the GitHub address step and the BankID address step neither know nor care. What
 * changes for them:
 *
 *  - **The send is `queued`, never `delivered` or `bounced`.** Each of them checks `bounced` and
 *    nothing else, so a queued send reads as the relay's accepted one did. A provider's refusal
 *    now arrives later, on the intent row, instead of failing the request that asked.
 *  - **Every mail clears its message once it settles** (`clearOnSettle`, #3568). Each one this
 *    issuer sends carries a link or a code that works while it is valid — a reset, a
 *    verification, an invitation, a sign-in code — except the BankID joined notice, which loses
 *    nothing by being cleared too. The row keeps who it went to and how it ended.
 *  - **The platform's own sender, as the relay used**: the message's `from.email` is not sent,
 *    only its display name. The relay ignored it the same way.
 *
 * One transport per request (`auth-do.ts`): {@link IntentEmailTransport.written} is how the
 * issuer object knows to flag its response for the router's kick, so the drain runs in seconds
 * rather than at the next pass.
 */
export class IntentEmailTransport implements EmailTransport {
  /** Whether this transport wrote an intent — the response that carried it asks for a drain. */
  written = false;

  constructor(private readonly opts: { sql: SqlExec; now?: () => Date }) {}

  async send(message: EmailMessage): Promise<SendResult> {
    const m = prepareMessage(message);
    // One recipient, as the relay required: the issuer's mail is always to one person.
    const [recipient, ...rest] = m.to;
    if (!recipient || rest.length) {
      throw new EmailError(`the issuer sends to one recipient at a time (got ${m.to.length})`);
    }
    if (m.attachments?.length) throw new EmailError("the platform's own sender carries no attachments");
    // The drain's own schema, so a row it would refuse is refused here, where the request still waits.
    const parsed = sendEmailRequest.safeParse({
      to: recipient.email,
      subject: m.subject,
      html: m.html,
      text: m.text,
      ...(m.from.name ? { fromName: m.from.name } : {}),
      clearOnSettle: true,
    });
    if (!parsed.success) {
      throw new EmailError(`the mail is not one the platform can send: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`);
    }
    const mail: SendEmailRequest = parsed.data;
    try {
      enqueuePlatformRequest(this.opts.sql, { kind: SEND_EMAIL_KIND, payload: mail }, this.opts.now?.() ?? new Date());
    } catch (e) {
      // The relay's failure shape, so every caller's existing handling holds.
      if (e instanceof PlatformRequestsFull) throw new EmailError(e.message);
      throw e;
    }
    this.written = true;
    return { delivered: [], queued: [recipient.email], bounced: [] };
  }
}
