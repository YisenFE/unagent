import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Builds one @unagent/cli-<platform>-<arch> npm package containing only the
// native TUI binary. The JS bundles stay in the main @unagent/cli package;
// npm installs just the optional platform package matching the host.

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const cliRoot = join(repoRoot, 'packages', 'cli');

interface Args {
  platform: string;
  arch: string;
  version?: string;
  out: string;
  pack: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { platform: process.platform, arch: process.arch, out: join(cliRoot, 'dist-platform'), pack: true };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--platform' && value) { args.platform = value; i += 1; }
    else if (key === '--arch' && value) { args.arch = value; i += 1; }
    else if (key === '--version' && value) { args.version = value; i += 1; }
    else if (key === '--out' && value) { args.out = resolve(value); i += 1; }
    else if (key === '--no-pack') { args.pack = false; }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const exeName = args.platform === 'win32' ? 'unagent-tui.exe' : 'unagent-tui';
const pkgName = '@unagent/cli-' + args.platform + '-' + args.arch;
const manifest = JSON.parse(readFileSync(join(cliRoot, 'package.json'), 'utf8')) as { version: string; author?: string };
const version = args.version ?? manifest.version;

const releaseBinary = join(repoRoot, 'apps', 'tui-rs', 'target', 'release', exeName);
const debugBinary = join(repoRoot, 'apps', 'tui-rs', 'target', 'debug', exeName);
const sourceBinary = existsSync(releaseBinary) ? releaseBinary : existsSync(debugBinary) ? debugBinary : undefined;
if (!sourceBinary) {
  console.error('[cli-platform] no built TUI binary found at ' + releaseBinary);
  process.exit(1);
}

const stageName = 'cli-' + args.platform + '-' + args.arch;
const stage = join(args.out, stageName);
rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, 'bin'), { recursive: true });
const targetBinary = join(stage, 'bin', exeName);
copyFileSync(sourceBinary, targetBinary);
if (args.platform !== 'win32') chmodSync(targetBinary, 0o755);

const platformPkg = {
  name: pkgName,
  version,
  description: 'Native unAgent TUI binary for ' + args.platform + '/' + args.arch,
  license: 'MIT',
  author: manifest.author ?? 'Ryan Xiang <ryanxiang777@gmail.com>',
  os: [args.platform],
  cpu: [args.arch],
  files: ['bin'],
  bin: { 'unagent-tui': 'bin/' + exeName },
  repository: { type: 'git', url: 'git+https://github.com/ryanxiang7/unagent.git' },
  publishConfig: { registry: 'https://registry.npmjs.org/', access: 'public' },
};
writeFileSync(join(stage, 'package.json'), JSON.stringify(platformPkg, null, 2) + '\n');
writeFileSync(join(stage, 'README.md'), '# ' + pkgName + '\n\nNative TUI binary for unAgent on ' + args.platform + '/' + args.arch + '. This package is an optional dependency of @unagent/cli.\n');

console.log('[cli-platform] staged ' + pkgName + '@' + version + ' from ' + sourceBinary);

if (args.pack) {
  mkdirSync(args.out, { recursive: true });
  const result = spawnSync('npm', ['pack', '--pack-destination', args.out], { cwd: stage, stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
  console.log('[cli-platform] tarball in ' + args.out);
  console.log('[cli-platform] publish: npm publish ' + join(args.out, 'unagent-cli-' + args.platform + '-' + args.arch + '-' + version + '.tgz') + ' --registry=https://registry.npmjs.org --access public');
}
