/**
 * The site's table of contents, in one place.
 *
 * This lives outside `config.mts` because it has a second reader: the llms.txt
 * emitter (#751) walks this same structure to build the machine-readable index.
 * A page added to the sidebar is therefore in `llms.txt` by construction, and a
 * page that is *not* in the sidebar is not a page — which is what
 * `--check` asserts, so the two can never disagree about what the docs contain.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The one page an agent should read before any other — the always-on rules, emitted
 * from `create-substrat`'s AGENTS.md by `pnpm lint:agent-rules`. Named here rather
 * than written twice, because `llms.txt` promotes it above its own index and a
 * silently-renamed page would leave that promotion pointing at a 404.
 */
export const START_HERE = '/guide/agent-rules';

/** The five pages every engine gets, in the same order, so a reader who learns one learns all. */
export function engineSidebar(slug: string, text: string) {
  return {
    text,
    collapsed: true,
    items: [
      { text: 'Overview', link: `/engines/${slug}/` },
      { text: 'Domain model & invariants', link: `/engines/${slug}/model` },
      { text: 'Operations & permissions', link: `/engines/${slug}/surface` },
      { text: 'Events', link: `/engines/${slug}/events` },
      { text: 'Composing & extending', link: `/engines/${slug}/composing` },
    ],
  };
}

/** Where the error-code pages live, relative to this file. */
const ERRORS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../errors');

/**
 * One page per problem code, read from the directory rather than listed by hand. The pages
 * are emitted from the closed taxonomy (`pnpm lint:problem-codes`, #113), so the directory is
 * the code list: a code the registry gains reaches the nav and `llms.txt` with its page.
 * Sorted by file name, because a reader holding a `code` looks it up by name.
 */
