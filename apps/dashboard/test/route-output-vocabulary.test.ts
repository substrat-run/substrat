import { describe, expect, it } from 'vitest';
import { z } from '@substrat-run/contracts';
import { dashboardRoutes } from '../src/routes.js';

/**
 * #2401: the rule every declared route's output follows (`routes.ts`, VERSION SKEW): an enum the
 * control plane owns is a `string` there, because the plane ships separately and may answer a value
 * this dashboard's contracts do not know. `.extend` widens only what it names, so an enum that
 * contracts later adds to a row the dashboard builds on would arrive closed, and the plane's next
 * value would fail the route again, after the write for a write.
 *
 * So this walks every declared output and names each closed vocabulary (an enum or a literal) left
 * in it. Each must be listed below with why it is not the plane's. A block that falls back to `null`
 * (`orNull`) is not walked: a value it cannot parse already reads as "cannot show".
 */
const OWN_APP_ROW = 'an app row of the dashboard scope’s own table';
const ACK = 'a literal the handler writes itself';
const EXPLANATION_SOURCE = 'the source kinds `explain.ts` writes into the provenance it computes, filed in the team’s own scope (#1749)';
const STATE_USAGE = 'the platform’s own notice of an app connector’s state close to a limit, read by `connectorStateNoticeOf`, which answers null for a row it cannot read';
const PERSON_WAIT = 'read off the connection’s error line by `connectionPersonWaitOf`, which answers null for a wait it does not know';

