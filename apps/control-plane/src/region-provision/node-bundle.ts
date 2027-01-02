/**
 * The node bundle a region run names in its form: the shape of its version and sha256, and the words for one that
 * is not in it. The form, the plan and the boot data all read them from here.
 */

/** A node bundle's sha256 and version as the form, the plan and the boot data all read them. */
export const NODE_BUNDLE_SHA256 = /^[0-9a-f]{64}$/;
export const NODE_BUNDLE_VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;
/** The words for a bundle not in its shape, the same in the plan and the boot data. */
export const NODE_BUNDLE_SHA256_WORDS = 'the node bundle sha256 is not 64 lower-case hex digits';
export const NODE_BUNDLE_VERSION_WORDS = "the node bundle version is not 1 to 64 of A-Z, a-z, 0-9, '.', '+' and '-', starting with a letter or digit";
