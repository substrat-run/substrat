import { Centered, Card } from '../primitives';

export function Setup() {
  return (
    <Centered>
      <Card title="Waiting for administrator setup">
        <p className="muted">Only the person who installed this app or, if they have left, the current owner can finish setup. If that’s you, open the app in the dashboard and save the admin email and password under Settings → Environment.</p>
        <p className="muted">Otherwise, contact the installer. Refresh this page when setup is complete.</p>
      </Card>
    </Centered>
  );
}
