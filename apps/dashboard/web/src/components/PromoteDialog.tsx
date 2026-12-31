import { useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Checkbox, Dialog } from '@substrat-run/ui/wa';
import { connectorNote, delegationNote, issuerScopeNote, grantShapeHolderNotes, offerNote, registryDirection, RESERVED_KEY_MARK, reservationNote, roleHolderNote, type RegistryDirection, type RegistryLike } from '../lib/registry-diff';
import { outstanding, readyToPromote, type Acks, type Checkpoint, type PermissionSection, type Unverifiable } from '../lib/promote-review';
import { ExportBreakAck } from './ExportBreakAck';
import { PromoteMigrations } from './PromoteMigrations';
import { MonoTag, Pill } from './ui';

/**
 * The promote checkpoint (#1677): what a promotion changes, and one acknowledgement per
 * kind of change, ticked by the person on its own.
 *
 * It replaces `window.confirm`, which could show only two digests and then acknowledged
 * BOTH kinds on one OK whichever of them had moved. The decisions live in
 * `lib/promote-review.ts`; this file only draws a `Checkpoint` and hands back the boxes
 * that were ticked. It is mounted per round (keyed), so a new checkpoint never inherits
 * a tick from the last one.
 *
 * A box exists only for a kind the checkpoint carries and has not already had acknowledged,
 * so there is no control by which an acknowledgement could be given for a change that was
 * not shown.
 */
export function PromoteDialog({
  slug,
  servingLabel,
  incomingLabel,
  checkpoint,
  onAnswer,
}: {
  slug: string;
  /** The version `prod` serves now, or null when nothing does. */
  servingLabel: string | null;
  incomingLabel: string;
  checkpoint: Checkpoint;
  /** The boxes ticked, or null if the person backed out. */
  onAnswer: (answer: Acks | null) => void;
}) {
  const [permissionTicked, setPermissionTicked] = useState(false);
  const [migrationTicked, setMigrationTicked] = useState(false);
  const [exportBreakTicked, setExportBreakTicked] = useState(false);
  const [withoutCopyTicked, setWithoutCopyTicked] = useState(false);
  const [copySkippedTicked, setCopySkippedTicked] = useState(false);
  const [noCopyTicked, setNoCopyTicked] = useState(false);
  const left = outstanding(checkpoint);
  const ready = readyToPromote(left, {
    permission: permissionTicked, migration: migrationTicked, exportBreak: exportBreakTicked, copyFailed: withoutCopyTicked, copySkipped: copySkippedTicked, noCopy: noCopyTicked,
  });

  const answer = (): Acks => ({
    ...(left.permission && permissionTicked ? { permissionChange: true as const } : {}),
    ...(left.migration && migrationTicked ? { migrationChange: true as const } : {}),
    ...(left.exportBreak && exportBreakTicked ? { exportBreak: true as const } : {}),
    ...(left.copyFailed && withoutCopyTicked ? { withoutCopy: true as const } : {}),
    ...(left.copySkipped && copySkippedTicked && checkpoint.copySkipped ? { copySkipped: checkpoint.copySkipped.installs.map((x) => x.scopeId) } : {}),
    ...(left.noCopy && noCopyTicked && checkpoint.noCopy ? { noCopy: checkpoint.noCopy.counts } : {}),
  });

  return (
    <Dialog
      open
      width={640}
      title={`Promote ${incomingLabel} to prod`}
      description={`${slug} serves ${servingLabel ?? 'no version'} in prod now. This promotion changes it — read each change, then acknowledge it.`}
      confirmLabel="Promote"
      confirmDisabled={!ready}
      onConfirm={() => onAnswer(answer())}
      onCancel={() => onAnswer(null)}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18, maxHeight: '60vh', overflowY: 'auto' }}>
        {checkpoint.reviewMoved && (
          <div role="status" style={{ ...muted, color: 'var(--status-warning-fg)' }}>
            Prod changed while you were reviewing this promotion, so what it would apply changed too. This is the review as it stands
            now — read it again; nothing you ticked before carries over.
          </div>
        )}
        {checkpoint.permission && (
          <Section title="Permission changes">
            <PermissionBody section={checkpoint.permission} servingLabel={servingLabel} incomingLabel={incomingLabel} />
            {left.permission ? (
              <Checkbox
                label="I have read the permission changes and acknowledge them"
                checked={permissionTicked}
                onChange={setPermissionTicked}
              />
            ) : (
              <Acknowledged />
            )}
          </Section>
        )}
        {checkpoint.migration && (
          <Section title="Migration changes">
            <PromoteMigrations section={checkpoint.migration} />
            {left.migration ? (
              <Checkbox
                label="I acknowledge the migration change"
                description="Acknowledged separately from the permission changes — one does not cover the other."
                checked={migrationTicked}
                onChange={setMigrationTicked}
              />
            ) : (
              <Acknowledged />
            )}
          </Section>
        )}
        {checkpoint.exportBreak && (
          <ExportBreakAck
            section={checkpoint.exportBreak}
            outstanding={left.exportBreak}
            ticked={exportBreakTicked}
            onTick={setExportBreakTicked}
          />
        )}
        {checkpoint.copyFailed && (
          <Section title="The safety copy failed">
            <div style={muted}>{checkpoint.copyFailed.summary}</div>
            {left.copyFailed ? (
              <Checkbox
                label="Release it without a copy"
                description="The data is changed with no copy of it from before this version. To try the copy again instead, cancel and promote again."
                checked={withoutCopyTicked}
                onChange={setWithoutCopyTicked}
              />
            ) : (
              <Acknowledged>You agreed to release without a copy.</Acknowledged>
            )}
          </Section>
        )}
        {checkpoint.copySkipped && (
          <Section title="No safety copy of these installs">
            <div style={muted}>{checkpoint.copySkipped.summary}</div>
            <ul style={{ ...muted, margin: 0, paddingLeft: 18 }}>
              {checkpoint.copySkipped.installs.map((x) => (
                <li key={x.scopeId}>
                  <span style={mono}>{x.scopeId}</span>: {x.reason}
                </li>
              ))}
            </ul>
            {left.copySkipped ? (
              <Checkbox
                label={`Release it without a copy of ${checkpoint.copySkipped.installs.length === 1 ? 'this install' : `these ${checkpoint.copySkipped.installs.length} installs`}`}
                description="Their data is changed with no copy of it from before this version. Releasing it is how such an install is served from its data again."
                checked={copySkippedTicked}
                onChange={setCopySkippedTicked}
              />
            ) : (
              <Acknowledged>You agreed to release without a copy of these installs.</Acknowledged>
            )}
          </Section>
        )}
        {checkpoint.noCopy && (
          <Section title="Installs that get no safety copy">
            {checkpoint.noCopy.changed && (
              <div role="status" style={{ ...muted, color: 'var(--status-warning-fg)' }}>
                The numbers changed since you agreed. Nothing was released.
              </div>
            )}
            <div style={muted}>This version changes the database, and some installs it changes get no safety copy.</div>
            {left.noCopy ? (
              <Checkbox
                label={`Release it without a copy of ${noCopyCounts(checkpoint.noCopy.counts)}`}
                description="Their data is changed with no copy of it from before this version. If there are more by the time it is released, you are asked again."
                checked={noCopyTicked}
                onChange={setNoCopyTicked}
              />
            ) : (
              <Acknowledged>You agreed to release without a copy of {noCopyCounts(checkpoint.noCopy.counts)}.</Acknowledged>
            )}
          </Section>
        )}
      </div>
    </Dialog>
  );
}

