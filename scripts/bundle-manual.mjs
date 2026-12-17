// Refresh the checked-in fallback explicitly. Normal builds never need a network.
import { createHash } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import sharp from "sharp";

const revision = process.argv[2];
if (!/^[a-f0-9]{40}$/.test(revision)) {
  throw new Error("Usage: npm run manual:bundle -- <cats-embedded commit SHA>");
}
const root = join(import.meta.dirname, "../src/assets/manual");
const raw = "https://raw.githubusercontent.com/catsystems/cats-embedded/";
const clips = {
  "Beep-Bootup.png": "Vega_Bootup.mp3",
  "Beep-Moving-Ready.png": "Vega_Calibrating_to_Ready.mp3",
  "Beep-Ready.png": "Vega_Ready.mp3",
  "Beep-Testing.png": "Vega_Testing_Not_Armed.mp3",
  "Beep-Testing-Armed.png": "Vega_Testing_Armed.mp3",
};

// Retain the original Git object IDs so optimized images need no redownload.
function gitBlob(data) {
  return createHash("sha1")
    .update(`blob ${data.length}\0`)
    .update(data)
    .digest("hex");
}

async function download(url) {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`${response.status} fetching ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

const html = await download(raw + revision + "/docs/generated/manual.html");
const document = new JSDOM(html.toString()).window.document;
const images = {};
const files = new Map();
const sources = new Set(
  Array.from(document.querySelectorAll("article img"), (img) => img.src),
);
if (!sources.size || document.querySelector("script")) {
  throw new Error("Unexpected manual format.");
}
for (const src of sources) {
  if (!src.startsWith(raw + "main/docs/images/")) throw new Error(src);
  const encoded = src.slice((raw + "main/").length);
  const path = decodeURIComponent(encoded);
  if (path.split("/").some((part) => !part || part === "." || part === ".."))
    throw new Error(src);
  const name = path.split("/").at(-1);
  if (!/^[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp)$/.test(name))
    throw new Error(name);
  const original = await download(raw + revision + "/" + encoded);
  const { width, height, format } = await sharp(original).metadata();
  if (!["png", "jpeg", "webp"].includes(format)) throw new Error(name);
  let file = name;
  let bytes = original;
  if (format === "png") {
    const webp = await sharp(original)
      .webp({ lossless: true, effort: 5 })
      .toBuffer();
    if (webp.length < original.length) {
      file = name.replace(/\.png$/, ".webp");
      bytes = webp;
    }
  }
  if (files.has(file)) throw new Error(`Duplicate manual image: ${file}`);
  files.set(file, bytes);
  const audio = clips[name];
  if (audio) {
    const sound = await download("https://catsystems.io/manual-audio/" + audio);
    if (
      sound.toString("ascii", 0, 3) !== "ID3" &&
      !(sound[0] === 0xff && (sound[1] & 0xe0) === 0xe0)
    )
      throw new Error(`Invalid clip: ${audio}`);
    files.set(audio, sound);
  }
  images[path] = { sha: gitBlob(original), file, width, height, audio };
}
const manifest = { revision, htmlSha: gitBlob(html), images };
const previous = await readFile(join(root, "manifest.json"), "utf8").catch(
  (error) => {
    if (error.code !== "ENOENT") throw error;
    return '{"images":{}}';
  },
);
await mkdir(join(root, "media"), { recursive: true });
for (const [file, bytes] of files)
  await writeFile(join(root, "media", file), bytes);
await writeFile(join(root, "source.html"), html);
await writeFile(
  join(root, "manifest.json"),
  JSON.stringify(manifest, null, 2) + "\n",
);
// Only prune generated files listed by the prior edition.
for (const image of Object.values(JSON.parse(previous).images)) {
  for (const file of [image.file, image.audio]) {
    if (
      file &&
      /^[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp|mp3)$/.test(file) &&
      !files.has(file)
    ) {
      await unlink(join(root, "media", file));
    }
  }
}
process.stdout.write(`Bundled ${sources.size} figures from ${revision}.\n`);
