/* global before, describe, it */

import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { basename } from "node:path";
import { $, $$, browser } from "@wdio/globals";
import {
  getSerialPortIdentity,
  isVegaSerialPort,
} from "../../src/modules/vega-autodetect.js";
import {
  checkHandoff,
  firmwareVersionToInstall,
  hostCall,
  installsFirmware,
  openPage,
  selectMainWindow,
  waitForFirmwareResult,
} from "./support.mjs";

let vegaPath = process.env.CATS_DESKTOP_TEST_VEGA_PORT;
const recordingRateKey = "rec_speed";

async function pickerLabels() {
  const options = await $$('.v-select__content [role="option"]');
  return options.map((option) => option.getText());
}

async function reconnectVega(identity) {
  const footer = await $("footer");
  await browser.waitUntil(
    async () => {
      const ports = (await hostCall("serial", "list")).filter(isVegaSerialPort);
      assert.ok(ports.length <= 1, "Connect only the designated test Vega");
      const [selected] = ports;
      if (getSerialPortIdentity(selected) !== identity) return false;
      if (!/Status: Connected/.test(await footer.getText())) {
        try {
          await hostCall("serial", "connect", selected.path);
        } catch (error) {
          if (
            ![
              "serial_busy",
              "serial_open_failed",
              "serial_permission_denied",
            ].includes(error.code)
          )
            throw error;
        }
        return false;
      }
      vegaPath = selected.path;
      return true;
    },
    { timeout: 30_000, timeoutMsg: "The selected Vega did not reconnect" },
  );
  assert.match(await footer.getText(), /Board:\s*CATS Vega/i);
}

async function rebootVega(identity) {
  await browser.execute(async (path) => {
    const { serial } = window.cats;
    let disconnected = false;
    const unsubscribe = serial.onDisconnected(() => {
      disconnected = true;
    });

    async function waitForPortRemoval() {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const ports = await serial.list();
        if (!ports.some((port) => port.path === path)) return;
        await new Promise((resolve) => window.setTimeout(resolve, 100));
      }
      throw new Error("Vega serial port never disappeared after reboot");
    }

    // Some hosts keep the old serial handle open after the USB device leaves.
    const request = serial.send("reboot").catch((failure) => {
      if (failure.code !== "board_timeout") throw failure;
    });
    try {
      await Promise.all([request, waitForPortRemoval()]);
      if (!disconnected) await serial.disconnect();
    } finally {
      unsubscribe();
    }
  }, vegaPath);
  await reconnectVega(identity);
}

async function saveRecordingRate(value) {
  const report = await hostCall("board", "applyConfig", [
    { key: recordingRateKey, value },
  ]);
  assert.ok(
    report?.ok && report.saved,
    `Vega did not confirm saving ${value}: ${report?.results?.[0]?.message ?? "missing save confirmation"}`,
  );
}

async function verifyRecordingRate(expected) {
  const report = await hostCall("board", "getConfig", recordingRateKey);
  assert.equal(report?.key, recordingRateKey);
  assert.equal(report.value, expected, "Recording rate read after reboot");
}

