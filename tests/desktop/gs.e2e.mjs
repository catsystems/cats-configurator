/* global before, describe, it */

import assert from "node:assert/strict";
import { $, $$, browser } from "@wdio/globals";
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
  result: "succeeded",
};
const radios = {
  target: "telemetry",
  result: "prepared",
};
const radioMenu = "Settings → System → Update Firmware → Radio Receivers";
const prepareVersion = process.env.CATS_DESKTOP_TEST_PREPARE_RADIO_VERSION;
const recovery = process.env.CATS_DESKTOP_TEST_GS_RECOVERY === "1";

async function discover(fromHome = false) {
  const before = await hostCall("firmware", "current");
  if (fromHome) {
    const link = await $('.home-card a[href="#/firmware"]');
    await link.waitForDisplayed();
    assert.match(await $("footer").getText(), /Ground Station detected/);
    assert.doesNotMatch(
      await $("body").getText(),
      /Connect a Vega to use board tools/,
    );
    await link.click();
    await browser.waitUntil(async () =>
      (await browser.getUrl()).endsWith("#/firmware"),
    );
  } else {
    await $("button=Check for updates").click();
  }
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

function expectedGsAction(installed, offered) {
  if (!installed) return "Install anyway";
  const version = installed.split("+")[0];
  if (version === offered) return `Reinstall ${offered}`;
  // Compare numeric components independently of the UI and its warning.
  // A prerelease with the same core version upgrades to the stable release.
  const current = version.split("-")[0].split(".").map(BigInt);
  const available = offered.split(".").map(BigInt);
  for (const [i, part] of current.entries()) {
    if (part > available[i]) return `Downgrade to ${offered}`;
    if (part < available[i]) break;
  }
  return `Install ${offered}`;
}

async function checkConfirmation(snapshot, operation, requestedVersion) {
  const device = deviceFor(snapshot, operation.target);
  const version = snapshot.available.find(
    (asset) => asset.target === operation.target,
  )?.version;
  const card = await $(`[data-target="${operation.target}"]`);
  const button = await card.$(".firmware-action");
  if (requestedVersion) {
    assert.equal(
      version,
      requestedVersion,
      "The offered firmware is not the requested version",
    );
  }
  assert.ok(
    version,
    `No eligible ${operation.target} release for confirmation`,
  );
  assert.equal(await button.isEnabled(), true);
  await button.click();
  const dialog = await $("[role=dialog]");
  await dialog.waitForDisplayed();
  const confirmation = await dialog.getText();
  assert.ok(confirmation.includes(version));
  const submit = await dialog.$(".v-card-actions button:last-child");
  const checks = await dialog.$$(".v-checkbox");
  assert.equal(
    await checks[0].$("label").getText(),
    "Tracking and recording have stopped, and all Ground Station drive files are closed.",
  );
  if (operation === radios) {
    const reinstall = device.telemetryVersions.some(
      (installed) => installed?.split("+")[0] === version,
    );
    assert.equal(checks.length, reinstall ? 2 : 1);
    assert.equal(confirmation.includes("Reinstall this version."), reinstall);
    assert.ok(confirmation.includes(device.label));
    assert.ok(confirmation.includes(radioMenu));
    assert.equal(await submit.getText(), "Copy file");
  }
  if (operation === groundStation) {
    const fields = await dialog.$$(".gs-version-change dd");
    assert.equal(await fields[0].getText(), device.version ?? "Unknown");
    assert.equal(await fields[1].getText(), version);
    assert.equal(checks.length, 1);
    const label = await submit.getText();
    const expected = expectedGsAction(device.version, version);
    assert.equal(label, expected);
    assert.equal(
      confirmation.includes("older version"),
      expected.startsWith("Downgrade"),
    );
    console.log(`GS confirmation has one safety checkbox and “${label}”`);
  }
  assert.equal(await submit.isEnabled(), false);
  if (!requestedVersion) {
    await dialog.$("button=Back").click();
    await dialog.waitForExist({ reverse: true });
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
    assert.doesNotMatch(verified.label, /recovery/i);
    checkApplicationMetadata(result);
    if (!recovery) {
      assert.notEqual(
        deviceFor(result, radios.target).id,
        deviceFor(snapshot, radios.target).id,
        "The radio card must use the newly mounted drive",
      );
    }
    console.log(`Ground Station restarted and verified ${verified.version}`);
  } else {
    assert.match(result.message, /telemetry_firmware/);
    assert.ok(result.message.includes(radioMenu));
  }
}

describe("Configurator desktop with the test Ground Station", () => {
  before(selectMainWindow);
  let discovered;

  if (!recovery) {
    it("uses the same primary colors for linked and regular Home buttons in both themes", async () => {
      await $('.home-card a[href="#/firmware"]').waitForDisplayed();
      const toggle = await $('.theme-switch input[role="switch"]');
      const wasDark = await toggle.isSelected();
      const setDark = async (dark) => {
        if ((await toggle.isSelected()) !== dark) {
          await $(".theme-switch label").click();
        }
        await $(
          `.v-application.v-theme--${dark ? "dark" : "light"}`,
        ).waitForExist();
      };
      try {
        for (const theme of ["light", "dark"]) {
          await setDark(theme === "dark");
          const [firmware, flightLog] = await browser.execute(async () => {
            const buttons = [
              document.querySelector('.home-card a[href="#/firmware"]'),
              document.querySelector(".flight-log-card button.bg-primary"),
            ];
            // Vuetify transitions the colors after it switches the theme class.
            await Promise.allSettled(
              buttons.flatMap((button) =>
                button.getAnimations().map((a) => a.finished),
              ),
            );
            return buttons.map((button) => {
              const style = getComputedStyle(button);
              return [style.color, style.backgroundColor];
            });
          });
          console.log(
            `${theme} Home buttons: firmware ${firmware}, flight log ${flightLog}`,
          );
          assert.deepEqual(firmware, flightLog, theme);
          assert.notEqual(firmware[0], firmware[1]);
        }
      } finally {
        await setDark(wasDark);
      }
    });
  }

  it("identifies the Ground Station and reports eligible releases", async () => {
    await $("footer").waitForDisplayed();
    if (recovery) await openPage("/firmware");
    const snapshot = await discover(!recovery);
    const cards = await $$(".firmware-page [data-target]");
    const order = await cards.map((card) => card.getAttribute("data-target"));
    assert.deepEqual(order, ["vega", groundStation.target, radios.target]);
    console.log(`Firmware card order: ${order.join(", ")}`);
    if (!recovery) {
      assert.equal(await cards[1].$(".v-select").isExisting(), false);
      assert.equal(
        await $('[data-target="telemetry"] .v-select').isExisting(),
        false,
      );
      console.log("GS detected on Home and checked automatically");
    }
    if (recovery) {
      assert.equal(deviceFor(snapshot, groundStation.target).mode, "recovery");
      console.log("Found the selected Ground Station in TinyUF2 recovery");
    } else {
      checkApplicationMetadata(snapshot);
      const volume = process.env.CATS_DESKTOP_TEST_GS_VOLUME;
      if (volume) {
        assert.equal(
          deviceFor(snapshot, radios.target).label,
          `GS radio firmware destination (${volume})`,
          "The GS data drive differs from the selected test volume",
        );
        assert.equal(
          deviceFor(snapshot, groundStation.target).version,
          process.env.CATS_DESKTOP_TEST_GS_SOURCE,
          "The GS is not on the expected starting version",
        );
      }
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
