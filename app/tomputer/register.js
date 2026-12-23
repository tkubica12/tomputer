// tomputer: add Microsoft Foundry to Opensky's tables in the main process.
// Plain Node, so tests can load it without Electron.
const providers = require("../providers");
const ai = require("../ai");
const { foundryService, addFoundry } = require("./catalog");

function register({
  defaults = providers.defaults,
  services = ai.services,
} = {}) {
  // Tests can stand in for these modules with only the parts they use.
  // saveConfig accepts only connections that have a default model.
  if (defaults && !Object.hasOwn(defaults, "foundry"))
    defaults.foundry = foundryService.models[0].id;
  if (Array.isArray(services)) addFoundry(services);
}

// Upstream's updater reads saadkamal/opensky releases and would replace this
// build with an Opensky one. tomputer has no release channel yet, so it never
// offers an update and links its own releases page instead.
const releases = "https://github.com/tkubica12/tomputer/releases";
function guardUpdates(Updates) {
  Updates.prototype.latest = async function () {
    return undefined;
  };
  Updates.prototype.page = function () {
    return this.shell.openExternal(releases);
  };
  Updates.prototype.download = async function () {
    throw Error("tomputer has no update channel.");
  };
}

module.exports = { register, guardUpdates, releases };
