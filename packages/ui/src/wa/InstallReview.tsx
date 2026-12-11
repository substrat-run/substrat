import { useEffect, useRef, type CSSProperties } from 'react';
import type {} from '@substrat-run/elements/jsx';
import { installReviewSections, type InstallReviewInput } from '../install-review';
import { Badge } from './display';

export interface InstallReviewProps extends InstallReviewInput {
  /** Said first, over the review, and scrolled to: why it is to be read again, or why nothing was installed. */
  notice?: string;
  style?: CSSProperties;
}

/**
 * What an app does, read before it is installed: who can do what in it, which apps it uses, what it
 * reaches outside and what it changes in its own data, each marked against the version it replaces.
 * Data it deletes and anything that could not be read are said first, then again in their place.
 * It confirms nothing: the screen that shows it owns the button.
 */
export function InstallReview({ notice, style, ...input }: InstallReviewProps) {
  const sections = installReviewSections(input);
  const warned = sections.flatMap((s) => s.lines.filter((l) => l.warn && l.change !== 'gone').map((l) => ({ title: s.title, text: l.text })));
  // The button is under the review, so whoever just pressed it may be looking at the end of it.
  const said = useRef<HTMLDivElement>(null);
  useEffect(() => said.current?.scrollIntoView({ block: 'nearest' }), [notice, input.review]);
  return (
    <div className="ui-install-review" style={style}>
      {notice && (
        <div ref={said} role="alert">
          <wa-callout variant="warning" size="s">
            {notice}
          </wa-callout>
        </div>
      )}
      {warned.length > 0 && (
        <wa-callout variant="danger" size="s">
          <strong>Read this first</strong>
          <ul>
            {warned.map((w, i) => (
              <li key={i}>
                {w.title}: {w.text}
              </li>
            ))}
          </ul>
        </wa-callout>
      )}
      {sections.map((s) => (
        <section key={s.title}>
          <h3>{s.title}</h3>
          <ul>
            {s.lines.map((l, i) => (
              <li key={i} className={l.warn ? 'ui-install-review-warn' : undefined}>
                {l.change === 'gone' ? <s>{l.text}</s> : l.text}
                {l.change && (
                  <Badge status={l.change === 'new' ? 'brand' : 'neutral'} dot={false}>
                    {l.change === 'new' ? 'New' : 'No longer'}
                  </Badge>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
