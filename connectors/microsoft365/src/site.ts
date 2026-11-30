/**
 * A SharePoint site address as the owner gave it, made the one Graph reads — or why it cannot be.
 *
 * What gets pasted is often not the site's address but a sharing link to something in it:
 * `https://acme.sharepoint.com/:f:/s/Team/E…?e=…` (`:f:` a folder, `:w:` a Word file, `:x:`, `:b:`, …).
 * Graph cannot address a site by one, and answers `400 Resource not found for the segment ':f:'`,
 * which names nothing the owner can act on. So a sharing link is refused here, with the site address
 * it points into where the link says it (`/s/<name>` is a `/sites/` site, `/t/<name>` a `/teams/` one).
 * The short forms a link uses are also accepted as a site address on their own: `/s/Team` is
 * `/sites/Team`. The query and fragment are dropped: neither is part of a site's address.
 */
export function normalizeSiteUrl(raw: string): { ok: true; siteUrl: string } | { ok: false; error: string } {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, error: `the SharePoint site URL is not a URL — give the site's address, like https://example.sharepoint.com/sites/Team` };
  }
  if (url.protocol !== 'https:') {
    return { ok: false, error: `the SharePoint site URL must start with https:// — like https://example.sharepoint.com/sites/Team` };
  }
  const segments = url.pathname.split('/').filter((s) => s !== '');
  const short = (kind: string | undefined) => (kind === 's' ? 'sites' : kind === 't' ? 'teams' : undefined);
  if (segments[0] !== undefined && /^:[a-z]+:$/i.test(segments[0])) {
    const kind = short(segments[1]);
    const name = segments[2];
    const site = kind && name ? `https://${url.host}/${kind}/${name}` : `https://${url.host}/sites/<site name>`;
    return {
      ok: false,
      error:
        `that is a sharing link to a file or folder, not the SharePoint site's address — give the site's own address, ${site}` +
        ' (open the site in SharePoint and copy the address up to and including its name)',
    };
  }
  const kind = short(segments[0]);
  if (kind) segments[0] = kind;
  const path = segments.length ? `/${segments.join('/')}` : '';
  return { ok: true, siteUrl: `https://${url.host}${path}` };
}
