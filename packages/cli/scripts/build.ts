// Builds the self-contained npm CLI artifact:
//   dist/daemon.mjs    — the Node daemon + kernel + contracts/protocol + all
//                        built-in plugins bundled into one ESM file.
//   dist/child.mjs     — the plugin-runner child (bundled from child.ts).
//   dist/unagent.mjs   — the cross-platform launcher (bin/unagent.ts).
//   vendor/<platform>-<arch>/unagent-tui — the native Rust TUI binary.
//
// Third-party runtime packages stay external and are installed from the
// package's dependencies; only @unagent/* workspace sources are bundled.

import { build } from 'esbuild';
import { chmodSync, copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cliRoot = resolve(here, '..');
const repoRoot = resolve(cliRoot, '../..');
const dist = join(cliRoot, 'dist');
await mkdir(dist, { recursive: true });

// Keep every @unagent/cli-<platform>-<arch> optional dependency pinned to the
// main package version, so a release only bumps "version" in package.json.
const packageJsonPath = join(cliRoot, 'package.json');
const cliManifest = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {
  version: string;
  optionalDependencies?: Record<string, string>;
};
if (cliManifest.optionalDependencies) {
  let changed = false;
  for (const [name, range] of Object.entries(cliManifest.optionalDependencies)) {
    if (name.startsWith('@unagent/cli-') && range !== cliManifest.version) {
      cliManifest.optionalDependencies[name] = cliManifest.version;
      changed = true;
    }
  }
  if (changed) {
    writeFileSync(packageJsonPath, JSON.stringify(cliManifest, null, 2) + '\n');
    console.log('[cli] aligned optional platform dependency versions to ' + cliManifest.version);
  }
}

// Externalize every bare third-party specifier (including subpaths) while
// bundling the @unagent/* workspace sources and relative imports.
const externalThirdParty = {
  name: 'external-third-party',
  setup(build: { onResolve: (filter: RegExp, cb: (args: { path: string }) => { path: string; external?: boolean } | undefined) => void }) {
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

console.log('[cli] bundling plugin-runner child -> dist/child.mjs');
await build({
  entryPoints: [join(repoRoot, 'plugins/plugin-runner-node/src/child.ts')],
  outfile: join(dist, 'child.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'info',
  legalComments: 'none',
});

console.log('[cli] bundling launcher -> dist/unagent.mjs');
await build({
  entryPoints: [join(cliRoot, 'bin/unagent.ts')],
  outfile: join(dist, 'unagent.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'info',
  legalComments: 'none',
});
chmodSync(join(dist, 'unagent.mjs'), 0o755);

const platform = process.platform;
const arch = process.arch;
const binName = platform === 'win32' ? 'unagent-tui.exe' : 'unagent-tui';
const vendorDir = join(cliRoot, 'vendor', `${platform}-${arch}`);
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
