const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const builder = require("../../scripts/tomputer/builder");
const { helperFile } = require("../../app/controls/windows");

test("Tomputer only packages the Windows x64 ZIP and controls helper", () => {
  assert.deepEqual(builder.win.target, [{ target: "zip", arch: ["x64"] }]);
  assert.deepEqual(
    builder.win.extraResources.map((r) => r.to),
    ["controls"],
  );
  assert(!builder.mac && !builder.linux);
});

test("Tomputer refuses missing, stale or extra helpers and local model bundles", (t) => {
  const { verify } = require("../../scripts/tomputer/verify");
  const dir = fs.mkdtempSync(join(tmpdir(), "tomputer-package-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const built = join(dir, "vendor", "controls", "win-x64");
  const root = join(dir, "resources");
  const output = join(root, "controls");
  fs.mkdirSync(built, { recursive: true });
  fs.mkdirSync(output, { recursive: true });
  const check = () => verify(root, "win32", "x64", dir);
  fs.writeFileSync(join(built, helperFile), "current");
  assert.throws(check, /controls/);
  fs.writeFileSync(join(output, helperFile), "stale");
  assert.throws(check, /controls/);
  fs.writeFileSync(join(output, helperFile), "current");
  check();
  assert.throws(() => verify(root, "win32", "arm64", dir), /Windows x64/);
  for (const name of ["whisper", "llama"]) {
    fs.mkdirSync(join(root, name));
    assert.throws(check, /local model/);
    fs.rmdirSync(join(root, name));
  }
  fs.writeFileSync(join(output, "extra"), "unexpected");
  assert.throws(check, /controls/);
});
