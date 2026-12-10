// Builds the self-contained npm CLI artifact:
//   dist/daemon.mjs  — the Node daemon + kernel + contracts/protocol + all
//                      built-in plugins bundled into one ESM file.
//   dist/child.mjs   — the plugin-runner child (already dependency-free).
//   vendor/<platform>-<arch>/unagent-tui — the native Rust TUI binary.
//
// Third-party runtime packages stay external and are installed from the
// package's dependencies; only @unagent/* workspace sources are bundled.

import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';
import { chmodSync, copyFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cliRoot = resolve(here, '..');
const repoRoot = resolve(cliRoot, '../..');
const dist = join(cliRoot, 'dist');
await mkdir(dist, { recursive: true });

// Externalize every bare third-party specifier (including subpaths) while
// bundling the @unagent/* workspace sources and relative imports.
const externalThirdParty = {
  name: 'external-third-party',
  setup(build) {
    build.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.path.startsWith('@unagent/')) return undefined;
      return { path: args.path, external: true };
    });
  },
};

console.log('[cli] bundling daemon -> dist/daemon.mjs');
await build({
  entryPoints: [join(repoRoot, 'apps/daemon/src/main.ts')],
  outfile: join(dist, 'daemon.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  plugins: [externalThirdParty],
  logLevel: 'info',
  legalComments: 'none',
});

console.log('[cli] copying plugin-runner child -> dist/child.mjs');
await copyFile(
  join(repoRoot, 'plugins/plugin-runner-node/src/child.mjs'),
  join(dist, 'child.mjs'),
);

const platform = process.platform;
const arch = process.arch;
const binName = platform === 'win32' ? 'unagent-tui.exe' : 'unagent-tui';
const vendorDir = join(cliRoot, 'vendor', platform + '-' + arch);
await mkdir(vendorDir, { recursive: true });
const release = join(repoRoot, 'apps/tui-rs/target/release', binName);
const debug = join(repoRoot, 'apps/tui-rs/target/debug', binName);
const sourceBinary = existsSync(release) ? release : existsSync(debug) ? debug : undefined;
if (sourceBinary) {
  const target = join(vendorDir, binName);
  copyFileSync(sourceBinary, target);
  if (platform !== 'win32') chmodSync(target, 0o755);
  console.log('[cli] bundled TUI binary (' + (sourceBinary.includes('/release/') ? 'release' : 'debug') + ') -> ' + target);
} else {
  console.warn('[cli] WARNING: no built Rust TUI binary found; run cargo build --release in apps/tui-rs');
}

console.log('[cli] build complete');