describe("Configurator desktop with the test Vega", () => {
  before(selectMainWindow);
  it("connects and loads configuration, events, profiles, and preflight", async () => {
    const footer = await $("footer");
    await browser.waitUntil(
      async () => /Status: Connected/.test(await footer.getText()),
      {
        timeout: 30_000,
        timeoutMsg:
          "The selected Vega did not connect. Check USB access and competing serial clients.",
      },
    );
    assert.match(await footer.getText(), /CATS Vega/);
    await $(".v-card-title=General").waitForDisplayed();
    await openPage("/events");
    await $(".event-column-card:first-child").waitForDisplayed();
    await openPage("/profiles");
    const profile = await $(".profile-summary");
    await profile.waitForDisplayed();
    assert.match(await profile.getText(), /CATS Vega/);
    await openPage("/preflight");
    await $(".v-card-title=Preflight Report").waitForDisplayed();
  });

  it("reads board status in the CLI", async () => {
    await openPage("/cli");
    const command = await $(".cli-input input");
    await command.waitForDisplayed();
    await command.click();
    await command.setValue("status");
    await browser.keys("Enter");
    await browser.waitUntil(
      async () => /State:/.test(await $("#cli_card").getText()),
      {
        timeoutMsg: "The Vega did not return a status to the CLI",
      },
    );
  });

  it("persists a recording rate change through reboot and restores it", async () => {
    const ports = await hostCall("serial", "list");
    const selected = ports.find(({ path }) => path === vegaPath);
    assert.ok(isVegaSerialPort(selected), "The selected port must be a Vega");
    const identity = getSerialPortIdentity(selected);
    await reconnectVega(identity);
    await openPage("/cli");
    const status = await hostCall("board", "getInfo");
    assert.ok(
      status?.value?.some((line) => /^State:\s*READY\s*$/i.test(line)),
      "The test Vega must report READY before changing its recording rate",
    );

    const rate = await hostCall("board", "getConfig", recordingRateKey);
    const original = rate?.value;
    assert.ok(
      rate?.key === recordingRateKey && rate.allowedValues?.includes(original),
      "Vega did not report a restorable recording rate",
    );
    const alternate = rate.allowedValues.find(
      (value) =>
        /^\d+(?:\.\d+)?\s*Hz$/i.test(value) &&
        Number.parseFloat(value) > 0 &&
        Number.parseFloat(value) !== Number.parseFloat(original),
    );
    assert.ok(alternate, "Vega did not report a second recording rate");
    console.log(
      `Vega recording rate: ${original}; temporary value: ${alternate}`,
    );

    let failure;
    try {
      await saveRecordingRate(alternate);
      await rebootVega(identity);
      await verifyRecordingRate(alternate);
      console.log(`Vega read back ${alternate} after reboot`);
    } catch (error) {
      failure = error;
    }

    try {
      await reconnectVega(identity);
      await saveRecordingRate(original);
      await rebootVega(identity);
      await verifyRecordingRate(original);
      console.log(`Vega restored ${original} and verified it after reboot`);
    } catch (error) {
      throw new AggregateError(
        failure ? [failure, error] : [error],
        `Could not verify restoration of Vega recording rate to ${original}: ${error.message}`,
        { cause: error },
      );
    }
    if (failure) throw failure;
  });

  it(
    installsFirmware
      ? "installs and verifies Vega firmware"
      : "opens Vega's firmware update confirmation with its safety check",
    async () => {
      await openPage("/firmware");
      await $("button=Check for updates").click();
      const update = await $("button=Update Vega");
      await update.waitForEnabled({ timeout: 45_000 });
      const snapshot = await hostCall("firmware", "current");
      const candidates = snapshot.devices.filter(
        ({ target }) => target === "vega",
      );
      assert.equal(candidates.length, 1, "Expected one unambiguous test Vega");
      const [vega] = candidates;
      assert.equal(vega.label, `Vega (${vegaPath})`);
      assert.equal(vega.versionSource, "serial");
      assert.match(vega.version, /^\d+\.\d+\.\d+/);
      const release = snapshot.available.find(
        ({ target }) => target === "vega",
      );
      console.log(`Vega ${vega.version}; offered ${release.version}`);
      const installVersion = firmwareVersionToInstall(
        vega.version,
        release.version,
      );
      if (installVersion) {
        assert.equal(
          release.version,
          installVersion,
          "The offered firmware is not the requested version",
        );
      }

      await update.click();
      const dialog = await $("[role=dialog]");
      await dialog.waitForDisplayed();
      assert.ok((await dialog.getText()).includes(release.version));
      assert.match(
        await dialog.getText(),
        /Deployment charges are disconnected/,
      );
      const submit = await dialog.$("button=Start update");
      assert.equal(await submit.isEnabled(), false);
      if (!installVersion) {
        await dialog.$("button=Back").click();
        await dialog.waitForExist({ reverse: true });
        return;
      }

      const port = (await hostCall("serial", "list")).find(
        ({ path }) => path === vegaPath,
      );
      assert.ok(isVegaSerialPort(port), "The selected port must be a Vega");
      const identity = getSerialPortIdentity(port);
      for (const label of await dialog.$$(".v-checkbox label"))
        await label.click();
      assert.equal(await submit.isEnabled(), true);
      await submit.click();
      const result = await waitForFirmwareResult(
        snapshot.revision,
        360_000,
        true,
      );
      assert.equal(
        result.stage,
        "succeeded",
        result.error?.message ?? result.message,
      );
      const verified = result.devices.find(({ id }) => id === vega.id);
      assert.equal(verified.version, installVersion);
      assert.equal(verified.versionSource, "serial");
      assert.equal(verified.mode, "application");
      await reconnectVega(identity);
      console.log(`Vega reconnected and verified ${verified.version}`);
    },
  );

  it("reads an onboard log and exercises the direct Flights handoff", async function () {
    const log = process.env.CATS_DESKTOP_TEST_VEGA_LOG;
    if (!log) {
      console.log(
        "SKIP onboard flight-log handoff (provide --log FILE.cfl on the Vega drive).",
      );
      this.skip();
    }
    await browser.waitUntil(
      () =>
        access(log).then(
          () => true,
          () => false,
        ),
      {
        timeout: 30_000,
        timeoutMsg:
          "The selected log is not accessible on the mounted Vega drive",
      },
    );
    await openPage("/flight-logs");
    const name = basename(log);
    const row = await $(`.v-list-item*=${name}`);
    await row.waitForDisplayed({
      timeout: 30_000,
      timeoutMsg: "The selected log was not found on the Vega drive",
    });
    await row.$("button=View locally").click();
    const current = await $(".current-log-heading");
    await current.waitForDisplayed();
    assert.ok((await current.getText()).includes(name));
    await browser.waitUntil(
      async () => (await $$(".js-plotly-plot")).length > 0,
    );
    await checkHandoff(await row.$("button*=Open in Flights"), log);
  });

  it("disconnects the Vega and disables connection-dependent actions", async () => {
    await $("button=disconnect").click();
    const footer = await $("footer");
    const disconnected =
      process.env.CATS_DESKTOP_TEST_WITH_GS === "1"
        ? /Ground Station detected via USB/
        : /Vega Status: Disconnected/;
    await browser.waitUntil(async () =>
      disconnected.test(await footer.getText()),
    );
    assert.equal(await $("button=Connect").isDisplayed(), true);
  });

  it("shows Vega first and reveals only eligible other ports on request", async () => {
    const ports = await hostCall("serial", "list");
    const groundStation = ports.find(
      ({ vendorId, productId }) => vendorId === "239A" && productId === "80AB",
    );
    if (process.env.CATS_DESKTOP_TEST_WITH_GS === "1") {
      assert.ok(
        groundStation,
        "Connect a Ground Station in application mode for this test",
      );
    }
    const vegaLabel = `CATS Vega (${vegaPath})`;
    const otherPort = ports.find(
      ({ path }) => path !== vegaPath && path !== groundStation?.path,
    );
    const picker = await $('.port-selector input[role="combobox"]');
    // The embedded driver needs pointer actions to open Vuetify's mousedown menu.
    await picker.click({ x: 0, y: 0 });
    const show = await $("button=Show other serial ports");
    await show.waitForDisplayed();
    assert.deepEqual(await pickerLabels(), [vegaLabel]);

    await show.click();
    const hide = await $("button=Hide other serial ports");
    await hide.waitForDisplayed();
    if (otherPort) {
      await browser.waitUntil(async () =>
        (await pickerLabels()).includes(otherPort.path),
      );
    }
    const expanded = await pickerLabels();
    assert.equal(expanded[0], vegaLabel);
    assert.ok(!expanded.includes(groundStation?.path));

    await hide.click();
    await $("button=Show other serial ports").waitForDisplayed();
    assert.deepEqual(await pickerLabels(), [vegaLabel]);
    await browser.keys("Escape");
  });
});
