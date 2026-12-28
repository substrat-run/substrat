import { permissionsSections, type PermissionsSectionTree } from '@substrat-run/model-view';
import type { ReactNode } from 'react';
import type { InstallReview } from '../lib/api';

/** `PERMISSIONS.md`'s section titles and column headers, in the words of the person installing. */
const WORDS: Record<string, string> = {
  Registry: 'Permissions',
  Coverage: 'Which roles can do what',
  'Entity-narrowed grant shapes': 'Access to single records',
  'System-held roles': 'Roles the platform holds',
  Key: 'Permission',
  Description: 'What it allows',
  'Declared by': 'From',
  'Reserved to a system principal': 'Only the platform',
  'Held by': 'Roles',
  'Entity type': 'Kind of record',
  'Permissions granted per entity': 'Can be given on one record',
  'Given on arrival, topped up when it grows': 'Given automatically',
  'Taken back from existing holders (a direct grant on the same entity included)': 'Taken away from people who have it, even if given by hand',
  'Bound by a link: whoever holds this key on the record may invite its person, or unbind them': 'Lets its holder invite or unlink the record’s person',
};
const word = (text: string) => WORDS[text] ?? text;

const NOT_BY_HAND = '; direct grants cannot give these keys';
/** What "Given automatically" says, sentence for sentence. */
const ARRIVAL: Record<string, string> = {
  'no — shared': 'No, only when it is shared',
  'yes — holders given it from now on': 'Yes, to people given this access from now on',
  'yes — live holders of current or retired keys here': 'Yes, to everyone who already holds this access or an earlier form of it',
  'yes — the entity id is the principal': 'Yes, to the person the record is',
};
/** To whom, and what may not be done: nothing of the cell is dropped, and words not listed stay as written. */
function arrival(text: string): string {
  const restricted = text.endsWith(NOT_BY_HAND);
  const rest = restricted ? text.slice(0, -NOT_BY_HAND.length) : text;
  const named = /^yes — (`.+`) names the principal$/.exec(rest);
  const said = named ? `Yes, to the person the record names in ${named[1]}` : ARRIVAL[rest];
  if (!said) return text;
  return restricted ? `${said}. It cannot be given by hand.` : said;
}

/** The plane's names for what it could not read. A name not listed here is shown as it is. */
const UNREAD: Record<string, string> = {
  manifest: 'everything it declares',
  registry: 'its permissions',
  ownerGrants: 'what you get',
  outbound: 'the sites it connects to',
  connectors: 'the services it connects to',
  publicRead: 'what it reads on the web',
  dependencies: 'the apps it uses',
  calls: 'the apps it uses',
  people: 'where it takes its people from',
  'model.contracts': 'what it shares with other apps',
};

const muted = { color: 'var(--text-tertiary)' } as const;
const mono = { fontFamily: 'var(--font-mono)', overflowWrap: 'anywhere' } as const;
const plain = { margin: 0, paddingLeft: 16 } as const;
const summary = { cursor: 'pointer', fontWeight: 600, color: 'var(--text-primary)' } as const;

const size = (bytes: number) => (bytes >= 1024 * 1024 ? `${Math.round((bytes / 1024 / 1024) * 10) / 10} MB` : `${Math.ceil(bytes / 1024)} KB`);

/**
 * What an install review says an app asks of the team (D-84, #3614, plugin-listing.md §5), drawn the
 * same on the install form and on the move to a newer major: what reaches beyond the app, what the
 * installer gets, the roles, and then the full tables, folded. The permission half is
 * `PERMISSIONS.md`'s own tables, split with `permissionsSections`. A part with nothing in it is left
 * out; one that could not be read is named.
 */
