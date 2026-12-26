/**
 * A request path in every form a router could read it, so a check made on the path and the route the
 * router then matches cannot read two different paths. Hono matches the path its `getPath` decodes
 * (`decodeURI`, with `%25` kept escaped); a check that compared the path as sent would see an escaped
 * letter where the route sees the letter.
 *
 * Framework-free and importing nothing, so the platform's own routes module (bundled into an upload)
 * and the wire gate read paths the same way.
 */

/** Decode `path` with `decoder`, skipping any run of escapes it cannot decode: Hono's `tryDecode`. */
function tryDecode(path: string, decoder: (text: string) => string): { text: string; failed: boolean } {
  try {
    return { text: decoder(path), failed: false };
  } catch {
    const text = path.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
      try {
        return decoder(run);
      } catch {
        return run;
      }
    });
    return { text, failed: true };
  }
}

/** Empty and `.` segments dropped and `..` resolved, as a lenient router could read the path. */
export function collapsedPath(path: string): string {
  const segments: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '..') segments.pop();
    else if (segment !== '' && segment !== '.') segments.push(segment);
  }
  return `/${segments.join('/')}`;
}

/** {@link pathForms}' answer. */
export interface PathForms {
  /** The path as sent, as the router decodes it, and decoded fully, each also collapsed. */
  readonly forms: readonly string[];
  /** Whether some escape in the path could not be decoded, so a reader cannot be sure which path it names. */
  readonly undecodable: boolean;
}

/**
 * Every form of `pathname` (a URL's pathname, as sent): as sent, decoded as the router decodes it,
 * decoded fully, and each of those with empty and dot segments collapsed. A check asks whether ANY
 * form is the one it guards, so the stricter reading wins.
 */
export function pathForms(pathname: string): PathForms {
  const routed = tryDecode(pathname.includes('%25') ? pathname.replace(/%25/g, '%2525') : pathname, decodeURI);
  const full = tryDecode(pathname, decodeURIComponent);
  const forms = new Set<string>();
  for (const form of [pathname, routed.text, full.text]) {
    forms.add(form);
    forms.add(collapsedPath(form));
  }
  return { forms: [...forms], undecodable: routed.failed || full.failed };
}
