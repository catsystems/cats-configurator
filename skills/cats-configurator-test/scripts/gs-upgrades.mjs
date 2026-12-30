// Five released applications, every forward pair once. Descending steps
// position the bench unit for the next set of upgrades.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values, positionals: versions } = parseArgs({
  allowPositionals: true,
  options: {
    run: { type: "boolean" },
    volume: { type: "string" },
    "check-fat": { type: "boolean" },
  },
});
assert.equal(
  versions.length,
  5,
  "Supply five published GS versions, oldest first.",
);
for (const [i, version] of versions.entries()) {
  assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  if (i > 0) {
    assert(
      version.localeCompare(versions[i - 1], "en", { numeric: true }) > 0,
      "Versions must be distinct and in increasing order.",
    );
  }
}
const route = [4, 0, 1, 2, 3, 4, 0, 2, 4, 1, 3, 0, 3, 1, 4, 0, 4];
console.log(route.map((i) => versions[i]).join(" → "));
if (!values.run) {
  console.log(
    "Preview only. No devices accessed. Running this plan writes GS firmware 16 times.",
  );
  process.exit(0);
}
assert(values.volume, "Provide the mounted GS data volume with --volume.");
const volume = realpathSync(values.volume);
const driver = new URL("../../../tests/desktop/run.mjs", import.meta.url);
const read = (path) => readFileSync(path, "utf8").trim();

function snapshot(expected) {
  const { ground_station, telemetry_1, telemetry_2 } = JSON.parse(
    read(join(volume, "version.json")),
  );
  assert.equal(ground_station, expected, "Unexpected GS application version");
  assert(telemetry_1 && telemetry_2, "Both receiver versions must be readable");
  const files = new Map();
  for (const entry of readdirSync(volume, {
    recursive: true,
    withFileTypes: true,
  })) {
    const path = join(entry.parentPath, entry.name);
    const name = relative(volume, path);
    if (entry.isFile() && name !== "version.json") {
      files.set(
        name,
        createHash("sha256").update(readFileSync(path)).digest("hex"),
      );
    }
  }
  return { receivers: [telemetry_1, telemetry_2], files };
}

// Optional Linux verification on the normal CATS GS data volume only.
// UDisks checks the unmounted filesystem. It never runs a repair here.
function checkFat() {
  assert.equal(
    process.platform,
    "linux",
    "--check-fat requires Linux and UDisks2.",
  );
  const command = (file, ...args) =>
    execFileSync(file, args, { encoding: "utf8", timeout: 30000 }).trim();
  const disk = command(
    "findmnt",
    "-nro",
    "SOURCE",
    "-t",
    "vfat",
    "--mountpoint",
    volume,
  );
  assert.match(disk, /^\/dev\/sd[a-z]+$/);
  const block = basename(disk);
  const sys = () => realpathSync(join("/sys/class/block", block));
  const original = sys();
  let usb = original;
  while (usb !== "/" && !readdirSync(usb).includes("idVendor"))
    usb = dirname(usb);
  assert.equal(read(join(usb, "idVendor")), "239a");
  assert.equal(read(join(usb, "idProduct")), "80ab");
  assert.equal(read(join(usb, "product")), "CATS Ground Station");
  const action = (name) => {
    assert.equal(sys(), original, "Disk changed during FAT check");
    command("udisksctl", name, "--no-user-interaction", "-b", disk);
  };
  action("unmount");
  assert.equal(sys(), original);
  const result = command(
    "gdbus",
    "call",
    "--system",
    "--dest",
    "org.freedesktop.UDisks2",
    "--object-path",
    `/org/freedesktop/UDisks2/block_devices/${block}`,
    "--method",
    "org.freedesktop.UDisks2.Filesystem.Check",
    "{'auth.no_user_interaction': <true>}",
  );
  assert.equal(
    result,
    "(true,)",
    "FAT check failed. Inspect the unmounted GS.",
  );
  action("mount");
  console.log("Offline FAT check passed");
}

const baseline = snapshot(versions[route[0]]);
function verify(expected) {
  const { receivers, files } = snapshot(expected);
  assert.deepEqual(receivers, baseline.receivers, "Receiver versions changed");
  assert.equal(files.size, baseline.files.size, "GS file count changed");
  for (const [name, digest] of baseline.files) {
    assert(
      files.get(name) === digest,
      "GS file missing or changed. Inspect before continuing.",
    );
  }
}

for (const [step, index] of route.entries()) {
  const target = versions[index];
  if (step > 0) {
    console.log(`Step ${step}/16, ${versions[route[step - 1]]} → ${target}`);
    execFileSync(
      process.execPath,
      [fileURLToPath(driver), "gs", "--install-version", target],
      {
        env: {
          ...process.env,
          CATS_DESKTOP_TEST_GS_VOLUME: volume,
          CATS_DESKTOP_TEST_GS_SOURCE: versions[route[step - 1]],
          CATS_DESKTOP_TEST_GS_PLAN: versions.join(","),
        },
        stdio: "inherit",
      },
    );
  }
  verify(target);
  if (values["check-fat"]) {
    checkFat();
    verify(target);
  }
  console.log(
    `Verified ${target}, ${baseline.files.size} data files, receivers ${baseline.receivers.join(" and ")}`,
  );
}
