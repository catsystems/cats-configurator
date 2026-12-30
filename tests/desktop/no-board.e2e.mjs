/* global before, describe, it */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { $, $$, browser } from "@wdio/globals";
import packageJson from "../../package.json" with { type: "json" };
import manual from "../../src/assets/manual/manifest.json" with { type: "json" };
import {
  checkHandoff,
  hostCall,
  navigationToggle,
  openPage,
  selectMainWindow,
} from "./support.mjs";

const fixtureScript = join(
  import.meta.dirname,
  "../../skills/cats-configurator-test/scripts/check.mjs",
);

async function dropFixture(path) {
  // Deliver the same event the Tauri window receives from an OS file drop.
  await browser.execute(async (file) => {
    await window.__TAURI_INTERNALS__.invoke("plugin:event|emit_to", {
      target: { kind: "Window", label: "main" },
      event: "tauri://drag-drop",
      payload: { paths: [file], position: { x: 0, y: 0 } },
    });
  }, path);
}

async function escapeDialog(opener) {
  await browser.waitUntil(() =>
    browser.execute(() => !!document.activeElement.closest('[role="dialog"]')),
  );
  await browser.keys("Escape");
  await $(".v-dialog.v-overlay--active").waitForExist({ reverse: true });
  await browser.waitUntil(() => opener.isFocused());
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

    await $('.port-selector input[role="combobox"]').click({ x: 0, y: 0 });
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
    const setup = await $(".v-list-item=Enable CATS USB Access");
    if (process.platform !== "linux") {
      assert.equal(status, null);
      assert.equal(await setup.isExisting(), false);
      return;
    }
    if (status.installed) {
      assert.equal(await setup.isExisting(), false);
      return;
    }
    await browser.setWindowRect(null, null, 1200, 760);
    await $(navigationToggle).waitForExist({ reverse: true });
    await setup.waitForDisplayed();
    await setup.click();
    await $("#usb-access-title").waitForDisplayed();
    if (status.canAuthenticate) await $("button=Use a terminal").click();
    const command = await $(".terminal-command textarea");
    await command.waitForDisplayed();
    assert.match(await command.getValue(), /udevadm control --reload-rules/);
    assert.match(await command.getValue(), /70-cats-devices\.rules/);
    await browser.execute(() =>
      document.querySelector(".terminal-command textarea").focus(),
    );
    await escapeDialog(setup);

    await browser.setWindowRect(null, null, 700, 760);
    const toggle = await $(navigationToggle);
    await toggle.waitForDisplayed();
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    await setup.waitForDisplayed();
    await setup.click();
    await $("#usb-access-title").waitForDisplayed();
    await escapeDialog(toggle);
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  });

  it("keeps keyboard focus when a wide sidebar becomes a compact drawer", async () => {
    await browser.setWindowRect(null, null, 1200, 760);
    await $(navigationToggle).waitForExist({ reverse: true });
    const link = await $('#app-navigation a[href="#/flight-logs"]');
    await browser.execute((element) => element.focus(), link);
    await browser.setWindowRect(null, null, 346, 760);
    const toggle = await $(navigationToggle);
    await toggle.waitForDisplayed();
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    assert.equal(await link.isFocused(), true);
    await browser.keys("Escape");
    await browser.waitUntil(() => toggle.isFocused());
  });

  it("returns from Home to the first enabled link and from updates to the footer", async () => {
    for (const width of [1200, 700]) {
      await browser.setWindowRect(null, null, width, 760);
      const compact = width === 700;
      await $(navigationToggle).waitForExist({ reverse: !compact });
      await browser.execute(() =>
        document.querySelector(".home-card a").focus(),
      );
      await browser.keys("Escape");
      await browser.waitUntil(() =>
        $('#app-navigation a[href="#/flight-logs"]').isFocused(),
      );
      if (compact) {
        await browser.keys("Escape");
        await browser.waitUntil(() => $(navigationToggle).isFocused());
      }

      const version = await $("footer .app-version");
      await version.waitForEnabled();
      // The desktop profile disables the updater. Simulate only this check.
      await browser.execute(() => {
        const app = window.cats.app;
        const original = app.checkUpdate;
        try {
          app.checkUpdate = async () => ({
            version: "9.9.9",
            canInstall: false,
          });
          document.querySelector("footer .app-version").click();
        } finally {
          app.checkUpdate = original;
        }
      });
      await escapeDialog(version);
    }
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

  it("offers the same support links on Home and in the collapsed sidebar group", async () => {
    await browser.setWindowRect(null, null, 1200, 760);
    await $(navigationToggle).waitForExist({ reverse: true });
    const toggle = await $(".community-toggle");
    assert.equal((await $(".home-manual").getText()).trim(), "User Manual");
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    assert.equal(
      await $(
        '#app-navigation a[href="https://catsystems.io/flights"]',
      ).isExisting(),
      false,
    );
    await toggle.click();
    await $("#community-links .support-email").waitForDisplayed();
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    for (const area of ["main", "#app-navigation"]) {
      const links = await $(`${area} .community-links`);
      assert.equal(
        (
          await links.$('a[href="https://catsystems.io/contact"]').getText()
        ).trim(),
        "Contact Us",
      );
      assert.deepEqual(
        await links.$$("a").map((link) => link.getAttribute("href")),
        [
          "https://catsystems.io/flights",
          "https://discord.gg/r7ErmSNvsy",
          "https://github.com/catsystems",
          "https://github.com/catsystems/cats-configurator/issues",
          "https://catsystems.io/contact",
          "mailto:info@catsystems.io",
        ],
      );
      assert.equal(
        await links.$(".support-email").getText(),
        "info@catsystems.io",
      );
      // The embedded driver doesn't move the native pointer on every platform.
      const github = await links.$('a[href="https://github.com/catsystems"]');
      await browser.execute((link) => {
        link.dispatchEvent(new PointerEvent("pointerenter"));
      }, github);
      const preview = await $(".link-preview");
      await preview.waitForDisplayed();
      assert.equal(await preview.getText(), await github.getAttribute("href"));
      assert.ok(
        await browser.execute((element) => {
          const box = element.getBoundingClientRect();
          return (
            box.left === 0 &&
            Math.abs(box.bottom - window.innerHeight) < 1 &&
            getComputedStyle(element).pointerEvents === "none"
          );
        }, preview),
      );
      await browser.execute((link) => {
        link.dispatchEvent(new PointerEvent("pointerleave"));
      }, github);
      await preview.waitForExist({ reverse: true });
    }
    await toggle.click();
    await $("#community-links a").waitForExist({ reverse: true });
  });

  it("opens the connection guide in the main viewer and focuses its sidebar link on Escape", async () => {
    await $(".home-card a").click();
    await browser.waitUntil(() => $(".manual-article #loc-21").isFocused());
    assert.ok((await browser.getUrl()).endsWith("#/manual?section=loc-21"));
    assert.equal(await $("main .user-manual").isDisplayed(), true);
    assert.equal(await $(".v-dialog.v-overlay--active").isExisting(), false);
    await browser.keys("Escape");
    await browser.waitUntil(() => $(".open-manual").isFocused());
    await $("a.app-brand").click();
    await $(".home-card").waitForDisplayed();
  });

  it("loads the bundled manual and navigates its contents, search and images offline", async () => {
    await $(".home-manual").click();
    await $(".manual-search input").waitForDisplayed();
    assert.ok((await browser.getUrl()).endsWith("#/manual"));
    assert.equal(await $(".open-manual").getAttribute("aria-current"), "page");
    const files = Object.values(manual.images);
    const media = await browser.execute(() => {
      const article = document.querySelector(".manual-article");
      const images = [...article.querySelectorAll("img")];
      const clips = [...article.querySelectorAll("audio")];
      return {
        supportsMp3: !!document
          .createElement("audio")
          .canPlayType("audio/mpeg"),
        unavailable: article.querySelectorAll(".manual-audio-unavailable")
          .length,
        images: images.length,
        clips: clips.length,
        local: [...images, ...clips].every(
          ({ src }) =>
            src &&
            (!/^https?:/i.test(src) ||
              new URL(src).origin === window.location.origin),
        ),
      };
    });
    const clipCount = files.filter((file) => file.audio).length;
    assert.equal(media.images, files.length);
    assert.equal(media.clips, media.supportsMp3 ? clipCount : 0);
    assert.equal(media.unavailable, media.supportsMp3 ? 0 : clipCount);
    assert.equal(media.local, true);
    await browser.execute(() => {
      const article = document.querySelector(".manual-article");
      for (const image of article.querySelectorAll("img"))
        image.loading = "eager";
    });
    await browser.waitUntil(
      () =>
        browser.execute(() => {
          const article = document.querySelector(".manual-article");
          return (
            [...article.querySelectorAll("img")].every(
              (img) => img.complete && img.naturalWidth > 0,
            ) &&
            [...article.querySelectorAll("audio")].every(
              (clip) => clip.controls && clip.readyState > 0 && !clip.error,
            )
          );
        }),
      { timeoutMsg: "A bundled manual image or audio clip did not load" },
    );

    await $('button[aria-label="Contents"]').click();
    await $(".manual-contents").$("button=Glossary").click();
    await browser.waitUntil(() => $(".manual-article #loc-1").isFocused());
    const divider = await $(".contents-divider");
    await divider.waitForDisplayed();
    assert.equal(await divider.getAttribute("aria-orientation"), "vertical");
    const paneWidth = () =>
      browser.execute(
        () => document.querySelector(".manual-contents").clientWidth,
      );
    const initial = await paneWidth();
    await browser.execute((el) => el.focus(), divider);
    await browser.keys("ArrowLeft");
    await browser.waitUntil(async () => (await paneWidth()) < initial);
    await browser.keys("ArrowRight");
    await browser.waitUntil(async () => (await paneWidth()) === initial);
    await $(".manual-contents").$("button=Disclaimer").click();
    await browser.waitUntil(() => $(".manual-article #loc-2").isFocused());
    assert.equal(await $(".manual-contents").isDisplayed(), true);
    const search = await $(".manual-search input");
    await search.click();
    await search.setValue("CATS Vega");
    const count = await $(".manual-count");
    await browser.waitUntil(async () =>
      /^1 of \d+$/.test(await count.getText()),
    );
    const total = Number((await count.getText()).split(" ").at(-1));
    assert.ok(total > 2);
    assert.equal(await $(".manual-contents").isDisplayed(), true);
    const waitForMatch = async (index) => {
      await browser.waitUntil(
        async () =>
          (await count.getText()) === index + " of " + total &&
          (await browser.execute(() => {
            const view = document
              .querySelector(".manual-article")
              .getBoundingClientRect();
            const mark = document
              .querySelector(".manual-match")
              ?.getBoundingClientRect();
            return mark && mark.top >= view.top && mark.bottom <= view.bottom;
          })),
      );
    };
    await waitForMatch(1);
    const preview = await $(".manual-preview .match-context");
    const firstPreview = await preview.getText();
    assert.match(firstPreview, /CATS Vega/i);
    const first = await $(".manual-article").getProperty("scrollTop");
    await $('button[aria-label="Previous match"]').click();
    await waitForMatch(total);
    assert.notEqual(await preview.getText(), firstPreview);
    assert.ok((await $(".manual-article").getProperty("scrollTop")) > first);
    await $('button[aria-label="Next match"]').click();
    await waitForMatch(1);
    await search.click();
    await browser.keys("Enter");
    await waitForMatch(2);
    assert.equal(await search.getValue(), "CATS Vega");
    await $('button[aria-label="All matches"]').click();
    const result = await $(".manual-results .match-option[aria-current=true]");
    await result.waitForDisplayed();
    assert.match(await result.getText(), /CATS Vega/i);
    await browser.keys("Escape");
    await $(".manual-results").waitForDisplayed({ reverse: true });
    assert.equal(await search.getValue(), "CATS Vega");
    await waitForMatch(2);
    await $('button[aria-label="All matches"]').click();
    await $(
      '.manual-results .match-option[aria-posinset="3"]',
    ).waitForDisplayed();
    await $('.manual-results .match-option[aria-posinset="3"]').click();
    await waitForMatch(3);
    await $(".manual-results").waitForDisplayed({ reverse: true });
    await search.click();
    await browser.keys("Escape");
    await $(".manual-match").waitForExist({ reverse: true });
    assert.equal(await $(".manual-preview").isExisting(), false);
    assert.equal(await search.isFocused(), true);

    const image = await $$(".manual-image")[0];
    await browser.execute(
      (button) => button.scrollIntoView({ block: "center" }),
      image,
    );
    await image.click();
    await $(".manual-zoom img").waitForDisplayed();
    await browser.keys("Escape");
    await browser.waitUntil(() => image.isFocused());
    await $("a.app-brand").click();
    await $(".home-card").waitForDisplayed();
  });

  it("keeps search and reading in view on a narrow manual page", async () => {
    await browser.setWindowRect(null, null, 700, 760);
    const toggle = await $(navigationToggle);
    await toggle.waitForDisplayed();
    await toggle.click();
    await $(".open-manual").click();
    await $(".manual-search input").waitForDisplayed();
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    await browser.setWindowRect(null, null, 390, 760);
    await $('button[aria-label="Contents"] svg').waitForDisplayed();
    await $('button[aria-label="Contents"]').click();
    await $(".manual-contents").$("button=Glossary").click();
    await browser.waitUntil(() => $(".manual-article #loc-1").isFocused());
    const divider = await $(".contents-divider");
    assert.equal(await divider.getAttribute("aria-orientation"), "horizontal");
    const paneHeight = () =>
      browser.execute(
        () => document.querySelector(".manual-contents").clientHeight,
      );
    const initial = await paneHeight();
    await browser.execute((el) => el.focus(), divider);
    await browser.keys("ArrowDown");
    await browser.waitUntil(async () => (await paneHeight()) > initial);
    await browser.keys("ArrowUp");
    await browser.waitUntil(async () => (await paneHeight()) === initial);
    const field = await $(".manual-search input");
    await field.setValue("flight");
    await $(".manual-match").waitForDisplayed();
    await $(".manual-preview mark").waitForDisplayed();
    await $('button[aria-label="Next match"]').click();
    await browser.waitUntil(async () =>
      (await $(".manual-count").getText()).startsWith("2 of "),
    );
    assert.ok(
      await browser.execute(() => {
        const header = document.querySelector(".manual-header");
        const text = document.querySelector(".manual-article");
        return (
          header.scrollWidth <= header.clientWidth &&
          text.clientHeight > 100 &&
          document.documentElement.scrollWidth <= window.innerWidth
        );
      }),
    );
    await field.click();
    await browser.keys("Escape");
    await $(".manual-match").waitForExist({ reverse: true });
    assert.equal(await $(".manual-contents").isDisplayed(), true);
    await browser.keys("Escape");
    await $(".manual-contents").waitForExist({ reverse: true });
    await browser.keys("Escape");
    await browser.waitUntil(() => $(".open-manual").isFocused());
    await browser.keys("Escape");
    await browser.waitUntil(() => toggle.isFocused());
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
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
    await $("#radio-guide-title").waitForExist({ reverse: true });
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

  it("puts enabled sidebar links before the units and theme switches in Tab order", async () => {
    // The embedded driver dispatches key events without the browser's native Tab action.
    const order = await browser.execute(() => {
      const nav = document.querySelector("#app-navigation");
      const stops = [
        ...nav.querySelectorAll("a, button, input, [tabindex]"),
      ].filter((el) => el.tabIndex >= 0 && !el.disabled);
      return stops.map((el) =>
        el.matches('input[role="switch"]')
          ? el.getAttribute("aria-label")
          : (el.getAttribute("href") ?? el.textContent.trim()),
      );
    });
    const setup = await hostCall("app", "usbAccessStatus");
    assert.deepEqual(order, [
      "#/flight-logs",
      "#/firmware",
      ...(setup && !setup.installed ? ["Enable CATS USB Access"] : []),
      "#/manual",
      "Community & Support",
      "Use Imperial Units",
      "Dark Mode",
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
    const first = await $("button=Check for updates");
    await first.waitForDisplayed();
    await browser.waitUntil(() => first.isFocused());

    const picker = await $$('.firmware-page input[role="combobox"]')[0];
    await picker.click({ x: 0, y: 0 });
    const menu = await $(".v-select__content");
    await menu.waitForDisplayed();
    await browser.keys("Escape");
    await menu.waitForExist({ reverse: true });
    await browser.waitUntil(() => picker.isFocused());
    await browser.keys("Escape");
    await browser.waitUntil(() => $(link).isFocused());
  });

  it("returns focus to the dialog opener before escaping to the sidebar", async () => {
    await openPage("/firmware");
    const guide = await $("button=Radio update guide");
    await guide.click({ x: 0, y: 0 });
    await escapeDialog(guide);
    await $("#radio-guide-title").waitForExist({ reverse: true });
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
      const apogee = await summary.$("div:first-child");
      assert.equal(await apogee.$("dt").getText(), "Apogee");
      assert.match(await apogee.$("dd").getText(), /^12\.0\s*m$/);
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

      const toggle = await $('.theme-switch input[role="switch"]');
      const wasDark = await toggle.isSelected();
      const setDarkMode = async (enabled) => {
        if ((await toggle.isSelected()) !== enabled) {
          await $(".theme-switch label").click();
          await browser.waitUntil(
            async () => (await toggle.isSelected()) === enabled,
          );
        }
      };
      try {
        for (const theme of ["light", "dark"]) {
          await setDarkMode(theme === "dark");
          await browser.waitUntil(() =>
            browser.execute((mode) => {
              const chart =
                document.querySelector(".js-plotly-plot")?._fullLayout;
              return (
                document.querySelector(`.v-application.v-theme--${mode}`) &&
                [".v-app-bar", "#app-navigation", ".app-footer"].every(
                  (selector) =>
                    document.querySelector(`${selector}.v-theme--dark`),
                ) &&
                chart?.paper_bgcolor ===
                  (mode === "dark" ? "#111214" : "#ffffff") &&
                chart.yaxis2?.title.text === "Velocity [m/s]"
              );
            }, theme),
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
        await setDarkMode(wasDark);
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
