// Reports where a built builder image's bytes are (builder.Dockerfile), for the pull request job that
// builds it (ci.yml, builder-image). Refuses nothing: the numbers are read by the people reviewing a
// change to how the image is built.
//
//   node tools/builder-image-layers.mjs <image>
//
// 1. Each layer, oldest first, with the step that made it: its size as stored, and gzipped, which is
//    about what a push sends. The pnpm install steps are summed, to set beside (2).
// 2. Inside the image: the installed packages, pnpm's store and the caches under the home directory,
//    each alone and all together (du counts a hard-linked file once, so "together" below the sum of
//    the parts is the hard links), how many installed files are linked to the store and how many are
//    copies of their own, every workerd binary, and node-gyp's leftovers.
//
// Plain node with no dependencies, so it runs on the runner before anything is installed.
import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, createReadStream, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGunzip, createGzip } from 'node:zlib';

const image = process.argv[2];
if (!image) {
  console.error('usage: node tools/builder-image-layers.mjs <image>');
  process.exit(2);
}

const MB = (n) => `${(n / 1e6).toFixed(0)} MB`;

/** Bytes a stream yields, after an optional transform. */
function count(path, transform) {
  return new Promise((resolve, reject) => {
    let n = 0;
    const source = createReadStream(path);
    const out = transform ? source.pipe(transform) : source;
    source.on('error', reject);
    out.on('error', reject);
    out.on('data', (chunk) => (n += chunk.length));
    out.on('end', () => resolve(n));
  });
}

const work = mkdtempSync(join(tmpdir(), 'builder-layers-'));
try {
  execFileSync('docker', ['save', image, '-o', join(work, 'image.tar')], { stdio: 'inherit' });
  execFileSync('tar', ['-xf', join(work, 'image.tar'), '-C', work]);
  const [manifest] = JSON.parse(readFileSync(join(work, 'manifest.json'), 'utf8'));
  const config = JSON.parse(readFileSync(join(work, manifest.Config), 'utf8'));
  const steps = config.history.filter((h) => !h.empty_layer).map((h) => h.created_by ?? '');
  if (steps.length !== manifest.Layers.length) console.log(`(${steps.length} steps for ${manifest.Layers.length} layers: steps shown by position)`);

  console.log('1. layers, oldest first: as stored, gzipped, step');
  let installStored = 0;
  let installGzipped = 0;
  let totalGzipped = 0;
  for (const [i, layer] of manifest.Layers.entries()) {
    const path = join(work, layer);
    const head = Buffer.alloc(2);
    const fd = openSync(path, 'r');
    readSync(fd, head, 0, 2, 0);
    closeSync(fd);
    const gzipped = head[0] === 0x1f && head[1] === 0x8b;
    const stored = gzipped ? await count(path, createGunzip()) : statSync(path).size;
    const packed = gzipped ? statSync(path).size : await count(path, createGzip());
    const step = (steps[i] ?? '').replace(/^\/bin\/sh -c /, '').replace(/\s+/g, ' ');
    if (/pnpm install/.test(step)) {
      installStored += stored;
      installGzipped += packed;
    }
    totalGzipped += packed;
    console.log(`${MB(stored).padStart(9)} ${MB(packed).padStart(9)}  ${step.slice(0, 150)}`);
  }
  console.log(`   pnpm install steps together: ${MB(installStored)} as stored, ${MB(installGzipped)} gzipped; the whole image ${MB(totalGzipped)} gzipped`);
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log('2. inside the image');
const inside = spawnSync('docker', ['run', '--rm', '--entrypoint', 'sh', image, '-c', `
  cd /workspace/substrat
  store="$(pnpm store path)"
  echo "   store: $store"
  for p in node_modules/.pnpm "$store" /root/.cache /root/.local/share/pnpm /root/.npm /tmp; do
    [ -e "$p" ] && du -sm "$p" | sed 's/^/   MB /'
  done
  echo "   together, each file once:"
  du -smc node_modules/.pnpm "$store" /root/.cache /root/.local/share/pnpm /root/.npm 2>/dev/null | tail -1 | sed 's/^/   MB /'
  echo "   installed files linked to another path: $(find node_modules/.pnpm -type f -links +1 | wc -l); with no other link: $(find node_modules/.pnpm -type f -links 1 | wc -l)"
  echo "   MB of installed files with no other link: $(find node_modules/.pnpm -type f -links 1 -printf '%s\\n' | awk '{s+=$1} END {printf "%d", s/1e6}')"
  echo "   workerd binaries (size, links, path):"
  find / -xdev -type f -name workerd -size +20M -printf '   %s %n %p\\n' 2>/dev/null
  echo "   node-gyp and native build output:"
  for p in /root/.cache/node-gyp /root/.node-gyp; do [ -e "$p" ] && du -sm "$p" | sed 's/^/   MB /'; done
  find node_modules/.pnpm -maxdepth 4 -type d -name build -path '*better-sqlite3*' -exec du -sm {} + | sed 's/^/   MB /'
  echo "   largest under the home directory's caches:"
  du -sm /root/.cache/* /root/.local/share/pnpm/* 2>/dev/null | sort -rn | head -8 | sed 's/^/   MB /'
`], { encoding: 'utf8' });
process.stdout.write(inside.stdout);
process.stderr.write(inside.stderr);
process.exit(inside.status ?? 1);
