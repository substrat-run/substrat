/**
 * Stand-ins for the Workers runtime's two native streams, which node has none of, for the suites that
 * call the worker in node. They hold no length: `public-read-stream.workerd.test.ts` runs the real ones.
 */
Object.assign(globalThis, {
  IdentityTransformStream: TransformStream,
  FixedLengthStream: class extends TransformStream<Uint8Array, Uint8Array> {},
});
