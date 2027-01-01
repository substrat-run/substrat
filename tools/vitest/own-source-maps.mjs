/**
 * A Vite plugin for the workerd suites: a module under `dist/` or `node_modules/` is sent to the
 * worker with a source map of one entry per line, without the source text. A package's own source
 * and test files keep their whole map.
 *
 * Every test file loads its whole module graph again, and `@cloudflare/vitest-plugin` writes each
 * module into its message one character at a time, the inline source map included. In
 * apps/control-plane the maps were most of the roughly 80 MB sent for each test file.
 *
 * Not simply no map: vitest then reads the one beside the built file, whose lines are not the lines
 * that ran, and a stack names the right source file with a wrong line
 * (apps/control-plane/test/stack-lines.test.ts).
 */
export function ownSourceMaps() {
  return {
    name: 'substrat-own-source-maps',
    configureServer(server) {
      // The map is complete only after Vite's own last transform, which no plugin hook follows.
      for (const environment of Object.values(server.environments)) {
        const transformRequest = environment.transformRequest.bind(environment);
        const slimmed = new WeakSet();
        environment.transformRequest = async (url, ...rest) => {
          const result = await transformRequest(url, ...rest);
          const map = result?.map;
          if (!map?.mappings || slimmed.has(map) || !isBuilt(url)) return result;
          result.map = { version: 3, file: map.file, sources: map.sources, names: [], mappings: firstPerLine(map.mappings) };
          slimmed.add(result.map);
          return result;
        };
      }
    },
  };
}

/** Whether a module is built or installed code, rather than source somebody edits here. */
export const isBuilt = (url) => /\/(?:dist|node_modules)\//.test(url);

const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const VALUE = new Map([...DIGITS].map((digit, i) => [digit, i]));

/** Source-map `mappings` (base64 VLQ, each field relative to the one before) less all but each line's first entry. */
export function firstPerLine(mappings) {
  const read = [0, 0, 0]; // source, line, column: running totals over every entry
  const written = [0, 0, 0];
  return mappings
    .split(';')
    .map((line) => {
      let first = '';
      for (const entry of line === '' ? [] : line.split(',')) {
        const fields = decode(entry);
        if (fields.length < 4) continue; // generated code with no source
        for (let i = 0; i < 3; i++) read[i] += fields[i + 1];
        if (first !== '') continue;
        first = encode(fields[0]) + read.map((value, i) => encode(value - written[i])).join('');
        for (let i = 0; i < 3; i++) written[i] = read[i];
      }
      return first;
    })
    .join(';');
}

function decode(entry) {
  const fields = [];
  let value = 0;
  let shift = 0;
  for (const digit of entry) {
    const bits = VALUE.get(digit);
    value |= (bits & 31) << shift;
    shift += 5;
    if (bits & 32) continue;
    fields.push(value & 1 ? -(value >>> 1) : value >>> 1);
    value = 0;
    shift = 0;
  }
  return fields;
}

function encode(number) {
  let rest = number < 0 ? (-number << 1) | 1 : number << 1;
  let out = '';
  do {
    const bits = rest & 31;
    rest >>>= 5;
    out += DIGITS[rest > 0 ? bits | 32 : bits];
  } while (rest > 0);
  return out;
}
