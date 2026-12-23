// tomputer: everything the fork adds to the main process. app/main.js calls
// this module from a few marked lines. UPSTREAM.md lists every hook.
const path = require("node:path");
const { app } = require("electron");
const { register, guardUpdates } = require("./register");
const { Foundry, configure, foundrySettings, tokens } = require("./foundry");
const foundry = require("./connect");

// A copy of upstream Opensky can be installed too. Keep tomputer's
// preferences and its single-instance lock apart from it. Tests that chose
// their own folder, or run without Electron, keep theirs.
function identity() {
  if (typeof app?.getPath !== "function") return;
  const fallback = path.join(app.getPath("appData"), app.getName());
  if (app.getPath("userData") !== fallback) return;
  app.setPath("userData", path.join(app.getPath("appData"), "Tomputer"));
}

identity();
register();
if (typeof require("../updates").Updates === "function")
  guardUpdates(require("../updates").Updates);

// Called once, after app/main.js has its handlers ready.
function install({ handle, config, write, env = process.env }) {
  configure({ settings: () => foundrySettings(config(), env) });
  // Only the latest attempt may save. An earlier one can still be signing in.
  let attempt = 0;
  handle("foundry", async (action, value) => {
    if (action === "status") return foundry.status(config(), env);
    if (action === "connect") {
      const mine = ++attempt;
      return foundry.connect(value, {
        config,
        write,
        tokens: tokens(),
        env,
        current: () => mine === attempt,
      });
    }
    throw Error("Unknown Foundry request.");
  });
}

module.exports = { Foundry, install };
