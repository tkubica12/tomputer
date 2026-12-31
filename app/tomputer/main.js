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
const { voiceOptions } = require("./catalog");
const { CzechVoice, rate } = require("./speech");
const FoundryRealtime = require("./realtime");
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

// Display capture has its own frame- and request-bound handler in main.js.
// A saved mode is not permission: the bar must have started a voice session.
function restrictMedia(session, microphone = () => null) {
  const allowed = (contents, permission, details) =>
    permission === "display-capture" ||
    (permission === "media" &&
      !!contents &&
      contents === microphone() &&
      details?.isMainFrame === true);
  session.setPermissionCheckHandler(
    (contents, permission, _origin, details) =>
      allowed(contents, permission, details) &&
      (permission !== "media" || details.mediaType === "audio"),
  );
  session.setPermissionRequestHandler(
    (contents, permission, respond, details) =>
      respond(
        allowed(contents, permission, details) &&
          (permission !== "media" ||
            (details.mediaTypes?.length === 1 &&
              details.mediaTypes[0] === "audio")),
      ),
  );
}

function options(config) {
  const result = { maiDecision: config.maiDecision === true };
  for (const [name, choices] of Object.entries(voiceOptions))
    result[name] = choices.includes(config[name]) ? config[name] : choices[0];
  return result;
}

function option(config, name, value) {
  if (name === "voice" && value === false)
    return { ...config, voice: false, foundryVoice: "off" };
  if (
    typeof name !== "string" ||
    (name !== "maiDecision" && !Object.hasOwn(voiceOptions, name))
  )
    return;
  if (!configured(config) || !config.foundry?.endpoint)
    throw Error("Connect Microsoft Foundry first.");
  if (name === "maiDecision") {
    if (typeof value !== "boolean") throw Error("Turn MAI Decision on or off.");
    return { ...config, maiDecision: value };
  }
  if (!voiceOptions[name].includes(value))
    throw Error("Choose a supported Foundry voice.");
  const next = { ...config, [name]: value };
  if (name === "foundryVoice") {
    next.voice = value !== "off";
    if (next.voice && value !== config.foundryVoice) {
      next.shareControls = false;
      if (next.reviewMode === "never") next.reviewMode = "matters";
    }
  }
  return next;
}

function client(config, listening) {
  if (!listening) return Foundry;
  if (config.voice && config.foundryVoice === "mai") return CzechVoice;
  if (config.voice && config.foundryVoice === "realtime")
    return FoundryRealtime;
  throw Error("Choose a mode in Settings → Voice.");
}

function acceptsAudio(bytes) {
  return bytes instanceof ArrayBuffer && bytes.byteLength === rate / 25;
}

function spokenStop(text) {
  return /^(?:zastav|zastavit|přestaň poslouchat|konec poslechu)[.!?]*$/iu.test(
    text.normalize("NFC").trim(),
  );
}

function preferences(saved, env = process.env) {
  const next = {
    ...saved,
    ...options(saved),
    autoListen: false,
    localVoice: false,
  };
  if (Object.hasOwn(next, "wake")) next.wake = false;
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
  if (!next.provider || !next.foundry?.endpoint) {
    next.foundryVoice = "off";
    next.maiDecision = false;
  }
  next.voice = next.foundryVoice !== "off";
  if (
    ["mic", "voice", "chatgpt", "local", "key", "server"].includes(
      next.setupStep,
    )
  )
    next.setupStep = "ai";
  return next;
}

function check(name, action, value) {
  if (name === "set" && typeof action !== "string")
    throw Error("That setting couldn’t be changed.");
  if (
    (name === "setup" && ["listen", "checkWhisper"].includes(action)) ||
    (name === "permissions" && action === "askMic") ||
    (name === "set" &&
      ["voice", "localVoice", "autoListen", "wake"].includes(action) &&
      value !== false)
  )
    throw Error("Choose a mode in Settings → Voice.");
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
    next.foundryVoice = "off";
    next.voice = false;
    next.maiDecision = false;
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
  client,
  options,
  option,
  acceptsAudio,
  spokenStop,
  install,
  preferences,
  configured,
  check,
  select,
  environment,
  deployments,
  provider: () => "foundry",
  models: (config) => ({ foundry: config.models?.foundry || defaults.foundry }),
  localModels: false,
  restrictMedia,
};
