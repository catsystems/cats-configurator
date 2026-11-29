import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const cli = fileURLToPath(
  new URL("../node_modules/@tauri-apps/cli/tauri.js", import.meta.url),
);
const env = { ...process.env };

function git(...args) {
  const result = spawnSync("git", ["--no-optional-locks", ...args], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.status === 0) return result.stdout.trim();
}

// Packagers building a source snapshot can supply its revision explicitly.
if (!env.CATS_BUILD_REVISION && git("rev-parse", "--show-prefix") === "") {
  const revision = git("rev-parse", "--short", "HEAD");
  const status = git("status", "--porcelain", "--untracked-files=normal");
  if (revision && status !== undefined) {
    env.CATS_BUILD_REVISION = status ? `${revision}-dirty` : revision;
  }
}

if (env.CI === "true" || env.CI === "1") {
  delete env.CATS_BUILD_TIMESTAMP;
} else {
  env.CATS_BUILD_TIMESTAMP = new Date().toISOString();
}

const command = process.argv[2];
if (
  process.platform === "darwin" &&
  (command === "build" || command === "bundle") &&
  !process.argv.includes("--no-bundle")
) {
  const packageHelper = spawnSync("sh", ["scripts/build-vega-log-access.sh"], {
    cwd: root,
    env,
    stdio: "inherit",
  });
  if (packageHelper.error) console.error(packageHelper.error.message);
  if (packageHelper.status !== 0) process.exit(packageHelper.status ?? 1);
}

const result = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], {
  cwd: root,
  env,
  stdio: "inherit",
});
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
