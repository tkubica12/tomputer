// tomputer: Windows x64 packaging only.
//
// Starts from upstream's electron-builder settings in package.json, drops
// macOS and Linux, and uses tomputer's own identity, so it installs next to
// an upstream Opensky without sharing its folder, settings or updates.
// Build with `node scripts/tomputer/dist.js`.
const { build } = require("../../package.json");

const { mac, linux, ...shared } = build;
const name = "Tomputer";

module.exports = {
  ...shared,
  appId: "cz.tkubica.tomputer",
  productName: name,
  // Upstream's package check (scripts/verify-package.js) inspects Opensky.exe.
  executableName: "Opensky",
  extraMetadata: {
    name: "tomputer",
    productName: name,
    description:
      "Control your Windows desktop by voice or text, with Microsoft Foundry",
    homepage: "https://github.com/tkubica12/tomputer",
    repository: {
      type: "git",
      url: "git+https://github.com/tkubica12/tomputer.git",
    },
  },
  artifactName: name + "-${version}-${os}-${arch}.${ext}",
  // No release channel yet. app/tomputer/register.js turns update checks off.
  publish: { provider: "github", owner: "tkubica12", repo: "tomputer" },
  win: {
    ...build.win,
    target: [
      { target: "nsis", arch: ["x64"] },
      { target: "zip", arch: ["x64"] },
    ],
  },
  nsis: {
    ...build.nsis,
    artifactName: name + "-${version}-win-${arch}-Setup.exe",
  },
};
