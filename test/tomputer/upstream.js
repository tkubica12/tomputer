// Only for upstream's isolated main-process fixtures. They exercise the
// original providers with fake clients, storage and drivers, not the fork.
const providers = () => require("../../app/providers");
module.exports = {
  provider: (config, env) =>
    config.provider || providers().availableKey(config, env) || "chatgpt",
  configured: (config, env) =>
    Boolean(config.provider || providers().availableKey(config, env)),
  environment: (env) => providers().takeProviderEnvironment(env),
  models: (config) => providers().modelSettings(config, {}),
  deployments: () => undefined,
  options: () => ({}),
  option() {},
  client() {},
  spokenStop: () => false,
  install() {},
  select() {},
  check() {},
};
