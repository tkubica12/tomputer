// tomputer: what setup's Foundry screen asks the main process for. Plain Node,
// so tests can drive it with a fake sign-in and fake Foundry.
const { scopes, SignInError } = require("./entra");
const { foundryService } = require("./catalog");
const {
  checkDeployment,
  foundrySettings,
  normalizeEndpoint,
  normalizeTenant,
} = require("./foundry");

const { models } = foundryService;

function status(config, env = process.env) {
  let settings;
  try {
    settings = foundrySettings(config, env);
  } catch {
    settings = { endpoint: "", tenantId: "" };
  }
  return {
    ...settings,
    fromEnvironment: !config.foundry?.endpoint && !!settings.endpoint,
    models: models.map(({ id, name, detail }) => ({ id, name, detail })),
  };
}

const plain = (error) =>
  error instanceof SignInError || error?.message ? error.message : "";

// Sign in, then check each offered deployment with one tiny test picture.
// The address and tenant are saved only once a deployment answered, so a
// typo never replaces a resource that works.
async function connect(
  value,
  {
    config,
    write,
    tokens,
    env = process.env,
    request = fetch,
    check = checkDeployment,
    current = () => true,
  },
) {
  const endpoint = normalizeEndpoint(value?.endpoint);
  const saved = foundrySettings(config(), env);
  let tenantId = normalizeTenant(
    value?.tenantId ?? (saved.endpoint === endpoint ? saved.tenantId : ""),
  );
  const run = (tenant, list = models) =>
    Promise.all(
      list.map(({ id }) =>
        check({ endpoint, tenantId: tenant, model: id, tokens, request }).catch(
          (error) => ({ id, sees: null, error }),
        ),
      ),
    );
  const elsewhere = (results) =>
    results.every((r) => r.error?.reason === "tenant");
  let account = await tokens.account(scopes.cognitive, { tenantId });
  let results = await run(tenantId);
  // The token came from another tenant, and Foundry doesn't say which one is
  // right. Probe the other tenants this computer is signed in to, one model
  // each, and keep the first that the resource accepts.
  if (!tenantId && elsewhere(results)) {
    const tried = account.tenantId.toLowerCase();
    const candidates = (await tokens.tenants?.()) ?? [];
    for (const candidate of candidates.filter((t) => t !== tried).slice(0, 8)) {
      if (!current()) return null;
      let next;
      try {
        next = await tokens.account(scopes.cognitive, { tenantId: candidate });
      } catch {
        continue;
      }
      if (elsewhere(await run(candidate, models.slice(0, 1)))) continue;
      tenantId = candidate;
      account = next;
      results = await run(tenantId);
      break;
    }
  }
  if (!current()) return null;
  const signIn = results.find((r) => r.error instanceof SignInError)?.error;
  if (results.every((r) => r.error) && signIn) throw signIn;
  if (results.some((r) => !r.error)) {
    const next = config();
    write({ ...next, foundry: { endpoint, tenantId } });
  }
  return {
    endpoint,
    tenantId,
    account: account.name,
    models: results.map(({ id, sees, error }) => ({
      id,
      sees: error ? null : sees,
      problem: error ? plain(error) : "",
    })),
  };
}

module.exports = { connect, status };
