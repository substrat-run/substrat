/**
 * A facet whose code predates the held transfer routes: the fixture's own facet, without the methods
 * those routes reach it by. What a supervisor of a newer release meets when it loads an older scope code.
 */
import { PLATFORM_HELD_SCOPE_METHODS } from '../../src/supervisor-identity.js';
import { noForwardedMethod } from '../../src/scope-facets.js';
import { ScopeFacet as Current } from './facet.js';

export class ScopeFacet extends Current {
  constructor(...args: ConstructorParameters<typeof Current>) {
    super(...args);
    const methods = this as unknown as Record<string, unknown>;
    for (const method of PLATFORM_HELD_SCOPE_METHODS) methods[method] = undefined;
    // A method that is not held and is missing too: its refusal is not the held one's.
    methods.attachmentBytes = undefined;
    // A held method that is there and fails with a message merely CONTAINING the facet's own refusal for it.
    methods.takeAttachmentTextPlatform = () => {
      throw new Error(`${noForwardedMethod('takeAttachmentTextPlatform')}, said by something the method called`);
    };
  }
}
