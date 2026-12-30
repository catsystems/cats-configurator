import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import manifest from "@/assets/manual/manifest.json";
import { parseManual } from "@/modules/manualContent.js";
import {
  checkManualUpdate,
  loadManual,
  scheduleManualUpdates,
} from "@/modules/userManual.js";

const root = "src/assets/manual/";
const htmlPath = "docs/generated/manual.html";
const source = readFileSync(root + "source.html", "utf8");
const firstImage = Object.keys(manifest.images)[0];
const files = {
  [htmlPath]: manifest.htmlSha,
  ...Object.fromEntries(
    Object.entries(manifest.images).map(([path, file]) => [path, file.sha]),
  ),
};
const revision = "a".repeat(40);
const content = "b".repeat(40);
const manual = { catalog: vi.fn(), download: vi.fn() };
const encode = (html) => new TextEncoder().encode(html).buffer;
const newer = source.replace("18 September 2026", "12 December 2026");

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("cats", { manual, app: { openExternal: vi.fn() } });
  manual.catalog.mockReset().mockResolvedValue(null);
  manual.download.mockReset();
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("offline manual", () => {
  it("opens the complete bundled edition without storage or a network", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue(
      "maybe",
    );
    vi.stubGlobal("indexedDB", undefined);
    const book = await loadManual();
    expect(book.revision).toBe(manifest.revision);
    expect(book.edition).toBe("18 September 2026");
    expect(book.article.querySelectorAll("h2")).toHaveLength(11);
    expect(book.article.querySelector("#loc-21").textContent).toMatch(
      /Connection/,
    );
    const gs = book.article.querySelector("#loc-45 + ol");
    expect(gs.textContent).toContain(
      "checks for your Ground Station automatically",
    );
    expect(gs.textContent).toContain("Check for updates");
    expect(gs.nextElementSibling.textContent).toContain("Start Bootloader");
    expect(gs.nextElementSibling.textContent).toContain(
      "Configurator continues automatically",
    );
    expect(gs.nextElementSibling.textContent).toContain("1200-baud reset");
    const images = [...book.article.querySelectorAll("img")];
    const clips = [...book.article.querySelectorAll("audio")];
    expect(images).toHaveLength(45);
    expect(clips).toHaveLength(5);
    for (const el of [...images, ...clips]) {
      expect(el.ownerDocument).toBe(document);
      expect(el.getAttribute("src")).toBeTruthy();
      expect(el.getAttribute("src")).not.toMatch(/^(https?:|undefined)/);
    }
    expect(manual.catalog).not.toHaveBeenCalled();
    expect(manual.download).not.toHaveBeenCalled();
    book.release();
  });

  it("keeps all figures readable without starting unsupported MP3 playback", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("");
    const book = await loadManual();
    expect(book.article.querySelectorAll("img")).toHaveLength(45);
    expect(book.article.querySelector("audio")).toBeNull();
    const notes = book.article.querySelectorAll(".manual-audio-unavailable");
    expect(notes).toHaveLength(5);
    expect(notes[0].textContent).toContain("MP3");
    book.release();
  });

  it("keeps the original HTML identity, manifest and offline media in sync", () => {
    const hash = createHash("sha1")
      .update("blob " + Buffer.byteLength(source) + "\0")
      .update(source)
      .digest("hex");
    expect(hash).toBe(manifest.htmlSha);
    const { images } = parseManual(source);
    expect(new Set(images.values())).toEqual(
      new Set(Object.keys(manifest.images)),
    );
    const names = Object.values(manifest.images).flatMap(({ file, audio }) =>
      audio ? [file, audio] : [file],
    );
    expect(readdirSync(root + "media").sort()).toEqual(names.sort());
  });

  it("strips active attributes and keeps external links inside the host policy", async () => {
    const { article } = parseManual(
      source.replace(
        "<h1>",
        '<h1 style="position:fixed" class="v-overlay" onclick="alert()">',
      ),
    );
    expect(article.querySelector("h1").attributes).toHaveLength(0);
    expect(article.querySelector("[src],[style],[onclick]")).toBeNull();
    const link = article.querySelector('a[href="#"]');
    expect(link.dataset.externalUrl).toBe("https://discord.gg/r7ErmSNvsy");
    link.click();
    expect(window.cats.app.openExternal).toHaveBeenCalledWith(
      "https://discord.gg/r7ErmSNvsy",
    );
    expect(article.querySelector('a[href="#sec-AdvancedInfo"]')).not.toBeNull();
  });

  it.each([
    ["<h1>", "<script></script><h1>"],
    ["<h1>", "<iframe></iframe><h1>"],
    ["#sec-AdvancedInfo", "#missing"],
    ["https://raw.githubusercontent.com/", "https://untrusted.example/"],
    ["https://discord.gg/", "javascript:"],
  ])(
    "rejects unsupported or broken content replacing %s",
    (original, change) => {
      expect(() => parseManual(source.replaceAll(original, change))).toThrow();
    },
  );
});

