import manifest from "../assets/manual/manifest.json";
import { parseManual } from "./manualContent.js";

const htmlPath = "docs/generated/manual.html";
const bundledEdition = {
  base: manifest.revision,
  revision: manifest.revision,
  contentRevision: manifest.revision,
  htmlSha: manifest.htmlSha,
  images: {},
};
let unusableRevision;
const media = import.meta.glob("../assets/manual/media/*.{webp,jpg,jpeg,png}", {
  query: "?no-inline",
  import: "default",
  eager: true,
});
const sounds = import.meta.glob("../assets/manual/media/*.mp3", {
  query: "?inline",
  import: "default",
});

async function source(edition) {
  return (
    edition.html ?? (await import("../assets/manual/source.html?raw")).default
  );
}

// A transaction stores a whole edition, including all changed images. Nothing
// under construction can replace the last good copy or block opening the reader.
function storage(value) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("cats-user-manual", 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("editions");
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      request.onsuccess = () => request.result.close();
      reject(new Error("Manual storage is busy."));
    };
    request.onsuccess = () => {
      const db = request.result;
      try {
        const tx = db.transaction("editions", value ? "readwrite" : "readonly");
        const store = tx.objectStore("editions");
        const action = value
          ? store.put(value, "current")
          : store.get("current");
        tx.oncomplete = () => resolve(action.result);
        tx.onabort = () => reject(tx.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

async function current() {
  const saved = await storage().catch(() => null);
  return saved?.base === manifest.revision &&
    saved.revision !== unusableRevision
    ? saved
    : bundledEdition;
}

function imageUrl(path, bytes) {
  const extension = path.split(".").at(-1).toLowerCase();
  const type = "image/" + (extension === "jpg" ? "jpeg" : extension);
  return URL.createObjectURL(new Blob([bytes], { type }));
}

// Older editions predate the guided GS restart. Adapt only the obsolete
// instructions in the displayed copy, leaving the downloaded edition intact.
function showCurrentFirmwareSteps(article) {
  for (const label of article.querySelectorAll("strong")) {
    if (label.textContent === "Check devices & releases")
      label.textContent = "Check for updates";
  }
  const menu = "Settings → System → Update Firmware → Ground Station";
  const obsolete = [
    `If automatic bootloader entry is unavailable, use ${menu} on the device. Then return to the Configurator, check devices again, and start or retry the update.`,
    `If TinyUF2 does not start, select ${menu} on the device. Select Check for updates in the Configurator and retry.`,
  ];
  for (const paragraph of article.querySelectorAll("p")) {
    const text = paragraph.textContent;
    if (
      text ===
      "Open Firmware Updates, select Check for updates, and verify the Ground Station detected from its version.json information."
    ) {
      paragraph.textContent =
        "Open Firmware Updates. Configurator checks for your Ground Station automatically. If it doesn’t appear, select Check for updates. Review the installed and available versions.";
      continue;
    }
    const previous = obsolete.find((step) => text.startsWith(step));
    if (!previous) continue;
    paragraph.classList.add("notice");
    paragraph.textContent = text.replace(
      previous,
      `If Configurator asks you to restart the Ground Station, choose ${menu} on the device. On older firmware, choose Settings → General → Start Bootloader. Leave USB connected. Configurator continues automatically. If the wait expires, select Check for updates again and choose the recovery drive.`,
    );
  }
}

async function render(edition) {
  const { article, edition: date, images } = parseManual(await source(edition));
  // Move the sanitized article out of the inert template before assigning
  // media sources. WebKit can reject audio loaded in the template document.
  document.adoptNode(article);
  showCurrentFirmwareSteps(article);
  const urls = [];
  const release = () => urls.forEach((url) => URL.revokeObjectURL(url));
  try {
    for (const [img, path] of images) {
      const bundled = manifest.images[path];
      const changed = edition.images[path];
      const file = changed ?? bundled;
      if (!file) throw new Error("Missing manual image.");
      img.width = file.width;
      img.height = file.height;
      img.loading = "lazy";
      img.decoding = "async";
      if (changed) {
        const url = imageUrl(path, changed.bytes);
        urls.push(url);
        img.src = url;
      } else {
        img.src = media["../assets/manual/media/" + bundled.file];
      }
      if (bundled?.audio) {
        const audio = document.createElement("audio");
        // WebKitGTK may terminate the web process when it tries to preload
        // audio on a system without the GStreamer playback plugins.
        if (!audio.canPlayType("audio/mpeg")) {
          const note = document.createElement("small");
          note.className = "manual-audio-unavailable";
          note.textContent =
            "Audio example unavailable. This device needs MP3 playback support.";
          img.after(note);
          continue;
        }
        audio.controls = true;
        audio.preload = "metadata";
        audio.setAttribute("aria-label", img.alt || "Audio example");
        audio.src = await sounds["../assets/manual/media/" + bundled.audio]();
        img.after(audio);
      }
    }
    return {
      article,
      edition: date,
      revision: edition.contentRevision,
      release,
    };
  } catch (error) {
    release();
    throw error;
  }
}

export async function loadManual() {
  const edition = await current();
  try {
    return await render(edition);
  } catch (error) {
    if (edition === bundledEdition) throw error;
    // Don't tell the server we already have a copy that can't be opened.
    unusableRevision = edition.revision;
    return render(bundledEdition);
  }
}

async function decodeImage(path, bytes) {
  const image = new Image();
  image.src = imageUrl(path, bytes);
  try {
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    if (!width || !height || width * height > 25000000)
      throw new Error("Invalid image dimensions.");
    return { width, height };
  } finally {
    URL.revokeObjectURL(image.src);
  }
}

async function update(automatic) {
  const last = await current();
  const host = window.cats.manual;
  const catalog = await host.catalog(last.revision, automatic);
  if (!catalog) return { updated: false, revision: last.contentRevision };
  const { revision, files } = catalog;
  const htmlSha = files[htmlPath];
  let updated = htmlSha !== last.htmlSha;
  const next = { base: manifest.revision, revision, htmlSha, images: {} };
  if (htmlSha !== manifest.htmlSha) {
    next.html = !updated
      ? last.html
      : new TextDecoder("utf-8", { fatal: true }).decode(
          new Uint8Array(await host.download(revision, htmlPath, htmlSha)),
        );
  }
  const { images } = parseManual(await source(next));
  let total = 0;
  for (const path of new Set(images.values())) {
    const sha = files[path];
    if (!sha) throw new Error("Missing manual image.");
    const bundled = manifest.images[path];
    const previous = last.images[path] ?? bundled;
    if (previous?.sha !== sha) updated = true;
    if (bundled?.sha === sha) continue;
    if (previous?.sha === sha) {
      next.images[path] = previous;
    } else {
      const bytes = new Uint8Array(await host.download(revision, path, sha));
      next.images[path] = { sha, bytes, ...(await decodeImage(path, bytes)) };
    }
    total += next.images[path].bytes.byteLength;
    if (total > 32 * 1024 * 1024)
      throw new Error("Manual update is too large.");
  }
  next.contentRevision = updated ? revision : last.contentRevision;
  await storage(next);
  unusableRevision = undefined;
  return { updated, revision: next.contentRevision };
}

const lastCheckKey = "cats-manual-checked-" + manifest.revision;
let pending;

export function checkManualUpdate(automatic = false) {
  pending ??= update(automatic)
    .then((result) => {
      try {
        localStorage.setItem(lastCheckKey, String(Date.now()));
      } catch {
        // A failed timestamp write does not invalidate the downloaded edition.
      }
      return result;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

export function scheduleManualUpdates() {
  function check() {
    if (navigator.onLine === false) return;
    try {
      const elapsed = Date.now() - Number(localStorage.getItem(lastCheckKey));
      if (!unusableRevision && elapsed >= 0 && elapsed < 86400000) return;
    } catch {
      // Storage may be unavailable in a private webview.
    }
    // Connectivity and storage failures are silent unless the user asks.
    checkManualUpdate(true).catch(() => {});
  }
  check();
  const timer = setInterval(check, 3600000);
  window.addEventListener("online", check);
  return () => {
    clearInterval(timer);
    window.removeEventListener("online", check);
  };
}
