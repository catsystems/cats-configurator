# No-board desktop smoke test

On macOS, follow [macOS architecture coverage](#macos-architecture-coverage). On other hosts, run `node skills/cats-configurator-test/scripts/check.mjs baseline`. This runs the renderer suite, native Rust suite, release contract, and production frontend build. The Rust handoff tests bind loopback and verify the expected browser origin, token checks, and one successful transfer. If a sandbox denies loopback binds, rerun with access to loopback before treating that as an app failure. Use `npm ci` to provision a fresh checkout.

## macOS architecture coverage

On Apple Silicon, verify that `arch -x86_64 /usr/bin/uname -m` prints `x86_64` before running Intel binaries under Rosetta. If translation is unavailable, use an Intel Mac for Intel runtime checks. ARM runtime checks require an Apple Silicon Mac.

Run the no-board commands below first with `target=aarch64-apple-darwin` and then with `target=x86_64-apple-darwin`. Run sequentially because both builds share frontend output and a test profile. Verify that `lipo` reports `arm64` and `x86_64` respectively before each launch.

```sh
CARGO_BUILD_TARGET="$target" node skills/cats-configurator-test/scripts/check.mjs baseline
CARGO_BUILD_TARGET="$target" npm run build:desktop-test
lipo -archs "src-tauri/target/desktop-test/$target/debug/cats-configurator"
CARGO_BUILD_TARGET="$target" npm run test:desktop
```

Keep the `CARGO_BUILD_TARGET` prefix for additional Rust checks, live Flights runs, and each bench mode's probe and desktop commands. Use the same fixtures, options, and acceptance criteria for both targets. Repeat device writes only within the authorized bench scope.

For package checks, build each target with `npm run build -- --target "$target" -- --locked` or use the matching supplied DMG. Verify each DMG, app signature, executable architecture, and bundled helper. Launch each copy separately and repeat the [manual checks](#package-and-manual-checks) in both. A successful cross-build alone leaves runtime checks unverified.

## Native WebdriverIO suite

Use Node 24 and the native Tauri build dependencies. On macOS, use the [target-specific commands](#macos-architecture-coverage) above. On Windows and Linux, run these commands from the repository root.

```sh
npm run build:desktop-test
npm run test:desktop
```

The build embeds the normal renderer and native host in a standalone debug executable under `src-tauri/target/desktop-test`. It uses a separate application profile and disables the app updater. WebdriverIO starts the app and its localhost driver for the session. The desktop CI workflow runs the same spec on Windows, Linux, and macOS. On Linux, use a resizable desktop session or run it on a separate virtual X11 display if a tiling compositor ignores window resize requests.

```sh
GDK_BACKEND=x11 GDK_SCALE=1 xvfb-run -a -s '-screen 0 1600x1000x24' npm run test:desktop
```

The no-board test profile hides serial ports, so the smoke suite can run with bench devices still plugged in. It verifies disconnected launch, narrow and wide layout, the offline Ground Station radio guide, and native parsing, plotting, and recovery with a synthetic CFL. On Linux it opens the USB setup dialog and checks the Terminal command before any administrator action. It delivers the file-drop event to the real app and checks the real handoff's loopback response byte for byte. Run `npm run test:desktop -- no-board --live-flights` to have Chrome render the synthetic log in the published analyzer. Actual OS drag and drop, native file dialogs, package installation, and physical device acceptance are covered by the corresponding procedures. Failure screenshots are written to `test-results/desktop` when the WebView is reachable.

The desktop profile skips automatic manual updates. The suite checks the CATS Flights and support links on Home and in the collapsible sidebar without opening external sites. It opens the offline manual in the main workspace from Home and the compact drawer, follows the connection guide and navigates by contents. It checks that the search preview follows the highlighted match, the arrows wrap in both directions, **All matches** jumps to the chosen result and search works in a narrow window. It also checks image zoom, focus after Escape, every bundled image and audio metadata where the WebView supports MP3.

## Package and manual checks

Launch the requested package on its native host. For a source run with the native host use `npm start`.

| Platform    | Package and host checks                                                                                                                                                                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows x64 | Use the NSIS installer or an explicitly requested portable test binary. Launch under the normal user account and check the WebView2-rendered window. Check normal and 125–200% scaling when reproducing a display issue.                                                                          |
| Linux x64   | Test the AppImage or Debian package the user wants to qualify. Apply the repository's AppImage Wayland patch when building locally. Record Wayland or X11, compositor, and display scale. If mounting the AppImage fails, try `--appimage-extract-and-run` and identify which launch path passed. |
| macOS       | Test WKWebView in both the Apple Silicon and Intel apps as described in [macOS architecture coverage](#macos-architecture-coverage). If Gatekeeper blocks an expected ad-hoc signed build, use the macOS per-app override for the trusted package.                                                |

With USB devices disconnected, verify these checks in the real window where desktop access is available.

1. Launch, verify the displayed app version and **Disconnected** status, then verify that connection-dependent actions are unavailable. Refresh the port list. Open Flight Logs and Firmware Updates from navigation. Check that the bundled Ground Station radio installation guide opens offline.
2. Resize the window from wide to a narrow tile and back. Check controls, text proportions, navigation access, and the footer at the actual OS scale. On builds with the compact drawer, exercise its open and close behavior and selection of a route.
3. Run `node skills/cats-configurator-test/scripts/check.mjs fixture` to get disposable valid and invalid CFL paths. Use **Choose flight log** with the valid file, then repeat by drag and drop. Confirm its name, graph rendering, and metric/imperial change. The synthetic data has three flight-info samples spanning 0 to 1 second and a peak altitude of 12 m. Check that CSV and standalone HTML exports open and agree with the graph. Check that **Save a copy** is byte-identical to the input.
4. With a valid session displayed, try the empty fixture by both picker and drag and drop. Expect a readable error. Flag any stale plots or export actions after the host has cleared the earlier session. Reload the valid fixture between attempts and verify recovery. If asked to test the browser integration with no Vega, follow the [Flights handoff procedure](vega.md#direct-cats-flights-handoff) using the synthetic fixture.
5. Try **Check for updates** with no hardware. Verify there are no compatible detected devices and no write action is enabled. Record whether the public release query succeeded, or the actual error. The Configurator version button checks app updates separately from device firmware. Avoid installing an app update unless it is part of the test.
6. Launch offline. Open **User manual** from Home and the sidebar. Open **Contents**, select two chapters in succession and verify the list stays open. Drag the divider, verify its size survives reopening Contents and double-click it to reset. Repeat in a narrow window with the list above the text. Search for a chapter, enlarge an image, and play a sound clip. Verify the connection guide jumps to its section and **Community & support** shows the same links and email address as Home.
