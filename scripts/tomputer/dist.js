// tomputer: build the Windows x64 installer and zip into dist/.
//
//   node scripts/tomputer/dist.js         installer (NSIS) and zip
//   node scripts/tomputer/dist.js --dir   unpacked app only, for a quick check
//   --skip-servers                        reuse the helpers already in vendor/
//
// Like upstream's `npm run dist`, it first prepares the bundled speech,
// vision and screen helpers (`npm run servers`). Nothing is signed or
// published.
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");

if (process.platform !== "win32" || process.arch !== "x64") {
  console.error("tomputer is built on Windows x64 only.");
  process.exit(1);
}
const dir = process.argv.includes("--dir");
const root = join(__dirname, "..", "..");
// Fixed arguments only. npm and npx are .cmd scripts, which Windows starts
// through cmd.exe.
function run(command, args) {
  const result = spawnSync(
    process.env.ComSpec || "cmd.exe",
    ["/d", "/c", command, ...args],
    { cwd: root, stdio: "inherit" },
  );
  if (result.status !== 0) process.exit(result.status ?? 1);
}
if (!process.argv.includes("--skip-servers")) run("npm", ["run", "servers"]);
run("npx", [
  "electron-builder",
  "--win",
  "--x64",
  "--config",
  "scripts/tomputer/builder.js",
  "--publish",
  "never",
  ...(dir ? ["--dir"] : []),
]);
