import { useEffect, useState } from 'react';
import { principalId as principalIdSchema } from '@substrat-run/contracts';
import type { PrincipalId, TenantId, TenantRole } from '@substrat-run/contracts';
import { Button, Card, Input, Select } from '../components';
import type { Api } from '../lib/api';

/**
 * #4576: give a person one of the team's roles, or take it back, from the control plane. The role is
 * one the team already defines (what a role MEANS is the permission checkpoint, and no route writes
 * that); the person is named by principal id. It is assigned at the team's node, so every scope of the
 * team holds it, and each change is a row in the admin log.
 *
 * There is no list of who holds what: the control plane cannot read a scope's tuples (control-plane.md
 * §7), so the admin log is where a change is seen.
 */

/**
 * The roles a person may be given here. A role held by a system principal (`holder: 'system'`, K-55,
 * #2430) is for a schedule or a peer: the door this card calls would seat a person in it, and every
 * person's door refuses it, so it is never offered.
 */
export const personRoles = (roles: readonly TenantRole[]): TenantRole[] => roles.filter((r) => r.holder !== 'system');

/** The request an entry makes, or why it makes none. */
export function roleAssignmentOf(
  principal: string,
  roleKey: string,
  roles: readonly TenantRole[],
): { assignment: { principalId: PrincipalId; roleKey: string } } | { reason: string } {
  const parsed = principalIdSchema.safeParse(principal.trim());
  if (!parsed.success) return { reason: 'Name the person by their principal id.' };
  if (!personRoles(roles).some((r) => r.key === roleKey)) return { reason: 'Pick a role this team gives to people.' };
  return { assignment: { principalId: parsed.data, roleKey } };
}

export interface RoleAssignmentCardProps {
  api: Api;
  tenantId: TenantId;
  onToast: (title: string, detail?: string, status?: 'success' | 'danger') => void;
}

export function RoleAssignmentCard({ api, tenantId, onToast }: RoleAssignmentCardProps) {
  const [roles, setRoles] = useState<TenantRole[] | null>(null);
  const [roleKey, setRoleKey] = useState('');
  const [principal, setPrincipal] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setRoles(null);
    api
      .listRoles({ tenantId, limit: 100 })
      .then((page) => {
        if (cancelled) return;
        const offered = personRoles(page.entries);
        setRoles(offered);
        setRoleKey(offered[0]?.key ?? '');
      })
      .catch(() => {
        if (!cancelled) setRoles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [api, tenantId]);

  const request = roleAssignmentOf(principal, roleKey, roles ?? []);

  async function change(give: boolean) {
    if (!('assignment' in request)) return;
    setBusy(true);
    try {
      await (give ? api.assignRole(tenantId, request.assignment) : api.unassignRole(tenantId, request.assignment));
      onToast(give ? 'Role given' : 'Role taken back', `${request.assignment.roleKey} · ${request.assignment.principalId}`);
    } catch (e) {
      onToast('Refused', (e as Error).message, 'danger');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title="Roles"
      description="Give a person one of this team's roles, or take it back. It holds in every scope of the team."
      footer="Each change is recorded in the admin log. Who holds a role cannot be listed here yet."
    >
      {roles !== null && roles.length === 0 ? (
        <span style={{ fontSize: 13, color: 'var(--text-placeholder)' }}>This team defines no roles for people.</span>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <Select label="Role" options={(roles ?? []).map((r) => r.key)} value={roleKey} onChange={(e) => setRoleKey(e.target.value)} />
          <Input label="Principal id" mono placeholder="01J…" value={principal} onChange={(e) => setPrincipal(e.target.value)} />
          <div style={{ display: 'flex', gap: 8 }}>
            <Button disabled={busy || !('assignment' in request)} onClick={() => change(true)}>
              Give role
            </Button>
            <Button variant="secondary" disabled={busy || !('assignment' in request)} onClick={() => change(false)}>
              Take back
            </Button>
          </div>
          {principal.trim() !== '' && 'reason' in request && (
            <span style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>{request.reason}</span>
          )}
        </div>
      )}
    </Card>
  );
}
