// tomputer: build only the Windows x64 ZIP, or an unpacked development app.
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");

if (process.platform !== "win32" || process.arch !== "x64") {
  console.error("tomputer is built on Windows x64 only.");
  process.exit(1);
}
const args = process.argv.slice(2);
const dir = args.includes("--dir");
const devId = "--config.appId=cz.tkubica.tomputer.dev";
if (args.at(-2) === "--publish" && args.at(-1) === "never") args.splice(-2);
if (args.some((arg) => arg !== "--dir" && !(dir && arg === devId)))
  throw Error("Use npm run pack or npm run dist for Windows x64.");
const root = join(__dirname, "..", "..");
require("../windows-helper").build();
const result = spawnSync(
  process.execPath,
  [
    require.resolve("electron-builder/cli.js"),
    "--win",
    "--x64",
    "--config",
    "scripts/tomputer/builder.js",
    "--publish",
    "never",
    ...(dir ? ["--dir", devId] : []),
  ],
  { cwd: root, stdio: "inherit" },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
