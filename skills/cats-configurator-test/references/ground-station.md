# Ground Station bench testing

Read the current checkout's `FIRMWARE-UPDATES.md` for the eligible official assets and recovery steps. Use a single identified test Ground Station and keep its normal USB volume mounted. Run `node skills/cats-configurator-test/scripts/check.mjs gs` to exercise the native `version.json` discovery three times without a firmware write.

With the [desktop test build](desktop.md#native-webdriverio-suite), run `npm run test:desktop -- gs` for live discovery and a full application firmware test on Windows, Linux, or macOS. Confirm the app's bench conditions first. The default run reinstalls the offered firmware when it matches the running version and verifies fresh version metadata after restart. Use `--dry-run` to stop at the firmware confirmation.

Run `npm run test:desktop -- gs --install-version VERSION` to pin a requested application firmware version. Use `--prepare-radio-version VERSION` for receiver staging and pair it with `--install-version VERSION` to also test application firmware. Verify the device's post-install checks below, including the physical receiver installation after staging.

To check the USB restart path without restarting the station, run
`cargo test --locked --manifest-path src-tauri/Cargo.toml --lib gs_restart_preflight_read_only -- --ignored --nocapture`.
The probe opens the runtime interface and reports whether a manual restart is needed. It sends no detach request. An interface opening successfully does not establish that a restart or installation will succeed.

Disconnect other stations, including units already in recovery, and USB drives containing copies of GS metadata. The updater should block a mixed application and recovery selection. A failed refresh should clear the previous firmware offers. Both application and receiver confirmations require an eligible release for a passing desktop test.

If the intended GS is already in TinyUF2 from its on-device recovery menu, append `--recovery` to the installation command and verify its recovery drive is mounted. The test checks the unique recovery target, the offered version, and fresh application and receiver metadata after restart.

With a GS connected normally, choose **Open Firmware Updates** on Home. Verify that discovery starts automatically and a single GS needs no device selection. The cards stay in the same order before and after discovery, with **Vega**, **Ground Station**, then **Ground Station radios**. Use **Check for updates** for a refresh or when starting in recovery. Check the installed GS version and both receiver versions on **Ground Station radios**. Record any missing metadata. Verify the eligible official release and the single safety checkbox. The final button should identify a normal installation, reinstall, downgrade or installation with an unknown version. In discovery or dry-run mode, select **Back** without starting the installation.

## Ground Station application update

- Use the build for the target operating system. Check [OS-specific USB access and hardware validation](../../../FIRMWARE-UPDATES.md#linux-and-macos-integration) before testing.
- For end-to-end update acceptance, record the initial and selected component versions. Use the built-in **Update Ground Station** confirmation on the intended unit. Check the progression into recovery and the status during copying and restart.
- If Configurator prompts for a restart, choose **Settings → System → Update Firmware → Ground Station** on the GS while the prompt is active. Older firmware uses **Settings → General → Start Bootloader**. Verify Configurator resumes the same update automatically. If needed, open **SAOLA1RBOOT** or **SAOLA1MBOOT** in the file manager to mount it. If the wait expires in recovery, use **Check for updates** to select the recovery drive. A busy interface should offer **Retry update** without asking for a restart on the device.
- Count success when the recovery drive has disappeared, the application has reconnected, and a fresh `version.json` reports the selected version. Rerun the `gs` probe with the normal volume mounted. Record completed stages and, if verification fails after the write, use **Check version again** where offered. A copy finishing or a drive disappearing is only intermediate evidence.
- After a requested physical update, check USB reconnect, the screen and buttons, and recording controls after restart and a power cycle. Check retention against the known test settings, calibration, and log presence without taking a backup. Ask for the physical observation if the device screen or controls are outside available tools.

## Ground Station radios

- Verify that the copy prompt identifies the destination and uses the same safety checkbox as the Ground Station application. Check that an unknown radio reading adds no checkbox. Expect a separate reinstall checkbox only if either radio reports the offered version. In a dry run, select **Back** without copying.

- Open the offline **Radio update guide**. Check compatibility for both reported receivers. Firmware 1.1.3 or earlier requires the one-time bootstrap described in the guide before the on-device receiver update can run. Record that as a blocker for installation when it is outside scope. For a requested preparation test, pick the normal GS USB volume on **Ground Station radios** and run **Copy radio firmware to USB**. Confirm the offered telemetry version and destination in the app. On success verify the staged image under `telemetry_firmware` and the **Radio update guide** action.
- A **Radio firmware copied** result establishes successful staging. To test installation, eject the drive cleanly and use **Settings → System → Update Firmware → Radio Receivers** on the physical GS, following the guide for the installed version. Verify **Both radios verified** and both receiver versions on its screen, then power-cycle and reconnect and verify both versions in the refreshed metadata. Keep a failed or blocked receiver result distinct from successful staging.
- The GS exposes its supported host workflows through **Firmware Updates** and the radio guide. Vega Configuration, Profiles, Preflight, and CLI are separate board workflows.
