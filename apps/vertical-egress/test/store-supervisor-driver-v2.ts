import { ProbeStore as V1 } from './store-supervisor-driver.js';

/**
 * D-70, part 3: the next release of the test driver, for a rollout under the supervised store entry.
 * Other bytes, so another release digest and another loaded isolate, and `version` answers 2.
 */
export class ProbeStore extends V1 {
  override version(): number {
    return 2;
  }
}