const NOT_THE_PLANES: Record<string, string> = {
  'dashboard/list-apps entries[].status': OWN_APP_ROW,
  'dashboard/install-app status': OWN_APP_ROW,
  'dashboard/retry-app status': OWN_APP_ROW,
  'dashboard/resume-app status': OWN_APP_ROW,
  'dashboard/get-app-integrations providers[].connection.waitsFor.code': PERSON_WAIT,
  'dashboard/get-app-integrations providers[].connections[].waitsFor.code': PERSON_WAIT,
  'dashboard/list-team-integrations providers[].connections[].waitsFor.code': PERSON_WAIT,
  'dashboard/verify-app-integration connection.waitsFor.code': PERSON_WAIT,
  'dashboard/verify-app-connection connection.waitsFor.code': PERSON_WAIT,
  'dashboard/get-app-integration-activity connection.waitsFor.code': PERSON_WAIT,
  'dashboard/get-app-connection-activity connection.waitsFor.code': PERSON_WAIT,
  'dashboard/list-app-environment-connections connections[].waitsFor.code': PERSON_WAIT,
  'dashboard/get-app-integrations providers[].connection.stateUsage.limit': STATE_USAGE,
  'dashboard/get-app-integrations providers[].connection.stateUsage.owner': STATE_USAGE,
  'dashboard/get-app-integrations providers[].connections[].stateUsage.limit': STATE_USAGE,
  'dashboard/get-app-integrations providers[].connections[].stateUsage.owner': STATE_USAGE,
  'dashboard/list-team-integrations providers[].connections[].stateUsage.limit': STATE_USAGE,
  'dashboard/list-team-integrations providers[].connections[].stateUsage.owner': STATE_USAGE,
  'dashboard/verify-app-integration connection.stateUsage.limit': STATE_USAGE,
  'dashboard/verify-app-integration connection.stateUsage.owner': STATE_USAGE,
  'dashboard/verify-app-connection connection.stateUsage.limit': STATE_USAGE,
  'dashboard/verify-app-connection connection.stateUsage.owner': STATE_USAGE,
  'dashboard/get-app-integration-activity connection.stateUsage.limit': STATE_USAGE,
  'dashboard/get-app-integration-activity connection.stateUsage.owner': STATE_USAGE,
  'dashboard/get-app-connection-activity connection.stateUsage.limit': STATE_USAGE,
  'dashboard/get-app-connection-activity connection.stateUsage.owner': STATE_USAGE,
  'dashboard/list-app-environment-connections connections[].stateUsage.limit': STATE_USAGE,
  'dashboard/list-app-environment-connections connections[].stateUsage.owner': STATE_USAGE,
  'dashboard/get-app-integrations providers[].connectFlow': 'the worker advertises only the redirect flow it can serve on this deployment',
  'dashboard/list-team-integrations providers[].connectFlow': 'the worker advertises only the redirect flow it can serve on this deployment',
  'dashboard/get-app-integrations providers[].fields[].input': 'a field kind the dashboard’s own door declares (`integrations.ts`, #3281)',
  'dashboard/list-team-integrations providers[].fields[].input': 'a field kind the dashboard’s own door declares (`integrations.ts`, #3281)',
  'dashboard/get-app-integrations providers[].perSpace.rows[].state': 'the worker derives each per-scope verdict itself (`perSpaceLists`) from the reads it made',
  'dashboard/fleet-health rows[].state': 'the worker derives each verdict itself (`fleet-health.ts`) from the reads it made',
  'dashboard/fleet-health rows[].setup.setting': 'the worker names the unmet setting it judged itself (`signInSetupsFor`, #3462)',
  'dashboard/github-repo-link pushBuildsFrom.reason': 'the worker derives it from the project it read (`pushBuildsFrom`), or from failing to read it',
  'dashboard/list-app-connect-links links[].source': 'the worker labels where it read each link: its own scope or the plane',
  'dashboard/get-app-install-steps [].status': 'an install step the dashboard scope records itself',
  'dashboard/get-app-concept unavailable': 'the worker’s own labels for an absent running version or unpublished application description',
  'dashboard/list-app-events entries[].kind': 'the dashboard scope’s own event kinds (`APP_EVENT_KINDS`, held to its CHECK)',
  'dashboard/get-app-flow findings.findings[].kind': 'the worker derives these finding kinds from its flow join',
  'dashboard/get-app-flow graph.nodes[].kind': 'the worker lays out these graph node kinds',
  'dashboard/get-app-flow graph.nodes[].status': 'the worker computes graph node status',
  'dashboard/get-app-flow graph.edges[].kind': 'the worker lays out these graph edge kinds',
  'dashboard/get-app-traffic markers[].kind': 'the worker derives release markers',
  'dashboard/get-app-failures entries[].kind': 'the worker labels its two failure sources',
  'dashboard/get-app-overlays markers[].kind': 'the worker derives the chart markers',
  'dashboard/get-app-overlays spans[].kind': 'the worker derives stale chart spans',
  'dashboard/get-app-auth auth.mode': 'the dashboard scope’s own stored auth shape',
  'dashboard/get-app-env modelCatalog[].status': 'the generated platform model catalog’s own active/deprecated status',
  'dashboard/model-catalog [].status': 'the generated platform model catalog’s own active/deprecated status',
  'dashboard/get-app-process-map period': 'the period the caller asked for, echoed back once the handler has judged it',
  'dashboard/get-app-process-map unavailable': 'the worker’s own labels for why there is no replay to draw',
  'dashboard/get-app-schedules schedules[].health': 'the verdict `schedules.ts` derives from the sweep rows',
  'dashboard/get-app-schedules freshness[].health': 'the verdict `schedules.ts` derives from the sweep rows',
  'dashboard/app-peers calls[].state': 'derived by the dashboard peer disclosure from the tenant directory and peer grants',
  'dashboard/list-members entries[].status': 'the dashboard module’s own roster projection',
  'dashboard/remove-app removed': ACK,
  'dashboard/remove-app dataLeft': ACK,
  'dashboard/retire-scopes failure.copyRefused': ACK,
  'dashboard/retire-scopes failure.unanswered': ACK,
  'dashboard/bind-installed-app bound': ACK,
  'dashboard/revoke-invite revoked': ACK,
  'dashboard/leave-team left': ACK,
  'dashboard/delete-team deleted': ACK,
  'dashboard/promote-deployment promoted': ACK,
  'dashboard/delete-deployment removed': ACK,
  'dashboard/setup-github-ci ok': 'the handler’s own verdict on what GitHub answered',
  'dashboard/setup-github-ci needsPermissions': 'the handler’s own verdict on what GitHub answered',
  'dashboard/setup-github-ci previews': 'the preview mode this worker resolved and committed (contracts’ `PreviewMode`)',
  'dashboard/github-repo-link previews': 'the preview mode the repo’s link stores, written only by this worker',
  'dashboard/github-preview-request state': 'the handler folds GitHub’s PR state into open or closed (`getPullRequest`)',
  'dashboard/request-github-preview ok': 'the handler’s own verdict on what GitHub answered',
  'dashboard/request-github-preview needsPermissions': 'the handler’s own verdict on what GitHub answered',
  'dashboard/get-deployment-traffic markers[].kind': 'derived in this worker from the push and go-live instants',
  'dashboard/business-volumes apps[].unavailable': 'the worker’s own labels for absent versions, moves or a supported read',
  'dashboard/move-scopes refusal.reason': 'read from the plane’s refusal by `rebindReviewReasonIn`, which drops a reason it does not know',
  'dashboard/explanations-status explanation.provenance.sources[].kind': EXPLANATION_SOURCE,
  'dashboard/get-finding-explanation explanation.provenance.sources[].kind': EXPLANATION_SOURCE,
  'dashboard/write-finding-explanation explanation.provenance.sources[].kind': EXPLANATION_SOURCE,
  'dashboard/get-process-note explanation.provenance.sources[].kind': EXPLANATION_SOURCE,
  'dashboard/write-process-note explanation.provenance.sources[].kind': EXPLANATION_SOURCE,
};

