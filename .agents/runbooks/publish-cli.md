# Publish the CLI to npm

Procedure for publishing the `@unagent/cli` package (Node daemon bundles plus
the platform Rust TUI binary). The first artifacts ship the darwin-arm64 binary;
Linux and Windows packages are planned, so keep each publish platform-scoped and
use a beta tag until the platform matrix is complete.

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

## 2. Pack the tarball

    pnpm cli:pack

This bundles the daemon/launcher with esbuild, copies the release binary into
packages/cli/vendor/darwin-arm64 and writes packages/cli/unagent-cli-<version>.tgz.
Inspect the tarball before publishing:

    tar -tzf packages/cli/unagent-cli-<version>.tgz
    grep -raoI -iE "bytedance|bnpm|super-relay|/Users/" <(tar -xzf packages/cli/unagent-cli-<version>.tgz -O) | head

Expect no internal host, personal home path or token. `pnpm check:docs` and the
privacy scans cover the tracked source; the tarball itself must be re-checked.

## 3. Publish to the public registry

    npm login --registry=https://registry.npmjs.org
    npm publish packages/cli/unagent-cli-<version>.tgz --registry=https://registry.npmjs.org --access public --tag beta

Add `--otp=......` if the account requires 2FA. The package publishConfig already
sets the public registry and access, but passing `--registry` explicitly avoids
the machine default internal registry.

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
- The npm package does not include tests or source; only `dist`, `vendor`,
`README.md` per the `files` allowlist.
- Do not publish from a machine whose default registry is internal without the
explicit public `--registry`; otherwise the package may go to the internal mirror.
