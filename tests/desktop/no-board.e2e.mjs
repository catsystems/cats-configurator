/* global before, describe, it */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { $, browser } from "@wdio/globals";
import packageJson from "../../package.json" with { type: "json" };
import {
  checkHandoff,
  hostCall,
  navigationToggle,
  openPage,
  selectMainWindow,
} from "./support.mjs";

const fixtureScript = fileURLToPath(
  new URL(
    "../../skills/cats-configurator-test/scripts/check.mjs",
    import.meta.url,
  ),
);

async function dropFixture(path) {
  // Deliver the same event the Tauri window receives from an OS file drop.
  await browser
    .executeAsync((file, done) => {
      window.__TAURI_INTERNALS__
        .invoke("plugin:event|emit_to", {
          target: { kind: "Window", label: "main" },
          event: "tauri://drag-drop",
          payload: { paths: [file], position: { x: 0, y: 0 } },
        })
        .then(
          () => done(null),
          (error) => done(String(error)),
        );
    }, path)
    .then((error) => assert.equal(error, null));
}

describe("Configurator desktop without a board", () => {
  before(selectMainWindow);
  it("launches disconnected with Connect disabled", async () => {
    const footer = await $("footer");
    await footer.waitForDisplayed();
    assert.match(await footer.getText(), /Status: Disconnected/);
    assert.ok(
      (await footer.getText()).includes(`App version: ${packageJson.version}`),
    );
    const connect = await $("button=Connect");
    assert.equal(await connect.isEnabled(), false);
    assert.equal(
      (await hostCall("firmware", "current")).platformSupported,
      true,
    );
    await $(".home-card").waitForDisplayed();

    await $('.port-selector [role="combobox"]').click({ x: 0, y: 0 });
    const showOtherPorts = await $("button=Show other serial ports");
    await showOtherPorts.waitForDisplayed();
    const menu = await $(".v-select__content");
    assert.match(await menu.getText(), /No Vega detected/);
    await showOtherPorts.click();
    await $("button=Hide other serial ports").waitForDisplayed();
    assert.match(await menu.getText(), /No serial ports available/);
    assert.equal(await connect.isEnabled(), false);
    await $("button=Hide other serial ports").click();
    await browser.keys("Escape");
  });

  it("offers the Linux USB setup while its device rule is missing", async () => {
    const status = await hostCall("app", "usbAccessStatus");
    const setup = await $(".v-list-item=Enable CATS USB access");
    if (process.platform !== "linux") {
      assert.equal(status, null);
      assert.equal(await setup.isExisting(), false);
      return;
    }
    if (status.installed) {
      assert.equal(await setup.isExisting(), false);
      return;
    }
    await setup.waitForDisplayed();
    await setup.click();
    await $("#usb-access-title").waitForDisplayed();
    if (status.canAuthenticate) await $("button=Use a terminal").click();
    const command = await $(".terminal-command textarea");
    await command.waitForDisplayed();
    assert.match(await command.getValue(), /udevadm control --reload-rules/);
    assert.match(await command.getValue(), /70-cats-devices\.rules/);
    await $("button=Later").click();
    await $("#usb-access-title").waitForDisplayed({ reverse: true });
  });

  it("keeps the Vega picker and welcome heading readable in narrow windows", async () => {
    for (const width of [390, 620]) {
      await browser.setWindowRect(null, null, width, 760);
      await browser.waitUntil(
        () =>
          browser.execute((width) => {
            const picker = document.querySelector(".port-selector");
            const heading = document.querySelector(".home-card .v-card-title");
            return (
              window.innerWidth <= width + 2 &&
              picker?.getBoundingClientRect().width >= 140 &&
              heading?.scrollWidth <= heading?.clientWidth &&
              document.documentElement.scrollWidth <= window.innerWidth
            );
          }, width),
        {
          timeoutMsg: `The Vega picker or welcome heading clipped at ${width}px`,
        },
      );
    }
  });

  it("reflows the window and opens the offline Ground Station radio guide", async () => {
    await browser.setWindowRect(null, null, 700, 760);
    const toggle = await $(navigationToggle);
    await toggle.waitForDisplayed({
      timeoutMsg: "The window manager did not provide a narrow viewport",
    });
    assert.ok(
      await browser.execute(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    );

    await openPage("/firmware");
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    await $("button=Radio update guide").click();
    await $("#radio-guide-title").waitForDisplayed();
    const dialog = await $("[role=dialog]");
    await dialog.$("button=Close guide").click();
    await $("#radio-guide-title").waitForDisplayed({ reverse: true });
    assert.equal(await $("button=Update Ground Station").isEnabled(), false);
    assert.equal(
      await $("button=Copy radio firmware to USB").isEnabled(),
      false,
    );

    await browser.setWindowRect(null, null, 1200, 760);
    await toggle.waitForExist({
      reverse: true,
      timeoutMsg: "The window manager did not provide a wide viewport",
    });
    await $("#app-navigation").waitForDisplayed();
  });

  it("puts enabled sidebar links in the native Tab order before units", async () => {
    // The embedded driver dispatches key events without the browser's native Tab action.
    const order = await browser.execute(() => {
      const nav = document.querySelector("#app-navigation");
      const stops = [
        ...nav.querySelectorAll("a, button, input, [tabindex]"),
      ].filter((el) => el.tabIndex >= 0 && !el.disabled);
      const units = nav.querySelector(".unit-switch input");
      return stops
        .slice(0, stops.indexOf(units) + 1)
        .map((el) =>
          el === units
            ? "units"
            : (el.getAttribute("href") ?? el.innerText.trim()),
        );
    });
    const setup = await hostCall("app", "usbAccessStatus");
    assert.deepEqual(order, [
      "#/flight-logs",
      "#/firmware",
      "https://catsystems.io/flights",
      ...(setup && !setup.installed ? ["Enable CATS USB access"] : []),
      "units",
    ]);
  });

  it("enters a page from the sidebar and closes a dropdown before returning", async () => {
    await browser.setWindowRect(null, null, 1200, 760);
    await $(navigationToggle).waitForExist({ reverse: true });
    await openPage("/flight-logs");
    const link = '#app-navigation a[href="#/firmware"]';
    await browser.execute(
      (selector) => document.querySelector(selector).focus(),
      link,
    );
    await browser.keys("Enter");
    const first = await $(".firmware-page button");
    await first.waitForDisplayed();
    await browser.waitUntil(() => first.isFocused());

    const picker = await $('.firmware-page input[role="combobox"]');
    await picker.click({ x: 0, y: 0 });
    const menu = await $(".v-select__content");
    await menu.waitForDisplayed();
    await browser.keys("Escape");
    await menu.waitForDisplayed({ reverse: true });
    await browser.waitUntil(() => picker.isFocused());
    await browser.keys("Escape");
    await browser.waitUntil(() => $(link).isFocused());
  });

  it("returns focus to the dialog opener before escaping to the sidebar", async () => {
    await openPage("/firmware");
    const guide = await $("button=Radio update guide");
    await guide.click({ x: 0, y: 0 });
    await browser.waitUntil(() =>
      browser.execute(
        () => !!document.activeElement.closest('[role="dialog"]'),
      ),
    );
    await browser.keys("Escape");
    await $("#radio-guide-title").waitForDisplayed({ reverse: true });
    await browser.waitUntil(() => guide.isFocused());
    assert.ok(
      await browser.execute(
        () =>
          document.activeElement.getBoundingClientRect().bottom <=
          document.querySelector("footer").getBoundingClientRect().top,
      ),
      "The footer covers the focused guide button",
    );
    await browser.keys("Escape");
    await browser.waitUntil(() =>
      $('#app-navigation a[href="#/firmware"]').isFocused(),
    );
  });

  it("imports a synthetic log through the native host and recovers from an empty file", async () => {
    await openPage("/flight-logs");
    await $("button=Choose flight log").waitForDisplayed();
    const { flightLog, invalidLog } = JSON.parse(
      execFileSync(process.execPath, [fixtureScript, "fixture"], {
        encoding: "utf8",
      }),
    );
    try {
      await dropFixture(flightLog);
      const current = await $(".current-log-heading");
      await current.waitForDisplayed();
      assert.match(await current.getText(), /synthetic-configurator-test\.cfl/);
      const summary = await $(".flight-summary");
      await summary.waitForDisplayed();
      assert.equal(await summary.$("dt").getText(), "Apogee");
      assert.match(await summary.$("dd").getText(), /^12\.0\s*m$/);
      await browser.waitUntil(
        () =>
          browser.execute(() =>
            Array.from(document.querySelectorAll(".js-plotly-plot")).some(
              (plot) => plot.data?.some((trace) => trace.y?.includes(12)),
            ),
          ),
        {
          timeoutMsg: "The synthetic log did not plot the expected 12 m sample",
        },
      );
      assert.equal(await $("button=Export CSV").isEnabled(), true);

      const theme = (
        await $(".theme-select .v-select__selection").getText()
      ).trim();
      const selectTheme = async (name) => {
        await $('.theme-select input[role="combobox"]').click({ x: 0, y: 0 });
        const menu = await $(".v-select__content");
        await menu.waitForDisplayed();
        await menu.$(`.v-list-item=${name}`).click();
        await menu.waitForDisplayed({ reverse: true });
      };
      try {
        for (const name of ["Light", "Classic", "Dark"]) {
          await selectTheme(name);
          await browser.waitUntil(() =>
            browser.execute((name) => {
              const mode = name === "Dark" ? "dark" : "light";
              const navigation = name === "Light" ? "light" : "dark";
              const chart =
                document.querySelector(".js-plotly-plot")?._fullLayout;
              return (
                document.querySelector(`.v-application.v-theme--${mode}`) &&
                [".v-app-bar", "#app-navigation", ".app-footer"].every(
                  (selector) =>
                    document.querySelector(
                      `${selector}.v-theme--${navigation}`,
                    ),
                ) &&
                chart?.paper_bgcolor ===
                  (mode === "dark" ? "#111214" : "#ffffff") &&
                chart.yaxis2?.title.text === "Velocity [m/s]"
              );
            }, name),
          );
        }
        await $("button=Export HTML").click();
        const output = process.env.CATS_DESKTOP_TEST_EXPORT_DIR;
        let file;
        await browser.waitUntil(async () => {
          file = (await readdir(output)).find((name) => name.endsWith(".html"));
          return Boolean(file);
        });
        const html = await readFile(join(output, file), "utf8");
        const [, options] = JSON.parse(
          html.match(/<script id="flight-data"[^>]*>([\s\S]*?)<\/script>/)[1],
        );
        assert.equal(options.theme, "dark");
        assert.equal(options.units, "metric");
        assert.equal(options.definitions.length, 3);
        assert.ok(html.includes("createPlotViewer"));
        assert.ok(!html.includes("/* VIEWER */"));
        assert.doesNotMatch(html, /<script\s+src=/);
      } finally {
        await selectTheme(theme);
      }

      await dropFixture(invalidLog);
      const error = await $(".flight-log-error");
      await error.waitForDisplayed();
      assert.match(await error.getText(), /file is empty/i);
      await current.waitForExist({ reverse: true });
      assert.equal(await $(".flight-summary").isExisting(), false);
      assert.equal(await $(".js-plotly-plot").isExisting(), false);

      await dropFixture(flightLog);
      const recovered = await $(".current-log-heading");
      await recovered.waitForDisplayed();
      assert.equal(await $(".flight-log-error").isExisting(), false);
      await checkHandoff(
        await recovered.$("button*=Open in Flights"),
        flightLog,
      );
    } finally {
      await rm(dirname(flightLog), { recursive: true, force: true });
    }
  });
});
