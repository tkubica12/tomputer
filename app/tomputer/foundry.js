// tomputer: Microsoft Foundry as the only AI, signed in with Microsoft Entra ID.
//
// The chat client reuses Opensky's OpenAI Responses client (app/openai.js):
// same request format, tool calls, streaming and reasoning replay. Only the
// address and the sign-in differ. A token is added in the main process, just
// before a request leaves for the Foundry resource, and to nothing else.
const { OpenAI, readResponse } = require("../openai");
const { scopes, SignInError, Tokens, tenantPattern } = require("./entra");
const { foundryService } = require("./catalog");
const { errorCheck } = require("./decision");

// Resource addresses that belong to Microsoft Foundry (Azure AI services).
const resourceHost =
  /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.(?:openai\.azure\.com|services\.ai\.azure\.com|cognitiveservices\.azure\.com)$/;

// What tomputer can ask a Foundry resource for, on which of its hosts, and how
// each signs in. docs/tomputer/FOUNDRY.md describes the live checks.
// Every one takes the same Entra token in an Authorization header, so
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
    built: true,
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
    built: true,
    scope: scopes.cognitive,
    host: "cognitiveservices",
    path: "/speechtotext/transcriptions:transcribe?api-version=2025-10-15",
  },
  // Azure Speech text to speech with MAI-Voice (SSML in, PCM out).
  speech: {
    built: true,
    scope: scopes.cognitive,
    host: "cognitiveservices",
    path: "/tts/cognitiveservices/v1",
  },
  // Microsoft Decision 1.1: answers questions about a state with probabilities.
  decision: {
    built: true,
    scope: scopes.cognitive,
    host: "cognitiveservices",
    path: "/providers/microsoft/v1/systemone",
  },
};

const { models } = foundryService;
const offered = (model) => models.some(({ id }) => id === model);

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
  if (!Object.hasOwn(capabilities, name))
    throw Error("Unknown Foundry capability.");
  const capability = capabilities[name];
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
  "Microsoft Foundry didn’t accept your sign-in. Run “az login --use-device-code”, then try again.";
const noRole =
  "Your account can’t use this Foundry resource. Ask for the Cognitive Services User role on it.";
const otherTenant =
  "This Foundry resource belongs to another Microsoft Entra tenant. Run “az login --use-device-code --tenant” with its tenant ID, then try again.";
// Foundry's answer to a token from another tenant. It names no tenant to use.
const tenantMismatch = /does not match resource tenant/i;

// Reject even unsigned requests elsewhere: the body may contain a screen.
function signedFetch({
  endpoint,
  tenantId = "",
  tokens,
  capability = "chat",
  request = fetch,
}) {
  if (!["chat", "speech", "transcribe", "decision"].includes(capability))
    throw Error("Unexpected Foundry capability.");
  const { scope } = capabilities[capability];
  const target =
    capability === "chat"
      ? normalizeEndpoint(endpoint) + capabilities.chat.path
      : addressFor(endpoint, capability);
  return async (url, init = {}) => {
    if (url !== target) throw Error("Unexpected Foundry request address.");
    init.signal?.throwIfAborted();
    const token = await tokens.get(scope, { tenantId, signal: init.signal });
    init.signal?.throwIfAborted();
    let response;
    try {
      response = await request(url, {
        ...init,
        redirect: "error",
        headers: { ...init.headers, Authorization: "Bearer " + token },
      });
    } catch {
      // A transport error may quote the header. Never forward it to setup.
      init.signal?.throwIfAborted();
      throw Error("Couldn’t reach Microsoft Foundry. Check your connection.");
    }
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

function connection(options) {
  const { endpoint, tenantId } = options.foundry ?? current();
  if (!endpoint) throw Error("Connect Microsoft Foundry in Settings first.");
  return {
    endpoint: normalizeEndpoint(endpoint),
    tenantId,
    tokens: options.tokens ?? tokens,
  };
}

// Speech and other non-streaming APIs have small, bounded responses. Never
// quote the body (or a transport error) when they fail.
async function post(access, capability, init, limit, request = fetch) {
  const send = signedFetch({ ...access, capability, request });
  const response = await send(addressFor(access.endpoint, capability), {
    ...init,
    method: "POST",
  });
  if (
    !response.ok ||
    !response.body ||
    (capability === "speech" &&
      !/^audio\/(?:basic|pcm)(?:;|$)/i.test(
        response.headers.get("content-type"),
      ))
  ) {
    await response.body?.cancel();
    throw Error(
      `Foundry ${capability} failed (${response.status}). Check access and model availability.`,
    );
  }
  const parts = [];
  let size = 0;
  try {
    for await (const part of response.body) {
      init.signal.throwIfAborted();
      size += part.byteLength;
      if (size > limit) throw Error("Response too large.");
      parts.push(part);
    }
  } catch {
    init.signal.throwIfAborted();
    throw Error(`Invalid Foundry ${capability} response.`);
  }
  init.signal.throwIfAborted();
  return Buffer.concat(parts);
}

class Foundry extends OpenAI {
  static label = "Microsoft Foundry";
  // Each resource has its own address, set below.
  static endpoint = null;
  constructor(key, options, request = fetch) {
    const settings = connection(options);
    if (!offered(options.model)) throw Error("Unknown Foundry deployment.");
    super(null, options, signedFetch({ ...settings, request }));
    this.endpoint = settings.endpoint + capabilities.chat.path;
    if (options.maiDecision === true)
      this.screenCheck = errorCheck(
        (init) => post(settings, "decision", init, 32 * 1024, request),
        this.displayVersion,
      );
  }
  // The typed client never calls the inherited Whisper gateway. Only a
  // connected MAI session may submit a finished clip, never a partial.
  async voiceReady() {
    throw Error("Voice is off. Type your request.");
  }
  audio(bytes) {
    if (!this.finalTranscript) throw Error("Voice is off. Type your request.");
    super.audio(bytes);
  }
  async ask(text, audio, pending) {
    if (pending || (audio && !this.finalTranscript))
      throw Error("Voice is off. Type your request.");
    return super.ask(text, audio);
  }
  failure(error) {
    if (error instanceof SignInError)
      return this.tr?.(error.message) ?? error.message;
    return super.failure(error);
  }
}

// Two separate circles are easier to distinguish than adjacent solid halves.
const checkPicture =
  "data:image/png;base64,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";
const question =
  "Name the colors of the two circles in this image, from left to right. Answer in English with two words.";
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
  if (!offered(model)) throw Error("That deployment name can’t be used.");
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
  return { id: model, sees: /^\W*red\W+blue\W*$/i.test(text) };
}

module.exports = {
  Foundry,
  addressFor,
  capabilities,
  checkDeployment,
  checkPicture,
  configure,
  connection,
  foundrySettings,
  models,
  offered,
  normalizeEndpoint,
  normalizeTenant,
  post,
  signedFetch,
  tokens: () => tokens,
};
