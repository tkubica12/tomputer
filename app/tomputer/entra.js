// tomputer: Microsoft Entra ID access tokens for Microsoft Foundry.
//
// Runs in the main process only. A token never reaches a renderer, a log, an
// error message, a saved file or the environment of a program we start. It
// lives in memory until shortly before it expires.
//
// The Azure CLI is the sign-in broker: the person signs in once with
// `az login`, and each token comes from `az account get-access-token`. Other
// brokers (Windows account manager, browser sign-in) can be added as another
// `source` without changing the callers.
const { execFile } = require("node:child_process");

const scopes = {
  // Azure OpenAI, Azure AI Speech and the other Azure AI services.
  cognitive: "https://cognitiveservices.azure.com/.default",
  // Foundry projects, agents and other Foundry-level APIs.
  ai: "https://ai.azure.com/.default",
};
const tenantPattern =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i;
const scopePattern = /^https:\/\/[a-z0-9.-]+(?:\/[a-z0-9._-]+)*\/\.default$/i;

// Safe to show. It never quotes the broker's output.
class SignInError extends Error {
  constructor(message, reason = "signin") {
    super(message);
    this.name = "SignInError";
    this.reason = reason;
  }
}

const messages = {
  missing:
    "Install the Azure CLI and run “az login --use-device-code”, then try again.",
  expired:
    "Sign in to Azure with “az login --use-device-code”, then try again.",
  slow: "The Azure CLI didn’t answer in time. Try again.",
  refused:
    "Microsoft Entra didn’t sign you in ({code}). Run “az login --use-device-code”, then try again.",
  unreadable:
    "The Azure CLI returned no usable token. Run “az login --use-device-code”, then try again.",
};

// Names that may hold someone's secrets. The broker doesn't need them.
const secretName = /(?:_API_KEY|_KEY|SECRET|TOKEN|PASSWORD|PASSWD)$/i;
function brokerEnvironment(env = process.env) {
  const result = {};
  for (const [name, value] of Object.entries(env))
    if (!secretName.test(name)) result[name] = value;
  return result;
}

// The CLI is a .cmd script on Windows. Node starts one only through cmd.exe,
// so run cmd.exe directly instead of asking for a shell. Every argument is a
// fixed word or matched a strict pattern (a scope, a tenant or a subscription
// ID, none with a quote or a cmd.exe special character), so nothing from a
// person, a model or a screen reaches the command line.
function runAz(args, { timeout = 60000 } = {}) {
  const windows = process.platform === "win32";
  return new Promise((resolve, reject) => {
    execFile(
      windows ? process.env.ComSpec || "cmd.exe" : "az",
      windows ? ["/d", "/c", "az", ...args] : args,
      {
        windowsHide: true,
        timeout,
        maxBuffer: 4 << 20,
        env: brokerEnvironment(),
      },
      (error, stdout, stderr) => {
        if (error) {
          error.stderr = String(stderr || "");
          reject(error);
        } else resolve(String(stdout));
      },
    );
  });
}

function claims(token) {
  try {
    const payload = JSON.parse(
      Buffer.from(String(token).split(".")[1], "base64url").toString("utf8"),
    );
    return payload && typeof payload === "object" ? payload : {};
  } catch {
    return {};
  }
}

// Map a broker failure to words a person can act on. Only an AADSTS number
// is ever taken from its output.
function brokerFailure(error) {
  const text = String(error?.stderr || "") + " " + String(error?.message || "");
  if (
    error?.code === "ENOENT" ||
    /is not recognized as an internal/i.test(text)
  )
    return new SignInError(messages.missing, "missing");
  if (error?.killed || error?.code === "ETIMEDOUT")
    return new SignInError(messages.slow, "slow");
  const code = /AADSTS\d{4,6}/.exec(text)?.[0];
  if (code && !/^AADSTS(?:700082|70043|50173|50078|50076)$/.test(code))
    return new SignInError(messages.refused.replace("{code}", code), "refused");
  return new SignInError(messages.expired, "expired");
}

const subscriptionPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The CLI's subscriptions, without tokens. Read once, and again after a
// failure, since a person may sign in to another tenant meanwhile.
function accountList(run) {
  let list;
  const read = () =>
    (list ??= run(["account", "list", "--output", "json"])
      .then((output) => {
        const value = JSON.parse(output);
        return Array.isArray(value) ? value : [];
      })
      .catch(() => {
        list = undefined;
        return [];
      }));
  read.reset = () => (list = undefined);
  return read;
}
const enabled = (s) =>
  typeof s?.tenantId === "string" &&
  subscriptionPattern.test(s.tenantId) &&
  typeof s.id === "string" &&
  subscriptionPattern.test(s.id) &&
  (s.state ?? "Enabled") === "Enabled";

