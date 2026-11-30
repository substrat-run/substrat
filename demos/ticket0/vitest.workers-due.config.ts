/**
 * The deployed worker in workerd with the desk's schedules due by an event (#3540): the same
 * deployment `vitest.workers.config.ts` runs, with `SUBSTRAT_PURGE_DUE=event`, the switch a push
 * binds when the control plane sets it. Its own config, because the switch changes who runs a
 * schedule for every desk in the deployment, and the other suite holds the deployment as every
 * desk runs today.
 */
import { workerdSuite } from './vitest.workers.config.js';

export default workerdSuite({
  name: 'wrangler-due',
  include: ['test/workerd/due-by-event.test.ts'],
  vars: { SUBSTRAT_PURGE_DUE: 'event' },
});