interface Def {
  type?: string;
  shape?: Record<string, unknown>;
  element?: unknown;
  innerType?: unknown;
  in?: unknown;
  out?: unknown;
  options?: unknown[];
  keyType?: unknown;
  valueType?: unknown;
  getter?: () => unknown;
}
const defOf = (schema: unknown) => (schema as { _zod: { def: Def } })._zod.def;

/** Leaf schemas with no closed vocabulary below them (including the empty `never` type). */
const OPEN_LEAVES = new Set(['string', 'number', 'boolean', 'unknown', 'null', 'never']);

/**
 * Every closed vocabulary reachable in `schema`, by path (`[]` an array element, `{}` a record's
 * values). A schema type it is not taught throws, so a new one cannot hide a closed set from it.
 */
function closedIn(schema: unknown, path: string, found: string[], active = new Set<unknown>()): string[] {
  if (active.has(schema)) return found;
  active.add(schema);
  const def = defOf(schema);
  switch (def.type) {
    case 'enum':
    case 'literal':
      found.push(path);
      break;
    case 'object':
      for (const [key, field] of Object.entries(def.shape ?? {})) closedIn(field, path ? `${path}.${key}` : key, found, active);
      break;
    case 'array':
      closedIn(def.element, `${path}[]`, found, active);
      break;
    case 'record':
      closedIn(def.keyType, `${path}{key}`, found, active);
      closedIn(def.valueType, `${path}{}`, found, active);
      break;
    case 'union':
      for (const option of def.options ?? []) closedIn(option, path, found, active);
      break;
    case 'pipe':
      closedIn(def.in, path, found, active);
      closedIn(def.out, path, found, active);
      break;
    case 'optional':
    case 'nullable':
    case 'default':
    case 'readonly':
    case 'nonoptional':
      closedIn(def.innerType, path, found, active);
      break;
    case 'lazy':
      closedIn(def.getter?.(), path, found, active);
      break;
    case 'catch':
      // `orNull`: what it cannot parse reads as null, so its vocabulary may stay closed.
      break;
    default:
      if (!OPEN_LEAVES.has(def.type ?? '')) throw new Error(`closedIn: a '${def.type}' at '${path}' is not taught here; teach it before it hides a closed set`);
  }
  active.delete(schema);
  return found;
}

describe('the declared routes’ outputs (#2401)', () => {
  it('accepts a newer plane sweep outcome in the integration activity route', () => {
    const runs = dashboardRoutes['dashboard/get-app-integration-activity'].output.shape.sweepRuns;
    expect(runs.parse([{ id: 'run', outcome: 'unsupported', at: '2026-10-29T00:00:00Z', error: 'invoice sweep unavailable', elapsedMs: 0 }])[0]?.outcome).toBe('unsupported');
  });
  const closed = Object.entries(dashboardRoutes).flatMap(([name, route]) =>
    'output' in route && route.output !== undefined ? [...new Set(closedIn(route.output, '', []))].map((p) => `${name} ${p}`) : [],
  );

  it('hold no closed vocabulary but the dashboard’s own', () => {
    expect(closed.filter((c) => !Object.hasOwn(NOT_THE_PLANES, c))).toEqual([]);
  });

  it('a schema type the walk is not taught fails it, rather than passing unseen', () => {
    expect(() => closedIn(z.object({ pair: z.tuple([z.string(), z.enum(['a'])]) }), '', [])).toThrow(/'tuple' at 'pair' is not taught/);
    expect(closedIn(z.lazy(() => z.enum(['one'])), 'choice', [])).toEqual(['choice']);
    // The twins: what it is taught still reads, a record's closed keys and a pipe's output side included.
    expect(closedIn(z.record(z.enum(['a', 'b']), z.string()), 'r', [])).toEqual(['r{key}']);
    expect(closedIn(z.string().pipe(z.enum(['x'])), 'p', [])).toEqual(['p']);
  });

  it('list nothing that is no longer there', () => {
    expect(Object.keys(NOT_THE_PLANES).filter((c) => !closed.includes(c))).toEqual([]);
  });
});