// The CLI signs tokens for --tenant with its default account, which may not
// exist in that tenant (AADSTS50020). A subscription in the tenant selects the
// account signed in there.
async function subscriptionIn(tenantId, list) {
  const wanted = tenantId.toLowerCase();
  const matches = (await list()).filter(
    (s) => enabled(s) && s.tenantId.toLowerCase() === wanted,
  );
  return (matches.find((s) => s.isDefault) || matches[0])?.id || "";
}

// Ask the Azure CLI for a token. `run` is replaceable for tests.
function azureCli({ run = runAz } = {}) {
  const list = accountList(run);
  const source = async ({ scope, tenantId }) => {
    const args = ["account", "get-access-token", "--scope", scope];
    if (tenantId) {
      const subscription = await subscriptionIn(tenantId, list);
      if (subscription) args.push("--subscription", subscription);
      else args.push("--tenant", tenantId);
    }
    args.push("--output", "json");
    let output;
    try {
      output = await run(args);
    } catch (error) {
      list.reset();
      throw brokerFailure(error);
    }
    let reply;
    try {
      reply = JSON.parse(output);
    } catch {
      throw new SignInError(messages.unreadable, "unreadable");
    }
    const token = reply?.accessToken;
    if (typeof token !== "string" || token.split(".").length !== 3)
      throw new SignInError(messages.unreadable, "unreadable");
    const { exp } = claims(token);
    const expiresAt = Number.isFinite(reply.expires_on)
      ? reply.expires_on * 1000
      : Number.isFinite(exp)
        ? exp * 1000
        : NaN;
    if (!Number.isFinite(expiresAt))
      throw new SignInError(messages.unreadable, "unreadable");
    return { token, expiresAt };
  };
  // The tenants the CLI is signed in to, lowercase, each once.
  source.tenants = async () => [
    ...new Set(
      (await list()).filter(enabled).map((s) => s.tenantId.toLowerCase()),
    ),
  ];
  source.forget = list.reset;
  return source;
}

// One token per scope and tenant, shared by every request until five minutes
// before it expires. Concurrent requests share one broker call.
class Tokens {
  #cache = new Map();
  #pending = new Map();
  constructor({
    source = azureCli(),
    now = () => Date.now(),
    margin = 300000,
  } = {}) {
    this.source = source;
    this.now = now;
    this.margin = margin;
  }
  async get(scope, { tenantId = "", signal } = {}) {
    return (await this.#entry(scope, tenantId, signal)).token;
  }
  // Who the token belongs to, without the token itself.
  async account(scope, { tenantId = "", signal } = {}) {
    const { token, expiresAt } = await this.#entry(scope, tenantId, signal);
    const c = claims(token);
    return {
      tenantId: typeof c.tid === "string" ? c.tid : "",
      name:
        [c.upn, c.preferred_username, c.unique_name, c.email].find(
          (v) => typeof v === "string" && v,
        ) || "",
      expiresAt,
    };
  }
  // Tenants worth trying when a resource refuses this one's tokens.
  async tenants() {
    const list = await this.source.tenants?.();
    return Array.isArray(list)
      ? list.filter((t) => typeof t === "string" && tenantPattern.test(t))
      : [];
  }
  forget() {
    this.#cache.clear();
    this.source.forget?.();
  }
  async #entry(scope, tenantId, signal) {
    if (typeof scope !== "string" || !scopePattern.test(scope))
      throw Error("Unexpected token scope.");
    if (
      tenantId &&
      (typeof tenantId !== "string" || !tenantPattern.test(tenantId))
    )
      throw new SignInError("Check the Microsoft Entra tenant ID.", "tenant");
    signal?.throwIfAborted();
    const key = scope + " " + tenantId;
    const hit = this.#cache.get(key);
    if (hit && hit.expiresAt - this.margin > this.now()) return hit;
    let pending = this.#pending.get(key);
    if (!pending) {
      pending = Promise.resolve()
        .then(() => this.source({ scope, tenantId }))
        .then((entry) => {
          if (entry.expiresAt - this.margin <= this.now())
            throw new SignInError(messages.expired, "expired");
          this.#cache.set(key, entry);
          return entry;
        })
        .finally(() => this.#pending.delete(key));
      this.#pending.set(key, pending);
    }
    if (!signal) return pending;
    // Stop waiting without cancelling the shared broker call.
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      pending
        .then(resolve, reject)
        .finally(() => signal.removeEventListener("abort", abort));
    });
  }
}

module.exports = {
  scopes,
  tenantPattern,
  SignInError,
  Tokens,
  azureCli,
  brokerEnvironment,
  brokerFailure,
  claims,
};
