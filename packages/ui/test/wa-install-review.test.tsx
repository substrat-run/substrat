import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { InstallReview } from '../src/wa';

const version = (v: string) => ({ versionId: v, version: v });

describe('the install review as it is drawn', () => {
  it('says what is lost or unreadable before anything else, and marks what is new or gone', () => {
    const html = renderToStaticMarkup(
      <InstallReview
        notice="Read it again."
        review={{ vertical: 'board', version: version('2.0.0'), outbound: ['api.example.com'], migrations: [{ moduleId: 'board', version: '2', discards: { cards: 'the old column goes' } }], unreadable: ['connectors'] }}
        replaces={{ vertical: 'board', version: version('1.0.0'), outbound: ['old.example.com'], migrations: [] }}
      />,
    );
    const first = html.slice(0, html.indexOf('<section>'));
    expect(first).toContain('Read it again.');
    expect(first).toContain('the old column goes');
    expect(first).toContain('This could not be read.');
    expect(html).toMatch(/api\.example\.com<wa-badge[^>]*>New/);
    expect(html).toMatch(/<s>[^<]*old\.example\.com[^<]*<\/s><wa-badge[^>]*>No longer/);
  });

  it('warns about nothing when there is nothing to warn about', () => {
    const html = renderToStaticMarkup(
      <InstallReview review={{ vertical: 'board', version: version('1.0.0'), permissions: { permissions: [], roles: [] }, ownerGrants: [], migrations: [], apps: { declared: true, named: [] }, outbound: [], publicRead: null, connectors: [], unreadable: [] }} />,
    );
    expect(html).not.toContain('wa-callout');
  });
});
