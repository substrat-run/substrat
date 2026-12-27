// The made-up vectors both hosts fill: deterministic, normalized; `i8` is the same vector quantized.
/** A deterministic generator, so every run and both hosts fill the same vectors. */
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
    return s / 4294967296 - 0.5;
  };
}
export function vectorOf(seed, dim) {
  const next = rng(seed);
  const v = new Float32Array(dim);
  let n = 0;
  for (let i = 0; i < dim; i++) { v[i] = next(); n += v[i] * v[i]; }
  n = Math.sqrt(n);
  for (let i = 0; i < dim; i++) v[i] /= n;
  return v;
}
export function encode(v, kind) {
  if (kind === 'f32') return v.buffer;
  const q = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) q[i] = Math.max(-127, Math.min(127, Math.round(v[i] * 127 * 8)));
  return q.buffer;
}
