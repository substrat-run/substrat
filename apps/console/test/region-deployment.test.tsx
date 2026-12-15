import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DeploymentDetails } from '../src/views/Regions';

it('distinguishes the bucket root from a prefix and an unreadable region', () => {
  const view = (fleetPrefix: string | null) =>
    renderToStaticMarkup(<DeploymentDetails encrypted deployment={{ fleetPrefix, publicKey: 'signing-key' }} />);
  expect(view('regions/west')).toContain('regions/west');
  expect(view(null)).toContain('Bucket root');
  expect(view(null)).toContain('signing-key');
  const failed = renderToStaticMarkup(<DeploymentDetails encrypted deployment={null} />);
  expect(failed).toContain('Unable to decrypt');
  expect(failed).not.toContain('Bucket root');
});
