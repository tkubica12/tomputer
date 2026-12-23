// tomputer: Microsoft Foundry as the only AI, signed in with Microsoft Entra ID.
//
// The chat client reuses Opensky's OpenAI Responses client (app/openai.js):
// same request format, tool calls, streaming and reasoning replay. Only the
// address and the sign-in differ. A token is added in the main process, just
// before a request leaves for the Foundry resource, and to nothing else.
const { OpenAI, readResponse } = require("../openai");
const { scopes, SignInError, Tokens, tenantPattern } = require("./entra");
const { foundryService } = require("./catalog");

// Resource addresses that belong to Microsoft Foundry (Azure AI services).
const resourceHost =
  /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.(?:openai\.azure\.com|services\.ai\.azure\.com|cognitiveservices\.azure\.com)$/;

// What tomputer can ask a Foundry resource for, on which of its hosts, and how
// each signs in. Only `chat` is built. The others are the plug-in points for
// later phases. Each was checked live, and docs/tomputer/FOUNDRY.md describes
// them. Every one takes the same Entra token in an Authorization header, so
// sockets must open in the main process, where headers can be set.
const capabilities = {
  chat: {
    built: true,
    scope: scopes.cognitive,
    host: "openai",
    path: "/openai/v1/responses",
  },
  // GPT realtime, e.g. gpt-realtime-2.1. Add ?model=<deployment>.
  realtime: {
    built: false,
    scope: scopes.cognitive,
    host: "openai",
    path: "/openai/v1/realtime",
    protocol: "wss",
  },
  // GPT live, e.g. gpt-live-1.2. The model is chosen in session.start.
  live: {
    built: false,
    scope: scopes.cognitive,
    host: "openai",
    path: "/openai/v1/live/sessions",
    protocol: "wss",
  },
  // Azure Speech fast transcription with MAI-Transcribe (multipart).
  transcribe: {
    built: false,
    scope: scopes.cognitive,
    host: "cognitiveservices",
    path: "/speechtotext/transcriptions:transcribe?api-version=2025-10-15",
  },
  // Azure Speech text to speech with MAI-Voice (SSML in, audio out).
  speech: {
    built: false,
    scope: scopes.cognitive,
    host: "cognitiveservices",
    path: "/tts/cognitiveservices/v1",
  },
  // Microsoft Decision 1.1: answers questions about a state with probabilities.
  decision: {
    built: false,
    scope: scopes.cognitive,
    host: "cognitiveservices",
    path: "/providers/microsoft/v1/systemone",
  },
};

const { models } = foundryService;

function addressError() {
  return Error(
    "Enter your Foundry resource address, like https://name.openai.azure.com.",
  );
}
// Keep only the resource. A pasted project or API address names the same one.
function normalizeEndpoint(value) {
  const input = typeof value === "string" ? value.trim() : "";
  const url = URL.parse(input);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash ||
    !resourceHost.test(url.hostname)
  )
    throw addressError();
  return url.origin;
}
// The address of one capability on the resource. All hosts share its name.
function addressFor(endpoint, name) {
  const capability = capabilities[name];
  if (!capability) throw Error("Unknown Foundry capability.");
  const resource = new URL(normalizeEndpoint(endpoint)).hostname.split(".")[0];
  const scheme = capability.protocol === "wss" ? "wss" : "https";
  return `${scheme}://${resource}.${capability.host}.azure.com${capability.path}`;
}
function normalizeTenant(value) {
  const tenant = typeof value === "string" ? value.trim() : "";
  if (tenant && !tenantPattern.test(tenant))
    throw new SignInError("Check the Microsoft Entra tenant ID.", "tenant");
  return tenant;
}
// Saved preferences first, then the environment.
function foundrySettings(config = {}, env = process.env) {
  const saved = config.foundry || {};
  const endpoint = saved.endpoint || env.TOMPUTER_FOUNDRY_ENDPOINT || "";
  const tenantId = saved.tenantId ?? env.TOMPUTER_FOUNDRY_TENANT_ID ?? "";
  return {
    endpoint: endpoint ? normalizeEndpoint(endpoint) : "",
    tenantId: normalizeTenant(tenantId),
  };
}

const refusedSignIn =
  "Microsoft Foundry didn’t accept your sign-in. Run “az login”, then try again.";
const noRole =
  "Your account can’t use this Foundry resource. Ask for the Cognitive Services User role on it.";
const otherTenant =
  "This Foundry resource belongs to another Microsoft Entra tenant. Run “az login --tenant” with its tenant ID, then try again.";
// Foundry's answer to a token from another tenant. It names no tenant to use.
const tenantMismatch = /does not match resource tenant/i;