const noCopyCounts = ({ installs, teams }: { installs: number; teams: number }): string =>
  `${installs} ${installs === 1 ? 'install' : 'installs'} in ${teams} ${teams === 1 ? 'team' : 'teams'}`;

const muted: CSSProperties = { fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 };
const mono: CSSProperties = { fontFamily: 'var(--font-mono)', fontSize: 12 };

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>{title}</div>
      {children}
    </section>
  );
}

function Acknowledged({ children = 'Acknowledged.' }: { children?: ReactNode }) {
  return <div style={{ fontSize: 12.5, color: 'var(--status-success-fg)' }}>{children}</div>;
}

const UNVERIFIABLE: Record<Unverifiable, (serving: string | null, incoming: string) => string> = {
  'serving-has-no-registry': (serving) =>
    `The version prod serves${serving ? ` (${serving})` : ''} carries no permission registry — it was pushed before registries were kept — so nothing here can be compared against it.`,
  'incoming-has-no-registry': (_serving, incoming) =>
    `${incoming} carries no permission registry — it was pushed before registries were kept, or declares no permissions — so nothing here can be compared.`,
  'neither-has-a-registry': () =>
    'Neither the version prod serves nor the one being promoted carries a permission registry, so nothing here can be compared.',
};

const DIRECTION: Record<Exclude<RegistryDirection, 'none'>, string> = {
  adds: 'This promotion only adds permissions. Nothing is removed.',
  removes: 'This promotion only removes permissions. Nothing is added.',
  mixed: 'This promotion adds, removes or re-words permissions.',
};

