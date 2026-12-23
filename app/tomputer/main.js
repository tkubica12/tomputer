// tomputer: everything the fork adds to the main process. app/main.js calls
// this module from a few marked lines. UPSTREAM.md lists every hook.
const path = require("node:path");
const { app } = require("electron");
const { register, guardUpdates } = require("./register");
const {
  Foundry,
  configure,
  foundrySettings,
  offered,
  tokens,
} = require("./foundry");
const foundry = require("./connect");
const { slots, defaults, takeProviderEnvironment } = require("../providers");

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
let checked;
function install({ handle, config, env = process.env }) {
  configure({ settings: () => foundrySettings(config(), env) });
  // Only the latest attempt may save. An earlier one can still be signing in.
  let attempt = 0;
  handle("foundry", async (action, value) => {
    if (action === "status") return foundry.status(config(), env);
    if (action === "connect") {
      const mine = ++attempt;
      checked = undefined;
      const result = await foundry.connect(value, {
        config,
        tokens: tokens(),
        env,
        current: () => mine === attempt,
      });
      if (mine !== attempt) return null;
      checked = result;
      return result;
    }
    throw Error("Unknown Foundry request.");
  });
}

function configured(config, env = process.env) {
  if (
    config.provider !== "foundry" ||
    !deployments(config).includes(config.models?.foundry)
  )
    return false;
  try {
    return !!foundrySettings(config, env).endpoint;
  } catch {
    // Malformed saved settings must reopen setup, not select another AI.
    return false;
  }
}

// Older profiles recorded only their chosen deployment, not the other probes.
function deployments(config) {
  const list = config.foundry?.deployments;
  return (Array.isArray(list) ? list : [config.models?.foundry]).filter(
    offered,
  );
}

function environment(env) {
  takeProviderEnvironment(env);
  return {
    TOMPUTER_FOUNDRY_ENDPOINT: env.TOMPUTER_FOUNDRY_ENDPOINT,
    TOMPUTER_FOUNDRY_TENANT_ID: env.TOMPUTER_FOUNDRY_TENANT_ID,
  };
}

// Screen sharing has its own frame- and request-bound handler in main.js.
function restrictMedia(session) {
  const allowed = (_contents, permission) => permission === "display-capture";
  session.setPermissionCheckHandler(allowed);
  session.setPermissionRequestHandler((contents, permission, respond) =>
    respond(allowed(contents, permission)),
  );
}

function preferences(saved, env = process.env) {
  const next = { ...saved, voice: false, autoListen: false, localVoice: false };
  for (const slot of Object.values(slots)) delete next[slot];
  delete next.customBaseUrl;
  delete next.routerAudio;
  delete next.model;
  if (!configured(next, env)) {
    delete next.provider;
    delete next.models;
    next.shareControls = false;
    if (next.reviewMode === "never") next.reviewMode = "matters";
  } else next.models = { foundry: next.models.foundry };
  if (
    ["mic", "voice", "chatgpt", "local", "key", "server"].includes(
      next.setupStep,
    )
  )
    next.setupStep = "ai";
  return next;
}

function check(name, action, value) {
  if (
    (name === "setup" && ["listen", "checkWhisper"].includes(action)) ||
    (name === "permissions" && ["mic", "askMic"].includes(action)) ||
    (name === "set" &&
      ["voice", "localVoice", "autoListen"].includes(action) &&
      value !== false)
  )
    throw Error("Voice is off. Type your request.");
  if (
    [
      "account",
      "connector",
      "onDevice",
      "inspectServer",
      "getKey",
      "forgetKey",
    ].includes(name) ||
    (name === "connect" &&
      (action?.connection !== "foundry" ||
        !offered(action.model) ||
        action.key !== undefined ||
        action.address !== undefined))
  )
    throw Error("Choose a Microsoft Foundry deployment.");
}

// The endpoint and model change together, through the same atomic write as
// the upstream approval settings. A Settings model switch has no endpoint.
function select(choice, next, config) {
  if (choice.endpoint === undefined) {
    if (!configured(config)) throw Error("Connect Microsoft Foundry first.");
    if (!deployments(config).includes(choice.model))
      throw Error("Check this Microsoft Foundry deployment first.");
    return;
  }
  if (
    !checked ||
    choice.endpoint !== checked.endpoint ||
    !checked.models.some((m) => m.id === choice.model && m.sees)
  )
    throw Error("Check this Microsoft Foundry deployment first.");
  const { endpoint, tenantId } = checked;
  if (
    config.foundry?.endpoint !== endpoint ||
    config.foundry?.tenantId !== tenantId
  ) {
    next.shareControls = false;
    if (next.reviewMode === "never") next.reviewMode = "matters";
  }
  next.foundry = {
    endpoint,
    tenantId,
    deployments: checked.models.filter((m) => m.sees).map((m) => m.id),
  };
}

module.exports = {
  Foundry,
  install,
  preferences,
  configured,
  check,
  select,
  environment,
  deployments,
  provider: () => "foundry",
  models: (config) => ({ foundry: config.models?.foundry || defaults.foundry }),
  voice: false,
  localModels: false,
  restrictMedia,
};
