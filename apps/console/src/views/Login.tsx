import { Button, Card } from '../components';
import { returnHere, signIn } from '../lib/auth';

/**
 * The card a signed-out visit waits at. It normally redirects straight to the OIDC flow
 * without rendering anything local (App.tsx hands off on load); this renders after a failed
 * round-trip (`?error=auth`), where auto-redirecting again could loop, and right after signing
 * out, where it would undo the sign-out. Real auth still gates EXPOSING the console
 * (control-plane.md §6): the control plane refuses every request without a session.
 */
export function Login() {
  const failed = new URLSearchParams(window.location.search).get('error') === 'auth';

  return (
    <div style={{ display: 'grid', placeItems: 'center', height: '100vh', background: 'var(--surface-page)' }}>
      <Card title="Substrat control plane" description="Staff sign-in — cross-tenant reach, so real auth gates the door (§6).">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, width: 320, marginTop: 4 }}>
          {failed ? (
            <span style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>
              Sign-in did not complete. Please try again.
            </span>
          ) : (
            <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>You’re signed out.</span>
          )}
          <Button onClick={() => (failed ? signIn() : signIn({ ...returnHere(), prompt: 'select_account' }))}>
            {failed ? 'Sign in' : 'Sign in again'}
          </Button>
        </div>
      </Card>
    </div>
  );
}