// A fetch that signs requests to one Foundry resource and passes every other
// address through untouched, like the local speech server.
function signedFetch({
  endpoint,
  tenantId = "",
  tokens,
  scope = capabilities.chat.scope,
  request = fetch,
}) {
  const origin = normalizeEndpoint(endpoint);
  return async (url, init = {}) => {
    if (URL.parse(String(url))?.origin !== origin) return request(url, init);
    const token = await tokens.get(scope, { tenantId, signal: init.signal });
    const response = await request(url, {
      ...init,
      redirect: "error",
      headers: { ...init.headers, Authorization: "Bearer " + token },
    });
    if (response.status === 401 || response.status === 403) {
      response.body?.cancel().catch(() => {});
      if (response.status === 401) tokens.forget();
      throw new SignInError(
        response.status === 401 ? refusedSignIn : noRole,
        response.status === 401 ? "refused" : "role",
      );
    }
    if (response.status === 400) {
      const text = await response
        .clone()
        .text()
        .catch(() => "");
      if (tenantMismatch.test(text)) {
        response.body?.cancel().catch(() => {});
        throw new SignInError(otherTenant, "tenant");
      }
    }
    return response;
  };
}

// The one token store for this app. Main installs its settings.
let tokens = new Tokens();
let current = () => ({ endpoint: "", tenantId: "" });
function configure({ settings, store } = {}) {
  if (settings) current = settings;
  if (store) tokens = store;
}

class Foundry extends OpenAI {
  static label = "Microsoft Foundry";
  // Each resource has its own address, set below.
  static endpoint = null;
  constructor(key, options, request = fetch) {
    const settings = options.foundry || current();
    if (!settings.endpoint)
      throw Error("Connect Microsoft Foundry in Settings first.");
    super(
      null,
      options,
      signedFetch({ ...settings, tokens: options.tokens || tokens, request }),
    );
    this.endpoint = settings.endpoint + capabilities.chat.path;
  }
  failure(error) {
    if (error instanceof SignInError)
      return this.tr?.(error.message) ?? error.message;
    return super.failure(error);
  }
}

// Red on the left, blue on the right, like Opensky's own test picture
// (app/connections.js), but 512 by 256. Some Foundry models misread its 64 by
// 32 version, and a screen is never that small.
const checkPicture =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAgAAAAEACAIAAABK8lkwAAAEI0lEQVR42u3VgRAAAAgEwVAeJX+KUEIIoJ1ZhruaBN5KD7xVEoABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABYAAqgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAFgACqAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAWAAKoABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABYAAqgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAFgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABoABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAFgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgACABGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGABcFkW1I6FYXqiHAAAAAElFTkSuQmCC";
// Same words as Opensky's own server check, so the reply is easy to judge.
const question =
  "This picture has two colors side by side. Name the color on the left, then the color on the right. Answer with two words.";
// Prove that the account can use this deployment and that it sees pictures.
// Sends one tiny test picture, never the screen.
async function checkDeployment({
  endpoint,
  tenantId = "",
  model,
  tokens: store = tokens,
  request = fetch,
  signal,
}) {
  if (typeof model !== "string" || !/^[\w.-]{1,64}$/.test(model))
    throw Error("That deployment name can’t be used.");
  const send = signedFetch({ endpoint, tenantId, tokens: store, request });
  const response = await send(
    normalizeEndpoint(endpoint) + capabilities.chat.path,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.any(
        [signal, AbortSignal.timeout(60000)].filter(Boolean),
      ),
      body: JSON.stringify({
        model,
        stream: true,
        store: false,
        reasoning: { effort: "low" },
        input: [
          {
            role: "user",
            content: [
              { type: "input_text", text: question },
              { type: "input_image", image_url: checkPicture },
            ],
          },
        ],
      }),
    },
  );
  if (response.status === 404) {
    response.body?.cancel().catch(() => {});
    throw Error("Microsoft Foundry has no deployment named “" + model + "”.");
  }
  if (!response.ok) {
    response.body?.cancel().catch(() => {});
    throw Error("Microsoft Foundry returned " + response.status + ".");
  }
  const message = await readResponse(response, signal);
  const text = typeof message?.content === "string" ? message.content : "";
  return { id: model, sees: /red\b[\s\S]*\bblue/i.test(text) };
}

module.exports = {
  Foundry,
  addressFor,
  capabilities,
  checkDeployment,
  checkPicture,
  configure,
  foundrySettings,
  models,
  normalizeEndpoint,
  normalizeTenant,
  signedFetch,
  tokens: () => tokens,
};