describe("manual updates", () => {
  it("reuses an in-flight check and skips files on unrelated repository changes", async () => {
    manual.catalog.mockResolvedValueOnce({ revision, files });
    const first = checkManualUpdate();
    expect(checkManualUpdate()).toBe(first);
    await expect(first).resolves.toEqual({
      updated: false,
      revision: manifest.revision,
    });
    expect(manual.catalog).toHaveBeenCalledExactlyOnceWith(
      manifest.revision,
      false,
    );
    await checkManualUpdate();
    expect(manual.catalog).toHaveBeenLastCalledWith(revision, false);
    expect(manual.download).not.toHaveBeenCalled();
  });

  it("installs only changed HTML, keeps an open book stable and survives a failed update", async () => {
    const opened = await loadManual();
    manual.catalog.mockResolvedValueOnce({
      revision,
      files: { ...files, [htmlPath]: content },
    });
    manual.download.mockResolvedValueOnce(encode(newer));
    await expect(checkManualUpdate()).resolves.toEqual({
      updated: true,
      revision,
    });
    expect(manual.download).toHaveBeenCalledExactlyOnceWith(
      revision,
      htmlPath,
      content,
    );
    expect(opened.edition).toBe("18 September 2026");
    expect((await loadManual()).edition).toBe("12 December 2026");

    manual.catalog.mockResolvedValueOnce({
      revision: "next",
      files: { ...files, [htmlPath]: "changed", [firstImage]: "changed" },
    });
    manual.download
      .mockResolvedValueOnce(encode(source))
      .mockRejectedValueOnce(new Error("Offline"));
    await expect(checkManualUpdate()).rejects.toThrow("Offline");
    expect((await loadManual()).edition).toBe("12 December 2026");
    await checkManualUpdate();
    expect(manual.catalog).toHaveBeenLastCalledWith(revision, false);
  });

  it("validates, caches and releases a changed image, and reuses it on the next check", async () => {
    const create = vi.fn(() => "blob:figure");
    const revoke = vi.fn();
    vi.stubGlobal("URL", { createObjectURL: create, revokeObjectURL: revoke });
    const decode = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      "Image",
      class {
        naturalWidth = 240;
        naturalHeight = 80;
        decode = decode;
      },
    );
    const updatedFiles = { ...files, [firstImage]: content };
    manual.catalog.mockResolvedValueOnce({ revision, files: updatedFiles });
    manual.download.mockResolvedValueOnce(new Uint8Array([1, 2, 3]).buffer);
    await expect(checkManualUpdate()).resolves.toEqual({
      updated: true,
      revision,
    });
    expect(manual.download).toHaveBeenCalledExactlyOnceWith(
      revision,
      firstImage,
      content,
    );
    const book = await loadManual();
    const image = book.article.querySelector("img");
    expect(image.src).toBe("blob:figure");
    expect(image.width).toBe(240);
    expect(revoke).toHaveBeenCalledTimes(1);
    book.release();
    expect(revoke).toHaveBeenCalledTimes(2);
    manual.catalog.mockResolvedValueOnce({
      revision: "unrelated",
      files: updatedFiles,
    });
    await expect(checkManualUpdate()).resolves.toEqual({
      updated: false,
      revision,
    });
    expect(manual.download).toHaveBeenCalledTimes(1);
    manual.catalog.mockResolvedValueOnce({
      revision: "broken",
      files: { ...files, [firstImage]: "bad" },
    });
    manual.download.mockResolvedValueOnce(new ArrayBuffer(1));
    decode.mockRejectedValueOnce(new Error("Corrupt"));
    await expect(checkManualUpdate()).rejects.toThrow("Corrupt");
    expect((await loadManual()).revision).toBe(revision);
  });

  it("falls back after cache damage and repairs it even if the remote head is unchanged", async () => {
    const save = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(
      function (value, key) {
        return save.call(this, { ...value, html: "damaged" }, key);
      },
    );
    manual.catalog.mockResolvedValue({
      revision,
      files: { ...files, [htmlPath]: content },
    });
    manual.download.mockResolvedValue(encode(newer));
    await checkManualUpdate();
    expect((await loadManual()).revision).toBe(manifest.revision);
    await checkManualUpdate();
    expect(manual.catalog).toHaveBeenLastCalledWith(manifest.revision, false);
    expect((await loadManual()).edition).toBe("12 December 2026");
  });

  it("refuses incomplete and unwritable editions", async () => {
    manual.catalog.mockResolvedValueOnce({
      revision,
      files: { [htmlPath]: manifest.htmlSha },
    });
    await expect(checkManualUpdate()).rejects.toThrow("Missing manual image");
    manual.catalog.mockResolvedValueOnce({
      revision,
      files: { ...files, [htmlPath]: content },
    });
    manual.download.mockResolvedValueOnce(encode(newer));
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
      throw new Error("Full");
    });
    await expect(checkManualUpdate()).rejects.toThrow("Full");
    expect((await loadManual()).revision).toBe(manifest.revision);
  });

  it("checks on reconnect, throttles automatic checks, and allows an explicit retry", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const stop = scheduleManualUpdates();
    try {
      expect(manual.catalog).not.toHaveBeenCalled();
      online.mockReturnValue(true);
      window.dispatchEvent(new Event("online"));
      await checkManualUpdate();
      expect(manual.catalog).toHaveBeenCalledExactlyOnceWith(
        manifest.revision,
        true,
      );
      vi.advanceTimersByTime(23 * 3600000);
      window.dispatchEvent(new Event("online"));
      await checkManualUpdate();
      expect(manual.catalog).toHaveBeenCalledTimes(2);
      expect(manual.catalog).toHaveBeenLastCalledWith(manifest.revision, false);
      vi.advanceTimersByTime(24 * 3600000);
      await checkManualUpdate();
      expect(manual.catalog).toHaveBeenCalledTimes(3);
      expect(manual.catalog).toHaveBeenLastCalledWith(manifest.revision, true);
    } finally {
      stop();
    }
  });
});
