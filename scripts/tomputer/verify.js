// Tomputer has one native helper, not upstream's local inference programs.
const { existsSync, readdirSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { helperFile } = require("../../app/controls/windows");

function verify(root, platform, cpu, project) {
  if (platform !== "win32" || cpu !== "x64")
    throw Error("Tomputer requires Windows x64.");
  for (const name of ["whisper", "llama"])
    if (existsSync(join(root, name)))
      throw Error("Unexpected local model directory: " + name);
  const folder = join(root, "controls");
  const files = readdirSync(folder, { withFileTypes: true });
  if (
    files.length !== 1 ||
    !files[0].isFile() ||
    files[0].name !== helperFile ||
    !readFileSync(join(folder, helperFile)).equals(
      readFileSync(join(project, "vendor", "controls", "win-x64", helperFile)),
    )
  )
    throw Error("Packaged controls helper differs from build output.");
}
module.exports = { verify };