function errorCodePages(): { text: string; link: string }[] {
  if (!existsSync(ERRORS_DIR)) return [];
  return readdirSync(ERRORS_DIR)
    .filter((f) => f.endsWith('.md') && f !== 'index.md')
    .sort()
    .map((file) => {
      const slug = file.replace(/\.md$/, '');
      const raw = readFileSync(join(ERRORS_DIR, file), 'utf8');
      const title = /^title:\s*(.+)$/m.exec(raw)?.[1].trim().replace(/^['"]|['"]$/g, '');
      return { text: title ?? slug, link: `/errors/${slug}` };
    });
}

/** Where the weekly changelog entries live, relative to this file. */
const CHANGELOG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../changelog');

/**
 * The weekly changelog, read from the filesystem rather than listed by hand.
 *
 * Every other section of this file is a curated order — a reader who takes the
 * pages in sequence learns the thing. The changelog is not: it is one page per
 * week, newest first, forever. A hand-maintained list of those would be a second
 * description of a directory listing, which is the exact failure the entries
 * themselves keep reporting. So the directory *is* the list, and an entry added
 * by Monday's digest reaches the nav, `llms.txt` and the markdown twins with
 * nothing else to remember.
 */
export function changelogSidebar() {
  const entries = existsSync(CHANGELOG_DIR)
    ? readdirSync(CHANGELOG_DIR)
        .filter((f) => f.endsWith('.md') && f !== 'index.md')
        .sort()
        .reverse()
    : [];

  const byYear = new Map<string, { text: string; link: string }[]>();
  for (const file of entries) {
    const slug = file.replace(/\.md$/, '');
    const year = slug.slice(0, 4);
    const raw = readFileSync(join(CHANGELOG_DIR, file), 'utf8');
    const title = /^title:\s*(.+)$/m.exec(raw)?.[1].trim().replace(/^['"]|['"]$/g, '');
    byYear.set(year, [
      ...(byYear.get(year) ?? []),
      { text: title ?? slug, link: `/changelog/${slug}` },
    ]);
  }

  const years = [...byYear.keys()].sort().reverse();
  return [
    {
      text: 'Changelog',
      items: [
        { text: 'What this is', link: '/changelog/' },
        // The current year open, everything before it folded away.
        ...years.map((year, i) => ({ text: year, collapsed: i > 0, items: byYear.get(year)! })),
      ],
    },
  ];
}

/**
 * The book (#1401) — the one section of this site meant to be read front to back.
 *
 * Exported on its own, not just inlined into `bookSidebar()`, because it has a
 * second reader: `book.mts` concatenates exactly these chapters, in exactly this
 * order, into the single-file editions. One list, so the printed book and the
 * navigated book can never disagree about what is in it or what order it goes in.
 */
export function bookChapters(): { text: string; link: string }[] {
  return [
    { text: 'How to read this', link: '/book/' },
    { text: '1. Why a substrate at all', link: '/book/01-why-a-substrate' },
    { text: '2. Tenants, scopes, and one database each', link: '/book/02-tenants-and-scopes' },
    { text: '3. The path of one request', link: '/book/03-one-request' },
    { text: '4. What a handler can and cannot do', link: '/book/04-inside-an-operation' },
    { text: '5. The life of one event', link: '/book/05-one-event' },
    { text: '6. Permissions and identity', link: '/book/06-permissions-and-identity' },
    { text: '7. Published modules, apps, composition', link: '/book/07-engines-and-verticals' },
    { text: '8. Apps made of other apps', link: '/book/08-apps-made-of-apps' },
    { text: '9. Screens', link: '/book/09-screens' },
    { text: '10. The life of one deploy', link: '/book/10-one-deploy' },
    { text: '11. The two clocks', link: '/book/11-the-two-clocks' },
    { text: '12. Seeing what happened', link: '/book/12-seeing-what-happened' },
    { text: '13. The audit trail and the lake', link: '/book/13-audit-and-the-lake' },
    { text: '14. Metering and billing', link: '/book/14-metering-and-billing' },
    { text: '15. Operating it', link: '/book/15-operating-it' },
  ];
}

/**
 * The sidebar on the book's own pages, and nowhere else. The book is offered from the
 * landing page as the ebook rather than sitting in the docs' nav, so a reader in the
 * reference is not handed a fifteen-chapter detour; a reader inside the book sees only
 * its chapters, in order.
 */
export function bookSidebar() {
  return [
    {
      text: 'The book',
      items: bookChapters(),
    },
  ];
}

/** Where the Swedish edition's pages live, relative to this file. */
const SV_BOOK_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../sv/bok');

/**
 * The Swedish title of each English chapter, keyed by the slug both editions share.
 *
 * Keyed rather than listed, so the ORDER is always the English edition's: the Swedish
 * book is a translation of it, not a book of its own. A chapter is translated by adding
 * its file under `sv/bok/` with the same name as the English one — the slug is what the
 * language switch on a chapter page follows to the other edition.
 */
export const SV_CHAPTER_TITLES: Record<string, string> = {
  index: 'Så läser du boken',
  '01-why-a-substrate': '1. Varför ett substrat alls',
  '02-tenants-and-scopes': '2. Tenanter, scopes och en databas var',
  '03-one-request': '3. Vägen för ett anrop',
  '04-inside-an-operation': '4. Vad en hanterare får och inte får göra',
  '05-one-event': '5. En händelses liv',
  '06-permissions-and-identity': '6. Behörigheter och identitet',
  '07-engines-and-verticals': '7. Publicerade moduler, appar och sammansättning',
  '08-apps-made-of-apps': '8. Appar byggda av andra appar',
  '09-screens': '9. Skärmar',
  '10-one-deploy': '10. En driftsättnings liv',
  '11-the-two-clocks': '11. De två klockorna',
  '12-seeing-what-happened': '12. Att se vad som hände',
  '13-audit-and-the-lake': '13. Granskningsloggen och sjön',
  '14-metering-and-billing': '14. Mätning och fakturering',
  '15-operating-it': '15. I drift',
};

/** `/book/05-one-event` → `05-one-event`; the front matter is `index`. */
export const chapterSlug = (link: string, base = '/book/'): string =>
  link.slice(base.length) || 'index';

/**
 * The Swedish edition's chapters (#1401's book, translated): the English list, in the
 * English order, less every chapter not translated yet.
 *
 * A chapter is in when its file exists, so the translation lands one chapter at a
 * time and the sidebar, the EPUB and `llms.txt` follow it with nothing to edit here
 * but the title above. A translated file with no title is a hard failure rather than
 * a slug in the nav.
 */
export function svBookChapters(): { text: string; link: string }[] {
  return bookChapters()
    .map((c) => chapterSlug(c.link))
    .filter((slug) => existsSync(join(SV_BOOK_DIR, `${slug}.md`)))
    .map((slug) => {
      const text = SV_CHAPTER_TITLES[slug];
      if (!text) throw new Error(`sv/bok/${slug}.md is translated but has no Swedish title in SV_CHAPTER_TITLES`);
      return { text, link: slug === 'index' ? '/sv/bok/' : `/sv/bok/${slug}` };
    });
}

/**
 * The sidebar on the Swedish book's pages: its chapters, then the glossary that fixes
 * how every platform term is rendered. The glossary is an appendix of the Swedish
 * edition only, so it is not in `svBookChapters()` — the EPUB carries chapters.
 */
export function svBookSidebar() {
  return [
    {
      text: 'Boken',
      items: [...svBookChapters(), { text: 'Ordlista', link: '/sv/bok/ordlista' }],
    },
  ];
}

export function guideSidebar() {
  return [
    // The guide is three groups a reader takes in order: what Substrat is, how to
    // build on it, how to ship what was built. The two halves of the AI-agent story
    // (`ai-agents` and `ai-guardrails` each call the other "the other half") sit
    // together under Build, right after the agent rules they explain (#1009).
    {
      text: 'Introduction',
      items: [
        { text: 'What is Substrat?', link: '/guide/what-is-substrat' },
        { text: 'Why runtime enforcement?', link: '/guide/why-substrat' },
        { text: 'How Substrat compares', link: '/guide/comparisons' },
        { text: "What Substrat doesn't have (yet)", link: '/guide/what-substrat-lacks' },
        { text: 'FAQ', link: '/guide/faq' },
        { text: 'Architecture', link: '/guide/architecture' },
      ],
    },
    {
      text: 'Build',
      items: [
        { text: 'Getting started', link: '/guide/getting-started' },
        { text: 'Walkthrough: the todo app', link: '/guide/walkthrough-todo' },
        { text: 'Agent rules', link: START_HERE },
        { text: 'The Claude Code plugin', link: '/guide/agent-plugin' },
        { text: 'Building for AI agents', link: '/guide/ai-agents' },
        { text: 'Where AI mistakes stop', link: '/guide/ai-guardrails' },
        { text: 'Running locally', link: '/guide/running-locally' },
        { text: 'Building a platform', link: '/guide/building-a-platform' },
      ],
    },
    {
      text: 'Ship',
      items: [
        { text: 'Deploying an app', link: '/guide/deploying' },
        { text: 'Environments & previews', link: '/guide/environments-and-previews' },
        { text: 'Signing in from outside', link: '/guide/signing-in-from-outside' },
        { text: 'Ask the docs', link: '/guide/support' },
      ],
    },
    {
      text: 'Concepts',
      items: [
        { text: 'Glossary', link: '/concepts/glossary' },
        { text: 'Tenants & scopes', link: '/concepts/tenancy' },
        { text: 'Scope stores', link: '/concepts/scope-stores' },
        { text: 'The platform layer', link: '/concepts/platform' },
        { text: 'Operations & the scope host', link: '/concepts/scope-host' },
        { text: 'Permissions', link: '/concepts/permissions' },
        { text: 'Authentication & identity', link: '/concepts/identity' },
        { text: 'Events & audit', link: '/concepts/events' },
        { text: 'Cross-app communication', link: '/concepts/cross-vertical' },
        { text: 'Snapshots & test copies', link: '/concepts/snapshots' },
        { text: 'The deploy model', link: '/concepts/deploying' },
        { text: 'Reads & scaling', link: '/concepts/reads' },
        { text: 'The model', link: '/concepts/model' },
        { text: 'Lifecycles', link: '/concepts/lifecycle' },
        { text: 'Archive & trash', link: '/concepts/archive-and-trash' },
        { text: 'Attachments & upload links', link: '/concepts/attachments' },
        { text: 'Files at the customer\'s storage', link: '/concepts/files-at-source' },
        { text: 'Modules & the manifest', link: '/concepts/modules' },
        { text: 'What a good API looks like', link: '/concepts/api-design' },
        { text: 'The MCP surface', link: '/concepts/mcp' },
        { text: 'Money', link: '/concepts/money' },
      ],
    },
    {
      text: 'Published modules',
      items: [
        { text: 'What is a published module?', link: '/engines/' },
        engineSidebar('workorder', 'Work orders'),
        engineSidebar('booking', 'Bookings'),
        engineSidebar('invoicing', 'Invoicing'),
        engineSidebar('protocol', 'Protocols'),
        engineSidebar('invites', 'Invites'),
        engineSidebar('absence', 'Absence'),
        engineSidebar('metering', 'Metering'),
        engineSidebar('notifications', 'Notifications'),
        engineSidebar('assistant', 'Assistant'),
      ],
    },
    {
      text: 'Connectors',
      items: [
        { text: 'What is a connector?', link: '/connectors/' },
        { text: 'Scrive (e-signing)', link: '/connectors/scrive' },
        { text: 'Fortnox (accounting)', link: '/connectors/fortnox' },
        { text: 'Planima (facility maintenance)', link: '/connectors/planima' },
        { text: 'WooCommerce (online store)', link: '/connectors/woocommerce' },
        { text: 'Shopify (online store)', link: '/connectors/shopify' },
        { text: 'Stripe (payments)', link: '/connectors/stripe' },
        { text: 'Bolagsverket (company register)', link: '/connectors/bolagsverket' },
        { text: 'Microsoft 365 (mail, documents)', link: '/connectors/microsoft365' },
        { text: 'Inbound mail', link: '/connectors/mail-in' },
        { text: 'iCal calendar (secret address)', link: '/connectors/ics' },
        { text: 'Your own connector', link: '/connectors/your-own' },
      ],
    },
    {
      text: 'Apps',
      items: [
        { text: 'What is an app?', link: '/verticals/' },
        { text: 'Manyfold (headless CMS)', link: '/verticals/manyfold' },
        { text: 'Todo (shared lists)', link: '/verticals/todo' },
        { text: 'ticket0 (support desk)', link: '/verticals/ticket0' },
        { text: 'Tock (measured file loads)', link: '/verticals/tock' },
        { text: 'Notes (a plugin of Todo)', link: '/verticals/notes' },
        { text: 'Start (the homepage dialog)', link: '/verticals/start' },
      ],
    },
    {
      text: 'Elements',
      items: [
        { text: 'Building screens', link: '/elements/' },
        { text: 'Using them in your framework', link: '/elements/frameworks' },
        { text: 'Theming', link: '/elements/theming' },
        { text: 'Web Awesome', link: '/elements/web-awesome' },
      ],
    },
    {
      text: 'Platform',
      items: [
        { text: 'The platform surfaces', link: '/platform/' },
        { text: 'Control plane', link: '/platform/control-plane' },
        { text: 'Console', link: '/platform/console' },
        { text: 'Router', link: '/platform/router' },
        { text: 'Dashboard', link: '/platform/dashboard' },
        { text: 'Setting up an environment', link: '/platform/new-environment' },
      ],
    },
    {
      text: 'Error codes',
      collapsed: true,
      items: [{ text: 'Every error code', link: '/errors/' }, ...errorCodePages()],
    },
    {
      text: 'Package reference',
      items: [
        { text: '@substrat-run/contracts', link: '/reference/contracts' },
        { text: '@substrat-run/model-emit', link: '/reference/model-emit' },
        { text: '@substrat-run/model-view', link: '/reference/model-view' },
        { text: '@substrat-run/kernel', link: '/reference/kernel' },
        { text: '@substrat-run/adapter-sqlite', link: '/reference/adapter-sqlite' },
        { text: '@substrat-run/adapter-cloudflare', link: '/reference/adapter-cloudflare' },
        { text: '@substrat-run/attachment-extractors', link: '/reference/attachment-extractors' },
        { text: '@substrat-run/vertical-host', link: '/reference/vertical-host' },
        { text: '@substrat-run/vertical-auth', link: '/reference/vertical-auth' },
        { text: '@substrat-run/platform-host', link: '/reference/platform-host' },
        { text: '@substrat-run/elements', link: '/reference/elements' },
        { text: '@substrat-run/app-client', link: '/reference/app-client' },
        { text: '@substrat-run/control-plane-api', link: '/reference/control-plane-api' },
        { text: '@substrat-run/control-plane-client', link: '/reference/control-plane-client' },
        { text: '@substrat-run/contract-tests', link: '/reference/contract-tests' },
        { text: '@substrat-run/boundary-lint', link: '/reference/boundary-lint' },
        { text: '@substrat-run/oidc-rp', link: '/reference/oidc-rp' },
        { text: '@substrat-run/dev-issuer', link: '/reference/dev-issuer' },
        { text: '@substrat-run/psl', link: '/reference/psl' },
        { text: '@substrat-run/model-providers', link: '/reference/model-providers' },
        { text: '@substrat-run/cli', link: '/reference/cli' },
        { text: 'create-substrat', link: '/reference/create-substrat' },
      ],
    },
  ];
}

/** One page in the flattened table of contents. */
export interface IndexedPage {
  /** Site-absolute route, no extension: `/concepts/model`, `/engines/workorder/`. */
  link: string;
  /** The sidebar's own words for this page. */
  text: string;
  /** The engine group a nested page sits under, if any: `Work orders`. */
  group?: string;
  /** Source file relative to the docs root: `concepts/model.md`. */
  file: string;
}

export interface IndexedSection {
  text: string;
  pages: IndexedPage[];
}

/** A link's source file. `/engines/workorder/` → `engines/workorder/index.md`. */
export function fileForLink(link: string): string {
  const path = link.replace(/^\//, '');
  return path === '' || path.endsWith('/') ? `${path}index.md` : `${path}.md`;
}

/**
 * The sidebar, flattened to sections of pages. Engine sub-groups collapse into
 * their parent section carrying `group`, because "Work orders › Events" is the
 * name an agent needs — five pages all titled "Events" are not an index.
 */
export function tableOfContents(): IndexedSection[] {
  // Every section the site publishes, not just the guide's — a page missing from
  // here is a page missing from llms.txt, and `lint:llms --check` fails on it.
  const legal = {
    text: 'Legal',
    items: [
      { text: 'Privacy policy', link: '/privacy' },
      { text: 'Terms of service', link: '/terms' },
    ],
  };
  // The Swedish edition gets its own section, named in English like every other line
  // of llms.txt; its pages' own descriptions are Swedish.
  const svBook = { ...svBookSidebar()[0]!, text: 'The book, in Swedish' };
  return [...bookSidebar(), svBook, ...guideSidebar(), ...changelogSidebar(), legal].map((section) => {
    const pages: IndexedPage[] = [];
    for (const item of section.items) {
      if ('link' in item && item.link) {
        pages.push({ link: item.link, text: item.text, file: fileForLink(item.link) });
        continue;
      }
      for (const child of (item as { items: { text: string; link: string }[] }).items) {
        pages.push({
          link: child.link,
          text: child.text,
          group: item.text,
          file: fileForLink(child.link),
        });
      }
    }
    return { text: section.text, pages };
  });
}