export function InstallReviewFacts({ review: r }: { review: InstallReview }) {
  const sections = r.permissionsMd === null ? [] : permissionsSections(r.permissionsMd);
  const section = (title: string) => sections.find((s) => s.title.split(' — ')[0] === title);
  const [registry, roles, coverage, grants] = ['Registry', 'Roles', 'Coverage', 'Entity-narrowed grant shapes'].map(section);
  const reaches = r.outbound.length > 0 || r.connectors.length > 0 || r.publicReadMaxBytes !== null || r.apps.length > 0;
  const other = [
    ...r.registry,
    ...r.contracts.map((c) => ({ name: `contracts: ${c.name}`, rows: c.rows })),
    ...(r.dependencies.length ? [{ name: 'dependencies', rows: r.dependencies }] : []),
    ...(r.connectors.length ? [{ name: 'connectors', rows: r.connectors.map((c) => c.detail) }] : []),
  ];
  const nothing = !reaches && r.ownerGrants.length === 0 && sections.length === 0 && other.length === 0 && r.migrations === 0;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12.5, lineHeight: 1.6 }}>
      {r.unreadable.length > 0 && (
        <div role="alert" style={{ color: 'var(--status-danger-fg)' }}>
          Could not be read, so not shown here: {r.unreadable.map((n) => UNREAD[n] ?? n).join(', ')}. That does not mean there is nothing.
        </div>
      )}
      {r.permissionsMd === null && !r.unreadable.includes('registry') && <div>This version does not record its permissions, so they cannot be shown.</div>}

      {reaches && (
        <Group title="Reaches beyond this app">
          {r.outbound.length > 0 && (
            <Fact label="Connects to these sites">
              <ul style={plain}>{r.outbound.map((host) => <li key={host} style={mono}>{host}</li>)}</ul>
            </Fact>
          )}
          {r.connectors.length > 0 && (
            <Fact label="Connects to these services">
              <ul style={plain}>
                {r.connectors.map((c) => (
                  <li key={c.detail}>
                    <strong style={{ fontWeight: 600 }}>{c.name}</strong>
                    {c.description && ` · ${c.description}`}
                    <div style={muted}>
                      {c.asks.length > 0 && <div>You give it: {c.asks.join(', ')}.</div>}
                      {c.readable.length > 0 && <div>The app’s own code can read: {c.readable.join(', ')}.</div>}
                      {c.typedHost && <div>It may call the server whose address you type in.</div>}
                    </div>
                  </li>
                ))}
              </ul>
            </Fact>
          )}
          {r.publicReadMaxBytes !== null && <div>May read any public web address, up to {size(r.publicReadMaxBytes)} at a time.</div>}
          {r.apps.length > 0 && (
            <Fact label="Uses these apps">
              <ul style={plain}>
                {r.apps.map((a) => (
                  <li key={a.app}>
                    <span style={mono}>{a.app}</span>
                    {a.people && ' and takes its list of people from it'}
                  </li>
                ))}
              </ul>
            </Fact>
          )}
        </Group>
      )}

      {r.ownerGrants.length > 0 && (
        <Group title="Whoever installs it gets">
          <ul style={plain}>
            {r.ownerGrants.map((g) => (
              <li key={g.key}>
                {g.description && `${g.description} `}
                <code style={{ ...mono, ...(g.description ? muted : {}) }}>{g.key}</code>
              </li>
            ))}
          </ul>
        </Group>
      )}

      {roles && (
        <Group title="Roles">
          <Tables section={roles} />
        </Group>
      )}

      {grants && <Folded section={grants} />}
      {registry && <Folded section={registry} />}
      {coverage && <Folded section={coverage} />}

      {r.migrations === null ? (
        <div>Its database changes cannot be shown here.</div>
      ) : (
        r.migrations > 0 && <div>Sets up its database in {r.migrations} step{r.migrations === 1 ? '' : 's'}.</div>
      )}

      {other.length > 0 && (
        <details>
          <summary style={summary}>Technical details</summary>
          {other.map((part) => (
            <Fact key={part.name} label={part.name}>
              <ul style={plain}>{part.rows.map((row) => <li key={row} style={mono}>{row}</li>)}</ul>
            </Fact>
          ))}
        </details>
      )}

      {nothing && r.permissionsMd !== null && r.unreadable.length === 0 && <div>It asks for nothing that needs a look.</div>}
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{title}</div>
      {children}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div style={{ color: 'var(--text-secondary)' }}>{label}</div>
      {children}
    </div>
  );
}

/** One section of the permission half, closed until asked for, with how many rows it holds. */
function Folded({ section }: { section: PermissionsSectionTree }) {
  return (
    <details>
      <summary style={summary}>
        {word(section.title.split(' — ')[0]!)} ({rowsOf(section.body).rows.length})
      </summary>
      <Tables section={section} />
    </details>
  );
}

/** A section's table and its sub-sections'. */
function Tables({ section }: { section: PermissionsSectionTree }) {
  return (
    <>
      <Table body={section.body} />
      {section.subsections.map((sub) => (
        <div key={sub.title} style={{ marginTop: 8 }}>
          <div style={{ color: 'var(--text-secondary)' }}>{word(sub.title.split(' — ')[0]!)}</div>
          <Table body={sub.body} />
        </div>
      ))}
    </>
  );
}

/** The one markdown table of a section's body: its header and its rows, the separator dropped. */
function rowsOf(body: string): { header: string[]; rows: string[][] } {
  const [header = [], , ...rows] = body
    .split('\n')
    .filter((l) => l.startsWith('|'))
    .map((l) => l.replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replaceAll('\\|', '|')));
  return { header, rows };
}

function Table({ body }: { body: string }) {
  const { header, rows } = rowsOf(body);
  if (header.length === 0) return null;
  const cell = { textAlign: 'left', verticalAlign: 'top', padding: '4px 8px', borderBottom: '1px solid var(--border-subtle)' } as const;
  const shown = (column: string, text: string) => inline(column === 'Given on arrival, topped up when it grows' ? arrival(text) : text);
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12 }}>
        <thead>
          <tr>{header.map((h) => <th key={h} scope="col" style={{ ...cell, ...muted, fontWeight: 500 }}>{word(h)}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r) => <tr key={r.join('|')}>{r.map((c, i) => <td key={header[i]} style={cell}>{shown(header[i]!, c)}</td>)}</tr>)}
        </tbody>
      </table>
    </div>
  );
}

/** A cell's backticked spans as code, the rest as text. A key or a role breaks only where it cannot fit. */
const inline = (text: string): ReactNode[] =>
  text.split('`').map((part, i) => (i % 2 === 1 ? <code key={i} style={{ ...mono, overflowWrap: 'break-word' }}>{part}</code> : part));