function PermissionBody({ section, servingLabel, incomingLabel }: { section: PermissionSection; servingLabel: string | null; incomingLabel: string }) {
  if (section.kind === 'unverifiable') {
    return (
      <div style={muted}>
        {UNVERIFIABLE[section.why](servingLabel, incomingLabel)} The permission surface may have changed, and this dialog cannot show
        how. Promoting means accepting that.
      </div>
    );
  }
  if (section.kind === 'server-reported') {
    return (
      <div style={muted}>
        The registry reports that the permission surface differs{section.digests ? <> (<span style={mono}>{section.digests}</span>)</> : null},
        but no per-permission difference could be drawn. Promoting means accepting a change this dialog cannot show.
      </div>
    );
  }
  const { diff, from, to } = section;
  const direction = registryDirection(diff);
  const describe = (reg: RegistryLike, key: string) => reg.permissions.find((p) => p.key === key)?.description;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {direction !== 'none' && <div style={{ ...muted, color: 'var(--text-primary)' }}>{DIRECTION[direction]}</div>}
      {diff.addedKeys.length > 0 && (
        <Group label="New permissions" kind="info">
          {diff.addedKeys.map((k) => (
            <KeyLine
              key={k}
              k={k}
              note={diff.reservedAddedKeys.includes(k) ? `${describe(to, k) ?? ''} (${RESERVED_KEY_MARK})`.trim() : describe(to, k)}
            />
          ))}
        </Group>
      )}
      {diff.removedKeys.length > 0 && (
        <Group label="Removed permissions" kind="danger">
          {diff.removedKeys.map((k) => (
            <KeyLine key={k} k={k} note={describe(from, k)} />
          ))}
        </Group>
      )}
      {diff.changedKeys.length > 0 && (
        <Group label="Description changed" kind="warning">
          {diff.changedKeys.map((k) => (
            <KeyLine key={k} k={k} note={`“${describe(from, k) ?? ''}” → “${describe(to, k) ?? ''}”`} />
          ))}
        </Group>
      )}
      {diff.reservationChanges.length > 0 && (
        <Group label="Reservation changed" kind="warning">
          {diff.reservationChanges.map((c) => (
            <KeyLine key={c.key} k={c.key} note={reservationNote(c)} />
          ))}
        </Group>
      )}
      {diff.roleChanges.length > 0 && (
        <Group label="Roles" kind="neutral">
          {diff.roleChanges.map((r) => {
            const held = roleHolderNote(r);
            return (
              <ShapeLine
                key={r.key}
                name={r.key}
                added={r.added}
                removed={r.removed}
                notes={held ? [held] : []}
                status={r.isNew ? 'new role' : r.isGone ? 'role removed' : r.added.length > 0 ? 'role widened' : r.holder ? 'role holder changed' : 'role narrowed'}
                kind={r.isGone ? 'neutral' : r.added.length > 0 || r.isNew || r.holder ? 'warning' : 'neutral'}
              />
            );
          })}
        </Group>
      )}
      {diff.grantChanges.length > 0 && (
        <Group label="Entity grant shapes" kind="neutral">
          {diff.grantChanges.map((g) => (
            <ShapeLine
              key={g.entityType}
              name={g.entityType}
              added={g.added}
              removed={g.removed}
              notes={grantShapeHolderNotes(g)}
              status={g.isNew ? 'new shape' : g.isGone ? 'shape removed' : g.added.length > 0 ? 'shape widened' : 'shape narrowed'}
              kind={g.isGone ? 'neutral' : g.added.length > 0 || g.isNew ? 'warning' : 'neutral'}
            />
          ))}
        </Group>
      )}
      {diff.delegationChanges.length > 0 && (
        <Group label="Apps acting for a person" kind="warning">
          {diff.delegationChanges.map((c) => (
            <KeyLine key={c.actor} k={c.actor} note={delegationNote(c)} />
          ))}
        </Group>
      )}
      {diff.offerChanges.length > 0 && (
        <Group label="Apps bound for a contract" kind="warning">
          {diff.offerChanges.map((c) => (
            <KeyLine key={c.contract} k={c.contract} note={offerNote(c)} />
          ))}
        </Group>
      )}
      {diff.connectorChanges.length > 0 && (
        <Group label="Connectors" kind="warning">
          {diff.connectorChanges.map((c) => (
            <KeyLine key={c.provider} k={c.provider} note={connectorNote(c)} />
          ))}
        </Group>
      )}
      {diff.issuerScopeChanges.length > 0 && (
        <Group label="Machine client at the team auth-server" kind="warning">
          {diff.issuerScopeChanges.map((c) => (
            <KeyLine key={c.scope} k={c.scope} note={issuerScopeNote(c)} />
          ))}
        </Group>
      )}
    </div>
  );
}

function Group({ label, kind, children }: { label: string; kind: 'info' | 'danger' | 'warning' | 'neutral'; children: ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div>
        <Pill kind={kind}>{label}</Pill>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingLeft: 4 }}>{children}</div>
    </div>
  );
}

function KeyLine({ k, note }: { k: string; note?: string | undefined }) {
  return (
    <div style={{ display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap' }}>
      <span style={mono}>{k}</span>
      {note && <span style={{ ...muted, fontSize: 12 }}>{note}</span>}
    </div>
  );
}

function ShapeLine({
  name,
  added,
  removed,
  notes = [],
  status,
  kind,
}: {
  name: string;
  added: string[];
  removed: string[];
  /** #2082: what the change does to people who already hold the shape. */
  notes?: string[];
  status: string;
  kind: 'warning' | 'neutral';
}) {
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      <Pill kind={kind}>{status}</Pill>
      <MonoTag>{name}</MonoTag>
      {added.map((p) => (
        <span key={`+${p}`} style={{ ...mono, color: 'var(--status-info-fg)' }}>
          +{p}
        </span>
      ))}
      {removed.map((p) => (
        <span key={`-${p}`} style={{ ...mono, color: 'var(--status-danger-fg)' }}>
          −{p}
        </span>
      ))}
      {notes.map((n) => (
        <span key={n} style={{ flexBasis: '100%', color: 'var(--text-secondary)' }}>
          {n}
        </span>
      ))}
    </div>
  );
}
