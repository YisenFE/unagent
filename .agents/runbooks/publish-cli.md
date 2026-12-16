# Publish the CLI to npm

Procedure for publishing the `@unagent/cli` package as a fat package: the Node
daemon bundles in `dist/` plus every native TUI binary under
`vendor/<platform>-<arch>/`. The first artifact ships darwin-arm64 only; the
GitHub Actions matrix builds the other platforms and aggregates them into the
same package before publishing. Use a beta tag until the full matrix is present.

## Preconditions

- Node.js >= 22.18, pnpm, and a Rust toolchain.
- Logged in to the PUBLIC npm registry; the default machine registry may be an
internal mirror, so always pass the public registry explicitly.
- The working tree is clean and `pnpm check` passes (it includes
`pnpm check:docs`).

## 1. Build a path-free release binary

Build the TUI with path remapping so build-machine home paths do not ship:

    RUSTFLAGS="--remap-path-prefix=$HOME=/build" cargo build --release --manifest-path apps/tui-rs/Cargo.toml

Verify the binary has no machine path:

    strings apps/tui-rs/target/release/unagent-tui | grep -c /Users/

The count must be 0 (or only the neutral `/build/...` remapped paths).

## 2. Place platform binaries and pack the fat package

For each target, build the Rust binary with path remapping and place it at
packages/cli/vendor/<platform>-<arch>/unagent-tui[.exe] (the local build copies
the host binary automatically). The CI matrix uploads each binary and the
release job downloads them into these vendor directories.

Then build the platform-independent JS bundles and pack:

    pnpm cli:pack

This writes packages/cli/unagent-cli-<version>.tgz containing `dist/` and every
`vendor/<platform>-<arch>/` binary currently present. The launcher selects the
matching directory at runtime.

Inspect the tarball before publishing and confirm the expected platforms:

    tar -tzf packages/cli/unagent-cli-<version>.tgz | grep vendor
    grep -raoI -iE "bytedance|bnpm|super-relay|/Users/" <(tar -xzf packages/cli/unagent-cli-<version>.tgz -O) | head

Expect the intended vendor directories and no internal host, personal home path
or token. A darwin-arm64-only package is fine for the first beta; add the other
targets as CI lands them.

## 3. Publish the single fat package

    npm login --registry=https://registry.npmjs.org
    npm publish packages/cli/unagent-cli-<version>.tgz --registry=https://registry.npmjs.org --access public --tag beta

Add `--otp=......` if the account requires 2FA. The package publishConfig sets
the public registry/access; passing `--registry` explicitly still avoids the
machine default internal registry. There is only one package to publish.

## 4. Verify from a clean directory

    npm view @unagent/cli@beta --registry=https://registry.npmjs.org
    rm -rf /tmp/u-pub && mkdir /tmp/u-pub && cd /tmp/u-pub
    npm init -y >/dev/null
    npm install @unagent/cli@beta --registry=https://registry.npmjs.org
    ./node_modules/.bin/unagent --help

## Promote to latest

After multi-platform binaries and a stable release are ready:

    npm dist-tag add @unagent/cli@<version> latest --registry=https://registry.npmjs.org

## Notes

- Bump `version` in packages/cli/package.json before each publish; npm rejects
republishing the same version.
- The npm package includes `dist`, `vendor` and README per the `files`
allowlist; tests/source are excluded. Every supported platform binary is bundled
into the same fat package under `vendor/<platform>-<arch>/`.
- Do not publish from a machine whose default registry is internal without the
explicit public `--registry`; otherwise the package may go to the internal mirror.

## Automated release (GitHub Actions)

`.github/workflows/release.yml` builds the native binary on a matrix of
`macos-15` (darwin-arm64), `macos-15-intel` (darwin-x64), `ubuntu-latest` (linux-x64)
and `windows-latest` (win32-x64), aggregates the artifacts into one fat
`@unagent/cli` tarball, and uploads it. The retired `macos-14` image fails at
provisioning with `The configuration 'macos-14-arm64-us-default' is not supported`;
use `macos-15` / `macos-15-intel` (or newer current labels). linux-arm64 is
intentionally omitted for now (add `ubuntu-24.04-arm` or an aarch64 cross compile
when needed). The TUI uses syntect's pure-Rust `fancy-regex` backend (not Oniguruma)
so no C toolchain is required on Windows. It builds only on `v*` tags or
`workflow_dispatch`; the publish job runs only for a tag or when the dispatch
`publish` input is true.

One-time setup:

1. Add an npm Granular Access Token (publish + bypass 2FA, scoped to `@unagent`)
as the GitHub repository secret `NPM_TOKEN`.
2. Keep `packages/cli/package.json` `version` aligned with the `v<version>` tag.
3. Push a tag such as `v0.1.1`; the workflow publishes to `latest` and creates a
GitHub Release. For a manual beta, run the workflow from the Actions tab with
`tag=beta` and `publish=true`.

Public repositories get free standard-runner minutes for the current matrix.
Add linux-arm64 later via the ARM runner or an aarch64 cross compile.
