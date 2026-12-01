import { useEffect, useState } from 'react';
import {
  emailProviderSettings,
  removeEmailProvider,
  saveEmailProvider,
  sendEmailProviderTestMail,
  testEmailProvider,
  type EmailProviderOutcome,
  type EmailProviderSettings,
  type EmailProviderSignIn,
} from '../api';

/**
 * The issuer's own email provider, on the Branding page as Auth0 keeps its Email Provider beside
 * its branding: password resets, verifications and invitations sent through the organisation's
 * Microsoft 365, from an address it chose, instead of the platform's sender.
 *
 * The order on screen is the order of the setup: save the app registration's ids (switched off),
 * download the certificate this issuer generated and upload it in Entra, test, send a test mail,
 * then switch it on. Switching on is refused by the issuer until Microsoft accepts the credential,
 * so the panel never has to guess whether that has happened.
 */
export function EmailProviderPanel() {
  const [settings, setSettings] = useState<EmailProviderSettings | null | undefined>(undefined);
  const [err, setErr] = useState<string | null>(null);

  const load = async () => {
    try {
      setSettings(await emailProviderSettings());
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  useEffect(() => {
    void load();
  }, []);

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Email provider</h2>
      </div>
      <p className="muted">
        Mail from this issuer — password resets, verifications, invitations, sign-in codes — goes out from the
        platform&apos;s address unless you send it through your own Microsoft 365 here. People then get it from an
        address of yours, and nothing falls back to the platform&apos;s if Microsoft refuses a mail.
      </p>
      {err && <p className="error">{err}</p>}
      {settings === undefined && !err && <p className="muted">Loading…</p>}
      {settings && <EmailProviderFacts settings={settings} onChanged={setSettings} />}
      {settings !== undefined && (
        <EmailProviderEditor key={settings ? 'configured' : 'new'} settings={settings} onSaved={setSettings} />
      )}
      {settings && <EmailProviderRemove onRemoved={load} />}
    </section>
  );
}

const SIGN_IN_LABEL: Record<EmailProviderSignIn, string> = {
  certificate: 'Certificate generated here (recommended)',
  'own-certificate': 'Your own certificate',
  'client-secret': 'Client secret',
};

/** What is stored, the certificate to upload, and what Microsoft last said. */
function EmailProviderFacts({
  settings,
  onChanged,
}: {
  settings: EmailProviderSettings;
  onChanged: (s: EmailProviderSettings) => void;
}) {
  const [busy, setBusy] = useState<'test' | 'mail' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { certificate } = settings;

  const run = (which: 'test' | 'mail') =>
    void (async () => {
      setBusy(which);
      setErr(null);
      try {
        onChanged(which === 'test' ? await testEmailProvider() : await sendEmailProviderTestMail());
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(null);
      }
    })();

  return (
    <>
      <dl className="kv">
        <dt>Status</dt>
        <dd>
          {settings.enabled ? <span className="tag">in use for all mail</span> : <span className="tag warn">switched off</span>}
        </dd>
        <dt>From</dt>
        <dd>
          <code>{settings.from}</code>
        </dd>
        <dt>Signs in with</dt>
        <dd>{SIGN_IN_LABEL[settings.signInWith]}</dd>
        {settings.signInWith === 'client-secret' && (
          <>
            <dt>Client secret</dt>
            <dd>
              stored{settings.clientSecretExpiresAt ? ` · expires ${settings.clientSecretExpiresAt.slice(0, 10)}` : ''}
            </dd>
          </>
        )}
        {certificate && (
          <>
            <dt>Certificate</dt>
            <dd>
              <code>{certificate.thumbprint}</code> · expires {certificate.notAfter.slice(0, 10)}{' '}
              {!certificate.supplied && <DownloadPem pem={certificate.pem} name="sign-in-mail" />}
            </dd>
          </>
        )}
        {certificate?.next && (
          <>
            <dt>New certificate</dt>
            <dd>
              <code>{certificate.next.thumbprint}</code> · expires {certificate.next.notAfter.slice(0, 10)}{' '}
              <DownloadPem pem={certificate.next.pem} name="sign-in-mail-new" />
              <em className="hint">
                Upload it beside the current one, then save again: this issuer switches to it once Microsoft accepts it.
              </em>
            </dd>
          </>
        )}
        <dt>Sign-in test</dt>
        <dd>
          {settings.probe ? (
            <Outcome outcome={settings.probe} ok="Microsoft accepted the credential" />
          ) : (
            'not run yet'
          )}
        </dd>
        <dt>Test mail</dt>
        <dd>{settings.testMail ? <Outcome outcome={settings.testMail} ok="sent to your address" /> : 'not sent yet'}</dd>
        {settings.lastFailure && (
          <>
            <dt>Last failure</dt>
            <dd>
              <Outcome outcome={settings.lastFailure} ok="" />
            </dd>
          </>
        )}
      </dl>
      {err && <p className="error">{err}</p>}
      <div className="row">
        <button type="button" className="btn" disabled={busy !== null} onClick={() => run('test')}>
          {busy === 'test' ? 'Testing…' : 'Test sign-in'}
        </button>
        <button type="button" className="btn" disabled={busy !== null} onClick={() => run('mail')}>
          {busy === 'mail' ? 'Sending…' : 'Send a test mail to me'}
        </button>
      </div>
      <p className="muted small">
        The sign-in test proves the app registration and its credential. Only a test mail proves Exchange lets the app
        send as <code>{settings.from}</code>.
      </p>
    </>
  );
}

function Outcome({ outcome, ok }: { outcome: EmailProviderOutcome; ok: string }) {
  const at = new Date(outcome.at).toLocaleString();
  return outcome.ok ? (
    <>
      {ok} · {at}
    </>
  ) : (
    <>
      <span className="tag warn">failed</span> {outcome.error} · {at}
    </>
  );
}

function DownloadPem({ pem, name }: { pem: string; name: string }) {
  return (
    <a
      className="btn link"
      href={`data:application/x-pem-file;charset=utf-8,${encodeURIComponent(pem)}`}
      download={`${name}.pem`}
    >
      Download
    </a>
  );
}

/** The app registration, the address, and how the issuer signs in. */
function EmailProviderEditor({
  settings,
  onSaved,
}: {
  settings: EmailProviderSettings | null;
  onSaved: (s: EmailProviderSettings) => void;
}) {
  const [from, setFrom] = useState(settings?.from ?? '');
  const [tenantId, setTenantId] = useState(settings?.tenantId ?? '');
  const [clientId, setClientId] = useState(settings?.clientId ?? '');
  const [signInWith, setSignInWith] = useState<EmailProviderSignIn>(settings?.signInWith ?? 'certificate');
  const [clientSecret, setClientSecret] = useState('');
  const [secretExpires, setSecretExpires] = useState('');
  const [ownKey, setOwnKey] = useState('');
  const [ownCert, setOwnCert] = useState('');
  const [rotate, setRotate] = useState(false);
  const [enabled, setEnabled] = useState(settings?.enabled ?? false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setErr(null);
    if (Boolean(ownKey.trim()) !== Boolean(ownCert.trim())) {
      return setErr('Your private key and certificate replace each other as a pair: paste both, or leave both blank to keep the stored ones.');
    }
    setBusy(true);
    try {
      const saved = await saveEmailProvider({
        provider: 'microsoft365',
        from: from.trim(),
        tenantId: tenantId.trim(),
        clientId: clientId.trim(),
        signInWith,
        ...(signInWith === 'client-secret' && clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
        ...(signInWith === 'client-secret' && secretExpires ? { clientSecretExpiresOn: secretExpires } : {}),
        ...(signInWith === 'own-certificate' && ownKey.trim() ? { ownPrivateKey: ownKey.trim(), ownCertificate: ownCert.trim() } : {}),
        ...(signInWith === 'certificate' && rotate ? { rotateCertificate: true } : {}),
        enabled,
      });
      // What was pasted is stored now; blank means "keep it" again.
      setClientSecret('');
      setOwnKey('');
      setOwnCert('');
      setRotate(false);
      onSaved(saved);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="editor">
      {!settings && (
        <p className="hint">
          In Microsoft Entra, register an application for this issuer. Then, in Exchange Online, give it the{' '}
          <code>Application Mail.Send</code> role scoped to the mailbox below (RBAC for Applications), so it can send as
          that address and nothing else. Save here switched off, upload the certificate this issuer generates, test,
          and switch it on.
        </p>
      )}
      <label className="field">
        <span>From address</span>
        <input type="email" value={from} onChange={(e) => setFrom(e.target.value)} placeholder="no-reply@example.com" />
        <em className="hint">A mailbox in your Microsoft 365 that the app registration may send as.</em>
      </label>
      <label className="field">
        <span>Directory (tenant) ID</span>
        <input value={tenantId} onChange={(e) => setTenantId(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" />
      </label>
      <label className="field">
        <span>Application (client) ID</span>
        <input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" />
      </label>
      <label className="field">
        <span>Sign in with</span>
        <select value={signInWith} onChange={(e) => setSignInWith(e.target.value as EmailProviderSignIn)}>
          {(Object.keys(SIGN_IN_LABEL) as EmailProviderSignIn[]).map((m) => (
            <option key={m} value={m}>
              {SIGN_IN_LABEL[m]}
            </option>
          ))}
        </select>
        <em className="hint">
          {signInWith === 'certificate'
            ? 'This issuer generates a key pair. Its private key never leaves this issuer; you upload the certificate under Certificates & secrets.'
            : signInWith === 'own-certificate'
              ? 'A certificate your Entra administrator already uploaded, with its private key (RSA, 2048 bits or more, unencrypted).'
              : 'A client secret from Certificates & secrets. It expires, and mail stops when it does.'}
        </em>
      </label>
      {signInWith === 'client-secret' && (
        <>
          <label className="field">
            <span>{settings?.clientSecretSet ? 'Client secret (stored — paste to replace)' : 'Client secret'}</span>
            <input type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} autoComplete="off" />
          </label>
          <label className="field">
            <span>Client secret expires</span>
            <input type="date" value={secretExpires} onChange={(e) => setSecretExpires(e.target.value)} />
            <em className="hint">As Entra shows it. Optional; it is when mail would stop.</em>
          </label>
        </>
      )}
      {signInWith === 'own-certificate' && (
        <>
          <label className="field">
            <span>{settings?.signInWith === 'own-certificate' ? 'Private key (stored — paste to replace)' : 'Private key (PEM)'}</span>
            <textarea rows={4} value={ownKey} onChange={(e) => setOwnKey(e.target.value)} placeholder="-----BEGIN PRIVATE KEY-----" />
            <em className="hint">Stored in this issuer&apos;s own database and never shown again.</em>
          </label>
          <label className="field">
            <span>Certificate (PEM)</span>
            <textarea rows={4} value={ownCert} onChange={(e) => setOwnCert(e.target.value)} placeholder="-----BEGIN CERTIFICATE-----" />
          </label>
        </>
      )}
      {signInWith === 'certificate' && settings?.signInWith === 'certificate' && !settings.certificate?.next && (
        <label className="toggle">
          <input type="checkbox" checked={rotate} onChange={(e) => setRotate(e.target.checked)} />
          <span>
            <strong>Make a new certificate now</strong>
            <em className="hint">
              Otherwise one is made by the first save in the 30 days before the current one expires. The current one keeps
              working until the new one is uploaded.
            </em>
          </span>
        </label>
      )}
      <label className="toggle">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        <span>
          <strong>Send this issuer&apos;s mail through it</strong>
          <em className="hint">Can be switched on once the sign-in test passes. Off, mail goes from the platform&apos;s address.</em>
        </span>
      </label>
      {err && <p className="error">{err}</p>}
      <div className="row">
        <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
          {busy ? 'Saving…' : settings ? 'Save changes' : 'Save'}
        </button>
      </div>
    </div>
  );
}

function EmailProviderRemove({ onRemoved }: { onRemoved: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      {err && <p className="error">{err}</p>}
      <div className="row">
        <button
          type="button"
          className="btn danger"
          disabled={busy}
          onClick={() =>
            void (async () => {
              if (!window.confirm('Remove the email provider? Its credential is deleted, and mail goes from the platform’s address again.')) return;
              setBusy(true);
              setErr(null);
              try {
                await removeEmailProvider();
                await onRemoved();
              } catch (e) {
                setErr(e instanceof Error ? e.message : String(e));
              } finally {
                setBusy(false);
              }
            })()
          }
        >
          Remove email provider
        </button>
      </div>
    </>
  );
}
