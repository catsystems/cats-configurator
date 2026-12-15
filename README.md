<h1 align="center">CATS Configurator</h1>

<p align="center">
  <img src="https://github.com/catsystems/cats-docs/blob/main/logo/PNG/logo_with_smile.png" alt="CATS logo" width="200" height="200">
</p>

<p align="center">🐈 <em>Always land on your paws!</em> 🐈‍⬛</p>

CATS Configurator is the cross-platform desktop utility for configuring CATS
flight computers and inspecting `.cfl` flight logs. It uses a Vue/Vuetify
renderer and a Rust/Tauri host for serial communication, configuration,
profiles, preflight, local files, and CATS Flights handoff.

The current version is `2.1.0`. Configurator checks for updates at startup and
offers to install signed updates and restart. Click the app version in the
footer to check again. Connected devices are disconnected before installation.
Debian and Arch packages are updated with the system package manager. Windows
packages are unsigned, and macOS packages are ad-hoc signed without notarization.

On macOS, open **Flight Logs** with Vega connected. If macOS cannot mount the
Vega drive, choose **Set up Vega log access** and complete the one-time
administrator approval in macOS Installer. Onboard logs then appear in
Configurator and can be viewed or copied. Access through this fallback is
read-only. Configurator reads the selected log directly from the drive.
If a previous version of the helper is installed, choose **Upgrade Vega log
access** and approve the upgrade once.

## Requirements

- Node.js 24.22.1 or newer within Node.js 24 LTS and npm 11 or newer
- Stable Rust 1.94 or newer with Cargo
- Windows: the Microsoft C++ build tools and WebView2
- macOS: Xcode command-line tools (the app uses WKWebView)
- Linux: WebKitGTK 4.1 and the native build dependencies below
- A supported CATS device for hardware validation

On Debian or Ubuntu:

```sh
sudo apt-get install build-essential libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libudev-dev libssl-dev pkg-config patchelf xdg-utils
```

Linux users need access to the Vega serial device. The Debian and Arch packages
install the CATS device rule for the active desktop user. For AppImage and source builds,
choose **Enable CATS USB access** in Configurator's sidebar and approve the
one-time system prompt. A Terminal setup option is available in the dialog.

### Install on Arch Linux or Omarchy

Download the x86-64 `.pkg.tar.zst` from [GitHub Releases](https://github.com/catsystems/cats-configurator/releases)
and pass the downloaded file to `sudo pacman -U`.
Open **CATS Configurator** from Apps. Pacman installs the device rules and Arch's
systemd hook reloads them. Reconnect any boards that were already plugged in if
the desktop session has yet to pick up the permissions.

## Development

Run all commands from the repository root:

```sh
npm ci
npm start
```

npm installs the renderer dependencies and invokes the Tauri CLI. Cargo builds
the native backend and shell. `npm run dev` runs only the Vite server; use
`npm start` to launch the working desktop app with its native host.

## Verification

For AI-assisted checks on Windows, Linux, and macOS, copy the
[CATS Configurator testing skill](skills/cats-configurator-test) into
`.agents/skills` under your home directory. From a Codex chat opened in this
checkout, invoke `$cats-configurator-test` with the no-board, Vega, or Ground
Station mode.

For the native no-board smoke suite, run `npm run build:desktop-test` followed by
`npm run test:desktop`. CI runs it on Windows, Linux, and macOS. See the
[desktop test procedure](skills/cats-configurator-test/references/desktop.md#native-webdriverio-suite)
for the Linux virtual display command and the checks that need a physical bench.

The desktop test build pins the WebdriverIO Tauri service and its embedded
driver to the 2.0 preview series. The 1.x service requires WebdriverIO 9 and
its Rust driver conflicts with Tauri 2.13's GTK bindings. These packages are
only used for desktop tests. The npm overrides keep the test tools on patched
versions of `css-what`, `glob`, and `minimatch`. Cheerio also uses the newer
`encoding-sniffer` to avoid the deprecated `whatwg-encoding` package.

CI checks both lockfiles before packaging. It blocks known Rust vulnerabilities
and high or critical npm findings, including development dependencies bundled
in the renderer. RustSec maintenance warnings remain visible. To run these
checks locally, install `cargo-audit` with `cargo install cargo-audit --locked`
and run both commands from the repository root.

```sh
cargo audit --file src-tauri/Cargo.lock
npm audit --include=dev --audit-level=high
```

Run the remaining checks with the project dependencies installed.

```sh
npm run lint
npm run format:check
npm test
npm run verify:release-contract
npm run build:frontend
npm run verify:production-target
cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
npm run test:rust
```

Renderer/component tests and native Rust tests are complementary: the renderer
suite tests the UI and Tauri bridge, while Rust tests exercise the serial,
profile, preflight, flight-log, and handoff code.

The ignored hardware checks are read-only. Close or disconnect other serial
clients first, then explicitly select the connected Vega and an existing log:

```powershell
$env:CATS_VEGA_PORT = "COM4"
$env:CATS_VEGA_LOG_PATH = "E:\fl016.cfl"
npm run test:hardware
```

These checks include 50 connect/disconnect cycles. They do not reset the board,
save configuration, delete onboard logs, or run a simulation. The separate
simulation check requires development firmware; production firmware may report
the command unavailable.

## Packaging and CI

```sh
npm run build
```

Packages are written under `src-tauri/target/**/release/bundle/`:

- Windows x64: NSIS installer
- macOS: Intel and Apple Silicon application bundles and DMGs
- Linux x64: AppImage, Debian package, and native Arch package

On Arch Linux, with `base-devel` installed, build the native package from this
checkout with `bash scripts/build-arch-package.sh --syncdeps`. The package is
written to `src-tauri/target/arch/`. The build uses Node.js 24 and `package-lock.json`.

CI installs from `package-lock.json`, checks both codebases, and builds the
native artifacts, including a pacman installation check in an Arch container.
Version tags publish the native artifacts;
tags containing a prerelease suffix create GitHub prereleases. Pushing a branch
does not publish a release. Native macOS/Linux device acceptance is still
required.

See the [release policy](RELEASE-POLICY.md).

## Open source

CATS Configurator is licensed under the
[GNU General Public License v3](LICENSE) and can be used free of charge without
warranty.
