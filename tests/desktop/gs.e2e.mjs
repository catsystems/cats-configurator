/* global before, describe, it */

import assert from "node:assert/strict";
import { $ } from "@wdio/globals";
import {
  firmwareVersionToInstall,
  hostCall,
  installsFirmware,
  openPage,
  selectMainWindow,
  waitForFirmwareResult,
} from "./support.mjs";

const groundStation = {
  target: "ground-station",
  button: "Update Ground Station",
  submit: "Start update",
  result: "succeeded",
};
const radios = {
  target: "telemetry",
  button: "Copy radio firmware to USB",
  submit: "Copy file",
  result: "prepared",
};
const radioMenu = "Settings → System → Update Firmware → Radio Receivers";
const prepareVersion = process.env.CATS_DESKTOP_TEST_PREPARE_RADIO_VERSION;
const recovery = process.env.CATS_DESKTOP_TEST_GS_RECOVERY === "1";

async function discover() {
  const before = await hostCall("firmware", "current");
  await $("button=Check for updates").click();
  const snapshot = await waitForFirmwareResult(before.revision);
  assert.equal(
    snapshot.stage,
    "succeeded",
    snapshot.error?.message ?? snapshot.message,
  );
  return snapshot;
}

function deviceFor(snapshot, target) {
  const matches = snapshot.devices.filter((device) => device.target === target);
  assert.equal(
    matches.length,
    1,
    `Expected one unambiguous ${target} test device`,
  );
  return matches[0];
}

function checkApplicationMetadata(snapshot) {
  const station = deviceFor(snapshot, groundStation.target);
  const receiverDrive = deviceFor(snapshot, radios.target);
  assert.equal(station.mode, "application");
  assert.equal(station.versionSource, "version-json");
  assert.match(station.version, /^\d+\.\d+\.\d+/);
  assert.equal(receiverDrive.telemetryVersions?.length, 2);
  for (const version of receiverDrive.telemetryVersions) {
    assert.match(version, /^\d+\.\d+\.\d+/);
  }
  console.log(
    `Ground Station ${station.version}; receivers ${receiverDrive.telemetryVersions.join(" and ")}`,
  );
}

async function checkConfirmation(snapshot, operation, requestedVersion) {
  deviceFor(snapshot, operation.target);
  const version = snapshot.available.find(
    (asset) => asset.target === operation.target,
  )?.version;
  const button = await $(`button=${operation.button}`);
  if (requestedVersion) {
    assert.equal(
      version,
      requestedVersion,
      "The offered firmware is not the requested version",
    );
  }
  if (!version) {
    assert.equal(await button.isEnabled(), false);
    console.log(`SKIP ${operation.button} confirmation (no eligible release)`);
    return;
  }
  assert.equal(await button.isEnabled(), true);
  await button.click();
  const dialog = await $("[role=dialog]");
  await dialog.waitForDisplayed();
  const confirmation = await dialog.getText();
  assert.ok(confirmation.includes(version));
  if (operation === radios) assert.ok(confirmation.includes(radioMenu));
  const submit = await dialog.$(`button=${operation.submit}`);
  assert.equal(await submit.isEnabled(), false);
  if (!requestedVersion) {
    await dialog.$("button=Back").click();
    await dialog.waitForDisplayed({ reverse: true });
    return;
  }

  for (const label of await dialog.$$(".v-checkbox label")) await label.click();
  assert.equal(await submit.isEnabled(), true);
  await submit.click();
  const result = await waitForFirmwareResult(snapshot.revision, 360_000, true);
  assert.equal(
    result.stage,
    operation.result,
    result.error?.message ?? result.message,
  );
  if (operation === groundStation) {
    const verified = deviceFor(result, operation.target);
    assert.equal(verified.version, requestedVersion);
    assert.equal(verified.versionSource, "version-json");
    assert.equal(verified.mode, "application");
    console.log(`Ground Station restarted and verified ${verified.version}`);
  } else {
    assert.match(result.message, /telemetry_firmware/);
    assert.ok(result.message.includes(radioMenu));
  }
}

describe("Configurator desktop with the test Ground Station", () => {
  before(selectMainWindow);
  let discovered;

  it("identifies the Ground Station and reports eligible releases", async () => {
    await $("footer").waitForDisplayed();
    await openPage("/firmware");
    const snapshot = await discover();
    if (recovery) {
      assert.equal(deviceFor(snapshot, groundStation.target).mode, "recovery");
      console.log("Found the selected Ground Station in TinyUF2 recovery");
    } else {
      checkApplicationMetadata(snapshot);
    }
    for (const { target } of [groundStation, radios]) {
      const version = snapshot.available.find(
        (asset) => asset.target === target,
      )?.version;
      console.log(`${target} release: ${version ?? "unavailable"}`);
    }
    discovered = snapshot;
  });

  it(
    installsFirmware
      ? "installs Ground Station firmware and verifies it after restart"
      : "shows the application update confirmation and its safety gate",
    async () => {
      assert.ok(
        discovered,
        "Ground Station discovery must pass before an update",
      );
      const offered = discovered.available.find(
        ({ target }) => target === groundStation.target,
      )?.version;
      const installVersion = firmwareVersionToInstall(
        deviceFor(discovered, groundStation.target).version,
        offered,
      );
      await checkConfirmation(discovered, groundStation, installVersion);
      if (installVersion) {
        discovered = await discover();
        checkApplicationMetadata(discovered);
        assert.equal(
          deviceFor(discovered, groundStation.target).version,
          installVersion,
        );
      }
    },
  );

  it("shows radio preparation separately from receiver installation", async () => {
    assert.ok(
      discovered,
      "Ground Station discovery must pass before radio preparation",
    );
    await checkConfirmation(discovered, radios, prepareVersion);
  });
});
