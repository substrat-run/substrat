/** What the fixture's facet and the suite agree on, imported by both without pulling in either's code. */

/** The facet's retry wait after a failed delivery: shorter than the suite's waits for a due retry. */
export const RETRY_MS = 300;
/** Short, so a test sees the pre-armed alarm; production's default is `DEFAULT_BROKER_PREARM_MS`. */
export const FIXTURE_PREARM_MS = 400;
export const FIXTURE_APP = 'broker-facets';
/** Never reached: the suite answers `fetch` to this origin itself. */
export const FIXTURE_CONTROL_PLANE_URL = 'https://control-plane.broker-facets.test';
export const FIXTURE_SECRET = 'broker-facets-fixture-secret';

