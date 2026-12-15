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

## 2. Build the main package and the platform package

The launcher and daemon bundles are platform-independent; build them once:

    pnpm cli:pack

This writes packages/cli/unagent-cli-<version>.tgz containing only `dist/` and
README (the native binary is not in the main package).

Then build the optional platform package for the current host (repeat with
`--platform/--arch` on each CI runner for the full matrix):

    pnpm cli:platform
    # or: node scripts/build-platform-pkg.ts --platform darwin --arch arm64

This writes packages/cli/dist-platform/unagent-cli-<platform>-<arch>-<version>.tgz
containing only the native binary under `bin/`. The main package declares
optionalDependencies on `@unagent/cli-<platform>-<arch>`; npm installs only the
matching one.

Inspect both tarballs before publishing:

    tar -tzf packages/cli/unagent-cli-<version>.tgz
    tar -tzf packages/cli/dist-platform/unagent-cli-darwin-arm64-<version>.tgz
    grep -raoI -iE "bytedance|bnpm|super-relay|/Users/" <(tar -xzf <tgz> -O) | head

Expect no internal host, personal home path or token.

## 3. Publish platform package first, then the main package

Publish the native platform package BEFORE the main package so the optional
dependency resolves:

    npm login --registry=https://registry.npmjs.org
    npm publish packages/cli/dist-platform/unagent-cli-darwin-arm64-<version>.tgz --registry=https://registry.npmjs.org --access public --tag beta
    npm publish packages/cli/unagent-cli-<version>.tgz --registry=https://registry.npmjs.org --access public --tag beta

Add `--otp=......` if the account requires 2FA. Both packages carry
publishConfig with the public registry/access; passing `--registry` explicitly
still avoids the machine default internal registry. CI later runs the matrix and
publishes each `@unagent/cli-<platform>-<arch>` before the main package.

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
- The main npm package does not include tests, source or the native binary;
its `files` allowlist is `dist` + README. The binary ships in the matching
optional `@unagent/cli-<platform>-<arch>` package.
- Do not publish from a machine whose default registry is internal without the
explicit public `--registry`; otherwise the package may go to the internal mirror.
