const test = require("node:test");
const assert = require("node:assert/strict");
const { inspect } = require("node:util");
const {
  Tokens,
  SignInError,
  azureCli,
  brokerEnvironment,
  scopes,
} = require("../../app/tomputer/entra");
const {
  Foundry,
  addressFor,
  checkDeployment,
  foundrySettings,
  normalizeEndpoint,
  signedFetch,
} = require("../../app/tomputer/foundry");
const { connect, status } = require("../../app/tomputer/connect");
const { register, guardUpdates } = require("../../app/tomputer/register");
const { foundryService } = require("../../app/tomputer/catalog");

const endpoint = "https://synthetic.openai.azure.com";
const tenant = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
// A JWT-shaped string with synthetic claims. Never a real token.
const jwt = (claims) =>
  [
    "e30",
    Buffer.from(JSON.stringify(claims)).toString("base64url"),
    "c2ln",
  ].join(".");
const hour = 3600 * 1000;

function fakeTokens(claims = { tid: tenant, upn: "sam@example.com" }) {
  const calls = [];
  const forgotten = [];
  return {
    calls,
    forgotten,
    async get(scope, { tenantId = "" } = {}) {
      calls.push([scope, tenantId]);
      return "synthetic-token-" + (tenantId || "default");
    },
    async account(scope, { tenantId = "" } = {}) {
      calls.push([scope, tenantId]);
      return { tenantId: tenantId || claims.tid, name: claims.upn };
    },
    forget: () => forgotten.push(true),
  };
}

test("a token is shared until five minutes before it expires", async () => {
  let now = 0;
  let calls = 0;
  const tokens = new Tokens({
    now: () => now,
    source: async ({ scope, tenantId }) => {
      calls++;
      assert.equal(scope, scopes.cognitive);
      assert.equal(tenantId, tenant);
      return { token: "synthetic-" + calls, expiresAt: hour };
    },
  });
  const [a, b] = await Promise.all([
    tokens.get(scopes.cognitive, { tenantId: tenant }),
    tokens.get(scopes.cognitive, { tenantId: tenant }),
  ]);
  assert.equal(a, "synthetic-1");
  assert.equal(b, "synthetic-1");
  now = hour - 6 * 60 * 1000;
  assert.equal(await tokens.get(scopes.cognitive, { tenantId: tenant }), a);
  now = hour - 4 * 60 * 1000;
  // Nearly expired: ask again, and refuse one that is already too old.
  await assert.rejects(
    tokens.get(scopes.cognitive, { tenantId: tenant }),
    SignInError,
  );
  assert.equal(calls, 2);
  assert(!inspect(tokens, { depth: 5 }).includes("synthetic-1"));
});

test("only known scope and tenant shapes reach the broker", async () => {
  const tokens = new Tokens({
    source: () => assert.fail("must not ask the broker"),
  });
  for (const scope of ["https://x/.default & calc", "cognitive", ""])
    await assert.rejects(tokens.get(scope), /Unexpected token scope/);
  for (const tenantId of ["a&b", "x y", "../tenant", "-"])
    await assert.rejects(
      tokens.get(scopes.cognitive, { tenantId }),
      /tenant ID/,
    );
});

test("waiting for a token stops with the request without cancelling others", async () => {
  const { promise, resolve } = Promise.withResolvers();
  const tokens = new Tokens({ source: () => promise });
  const stop = new AbortController();
  const first = tokens.get(scopes.cognitive, { signal: stop.signal });
  const second = tokens.get(scopes.cognitive);
  stop.abort(Error("Stopped"));
  await assert.rejects(first, /Stopped/);
  resolve({ token: "synthetic", expiresAt: Date.now() + hour });
  assert.equal(await second, "synthetic");
});

test("the Azure CLI gets fixed arguments and its output is never quoted", async () => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const seen = [];
  const subscription = "00000000-0000-4000-8000-0000000000aa";
  const accounts = [
    { id: "00000000-0000-4000-8000-0000000000bb", tenantId: "other" },
    { id: subscription, tenantId: tenant.toUpperCase(), state: "Enabled" },
  ];
  const source = azureCli({
    run: async (args) => {
      seen.push(args);
      if (args[1] === "list") return JSON.stringify(accounts);
      return JSON.stringify({ accessToken: jwt({ exp }), expires_on: exp });
    },
  });
  const entry = await source({ scope: scopes.cognitive, tenantId: tenant });
  assert.equal(entry.expiresAt, exp * 1000);
  // The CLI's default account may live in another tenant. A subscription in
  // the wanted tenant selects the account that is signed in there.
  assert.deepEqual(seen, [
    ["account", "list", "--output", "json"],
    [
      "account",
      "get-access-token",
      "--scope",
      scopes.cognitive,
      "--subscription",
      subscription,
      "--output",
      "json",
    ],
  ]);
  await source({ scope: scopes.ai, tenantId: tenant });
  assert.equal(seen.length, 3, "the subscription is looked up once");
  assert.deepEqual(await source.tenants(), [tenant]);
  assert.equal(seen.length, 3);
  accounts.length = 0;
  seen.length = 0;
  await azureCli({
    run: async (args) => {
      seen.push(args);
      if (args[1] === "list") return "[]";
      return JSON.stringify({ accessToken: jwt({ exp }), expires_on: exp });
    },
  })({ scope: scopes.cognitive, tenantId: tenant });
  assert.deepEqual(seen[1].slice(4, 6), ["--tenant", tenant]);
  const failing = (stderr, code) =>
    azureCli({
      run: async () => {
        throw Object.assign(Error("Command failed: az secret-ish"), {
          stderr,
          code,
        });
      },
    })({ scope: scopes.cognitive });
  await assert.rejects(failing("", "ENOENT"), (error) => {
    assert.equal(error.reason, "missing");
    return true;
  });
  await assert.rejects(
    failing("ERROR: AADSTS700082: The refresh token has expired. user@x"),
    (error) => {
      assert.equal(error.reason, "expired");
      assert(!error.message.includes("user@x"));
      return true;
    },
  );
  await assert.rejects(
    failing("ERROR: AADSTS53003: Blocked by Conditional Access. eyJsecret"),
    (error) => {
      assert.match(error.message, /AADSTS53003/);
      assert(!error.message.includes("eyJsecret"));
      return true;
    },
  );
  await assert.rejects(
    azureCli({ run: async () => "not json" })({ scope: scopes.cognitive }),
    /no usable token/,
  );
});

test("the broker doesn't inherit names that may hold secrets", () => {
  const env = brokerEnvironment({
    PATH: "C:\\Windows",
    AZURE_CONFIG_DIR: "C:\\az",
    OPENAI_API_KEY: "synthetic",
    GITHUB_TOKEN: "synthetic",
    AZURE_CLIENT_SECRET: "synthetic",
    db_password: "synthetic",
  });
  assert.deepEqual(Object.keys(env).sort(), ["AZURE_CONFIG_DIR", "PATH"]);
});

test("only Foundry resource addresses are accepted, as their resource", () => {
  for (const [input, expected] of [
    [endpoint, endpoint],
    [endpoint + "/", endpoint],
    [endpoint + "/openai/v1/responses", endpoint],
    [
      "https://hub-x.services.ai.azure.com/api/projects/p",
      "https://hub-x.services.ai.azure.com",
    ],
    [
      " https://x.cognitiveservices.azure.com ",
      "https://x.cognitiveservices.azure.com",
    ],
  ])
    assert.equal(normalizeEndpoint(input), expected);
  for (const input of [
    "http://synthetic.openai.azure.com",
    "https://synthetic.openai.azure.com.example.org",
    "https://openai.azure.com",
    "https://user:pw@synthetic.openai.azure.com",
    "https://synthetic.openai.azure.com:8443",
    "https://synthetic.openai.azure.com/?api-key=x",
    "https://api.openai.com/v1",
    "",
    undefined,
  ])
    assert.throws(() => normalizeEndpoint(input), /Foundry resource address/);
});

test("each capability is addressed on its own host of the same resource", () => {
  assert.equal(
    addressFor("https://hub-x.services.ai.azure.com/api/projects/p", "chat"),
    "https://hub-x.openai.azure.com/openai/v1/responses",
  );
  assert.equal(
    addressFor(endpoint, "realtime"),
    "wss://synthetic.openai.azure.com/openai/v1/realtime",
  );
  assert.match(
    addressFor(endpoint, "speech"),
    /^https:\/\/synthetic\.cognitiveservices\.azure\.com\/tts\//,
  );
  assert.throws(() => addressFor(endpoint, "nope"), /Unknown/);
});

test("settings come from preferences first, then the environment", () => {
  const env = {
    TOMPUTER_FOUNDRY_ENDPOINT: "https://env.openai.azure.com/",
    TOMPUTER_FOUNDRY_TENANT_ID: tenant,
  };
  assert.deepEqual(foundrySettings({}, env), {
    endpoint: "https://env.openai.azure.com",
    tenantId: tenant,
  });
  assert.deepEqual(
    foundrySettings({ foundry: { endpoint, tenantId: "" } }, env),
    { endpoint, tenantId: "" },
  );
  const shown = status({}, env);
  assert.equal(shown.fromEnvironment, true);
  assert.equal(shown.models.length, foundryService.models.length);
  assert.equal(
    status({}, { TOMPUTER_FOUNDRY_ENDPOINT: "http://bad" }).endpoint,
    "",
  );
});

test("neither data nor tokens can leave the configured Responses endpoint", async () => {
  const sent = [];
  const tokens = fakeTokens();
  const send = signedFetch({
    endpoint,
    tenantId: tenant,
    tokens,
    request: async (url, init) => {
      sent.push([url, init.headers?.Authorization, init.redirect]);
      return new Response("{}");
    },
  });
  await send(endpoint + "/openai/v1/responses", { headers: { A: "1" } });
  for (const url of [
    "http://127.0.0.1:5000/secret/inference",
    "https://synthetic.openai.azure.com.example.org/x",
    "https://other.openai.azure.com/openai/v1/responses",
    endpoint + "/openai/v1/realtime",
    endpoint + "/openai/v1/responses?api-key=synthetic",
  ])
    await assert.rejects(send(url, { body: "synthetic" }), /Foundry/);
  assert.equal(tokens.calls.length, 1);
  assert.deepEqual(sent, [
    [
      endpoint + "/openai/v1/responses",
      "Bearer synthetic-token-" + tenant,
      "error",
    ],
  ]);
});

test("the chat client cannot select an unknown model or use upstream Whisper", async () => {
  const options = { foundry: { endpoint }, tokens: fakeTokens() };
  assert.throws(
    () => new Foundry(null, { ...options, model: "other" }),
    /deployment/,
  );
  const bot = new Foundry(
    null,
    { ...options, model: "gpt-6.2-sol" },
    assert.fail,
  );
  await assert.rejects(bot.voiceReady(), /Voice/);
  assert.throws(() => bot.audio(Buffer.alloc(10)), /Voice/);
  await assert.rejects(bot.ask(null, Buffer.alloc(10)), /Voice/);
  assert.deepEqual(options.tokens.calls, []);
});

test("a transport error cannot echo the Entra header to setup", async () => {
  const send = signedFetch({
    endpoint,
    tokens: fakeTokens(),
    request: async (_, init) => {
      throw Error(init.headers.Authorization);
    },
  });
  await assert.rejects(send(endpoint + "/openai/v1/responses"), (error) => {
    assert.match(error.message, /Foundry/);
    assert.doesNotMatch(inspect(error), /synthetic-token/);
    return true;
  });
});

test("media permissions refuse the microphone independently of renderer settings", () => {
  let check, ask;
  require("../../app/tomputer/main").restrictMedia({
    setPermissionCheckHandler: (fn) => (check = fn),
    setPermissionRequestHandler: (fn) => (ask = fn),
  });
  for (const permission of ["media", "audioCapture", "videoCapture"]) {
    assert.equal(check(null, permission), false);
    let result;
    ask(null, permission, (allowed) => (result = allowed));
    assert.equal(result, false);
  }
});

test("a refused token is forgotten, and another tenant's token is named", async () => {
  const tokens = fakeTokens();
  const reply =
    (status, body = "{}") =>
    async () =>
      new Response(body, { status });
  const refused = signedFetch({ endpoint, tokens, request: reply(401) });
  await assert.rejects(refused(endpoint + "/openai/v1/responses"), (error) => {
    assert(error instanceof SignInError);
    assert.equal(error.reason, "refused");
    assert(!error.message.includes("synthetic-token"));
    return true;
  });
  assert.equal(tokens.forgotten.length, 1);
  const role = signedFetch({ endpoint, tokens, request: reply(403) });
  await assert.rejects(role(endpoint + "/openai/v1/responses"), /role/);
  // What Foundry answers, word for word, for a token from another tenant.
  const elsewhere = signedFetch({
    endpoint,
    tokens,
    request: reply(
      400,
      `{"error":{"code":"Tenant provided in token does not match resource token","message":"Token tenant ${other} does not match resource tenant."}}`,
    ),
  });
  await assert.rejects(
    elsewhere(endpoint + "/openai/v1/responses"),
    (error) => {
      assert.equal(error.reason, "tenant");
      assert(!error.message.includes(other));
      return true;
    },
  );
  const invalid = signedFetch({
    endpoint,
    tokens,
    request: reply(400, '{"error":{"message":"Bad input"}}'),
  });
  const response = await invalid(endpoint + "/openai/v1/responses");
  assert.equal(response.status, 400);
  assert.match(await response.text(), /Bad input/);
});

const stream = (...events) =>
  new Response(
    events
      .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
      .join(""),
    { headers: { "Content-Type": "text/event-stream" } },
  );
const completed = (text) => ({
  type: "response.completed",
  response: {
    status: "completed",
    output: [
      {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text }],
      },
    ],
  },
});

test("the Foundry client signs Responses requests for its resource", async () => {
  const bodies = [];
  const tokens = fakeTokens();
  const log = { done: [], errors: [] };
  const bot = new Foundry(
    "ignored-key",
    {
      foundry: { endpoint, tenantId: tenant },
      tokens,
      model: "gpt-6.2-sol",
      preferences: "Be brief.",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/jpeg;base64,frame",
      act: async () => {},
      error: (text) => log.errors.push(text),
      done: (text) => log.done.push(text),
    },
    async (url, init) => {
      assert.equal(url, endpoint + "/openai/v1/responses");
      assert.equal(
        init.headers.Authorization,
        "Bearer synthetic-token-" + tenant,
      );
      bodies.push(JSON.parse(init.body));
      return stream(completed("Hello Sam"));
    },
  );
  await bot.ask("Say hello");
  assert.deepEqual(log.errors, []);
  assert.deepEqual(log.done, ["Hello Sam"]);
  assert.equal(bodies[0].model, "gpt-6.2-sol");
  assert.equal(bodies[0].store, false);
  assert(!JSON.stringify(bodies).includes("ignored-key"));
});

test("failed or contradictory Foundry replies cannot dispatch an otherwise valid desktop call", async () => {
  const call = {
    type: "function_call",
    name: "desktop",
    status: "completed",
    call_id: "test",
    arguments: JSON.stringify({
      steps: [{ action: "scroll", effect: "none", dy: 40 }],
    }),
  };
  const error = { message: "private diagnostic" };
  const rejected = {
    type: "message",
    content: [{ type: "refusal", refusal: "No" }],
  };
  const valid = { status: "completed", output: [call] };
  const final = (response) => ({ type: "response.completed", response });
  for (const reply of [
    () =>
      stream(
        { type: "response.output_item.done", item: call },
        {
          type: "response.failed",
          response: { ...valid, status: "failed", error },
        },
        final(valid),
      ),
    () =>
      stream(
        {
          type: "response.cancelled",
          response: { ...valid, status: "cancelled" },
        },
        final(valid),
      ),
    () => stream(final({ ...valid, error })),
    () =>
      stream(
        final({
          ...valid,
          output: [call, { type: "error", message: "private diagnostic" }],
        }),
      ),
    () =>
      Response.json({
        ...valid,
        incomplete_details: { reason: "content_filter" },
      }),
    () =>
      Response.json({
        ...valid,
        output: [call, { type: "message", status: "failed" }],
      }),
    () => stream(final({ ...valid, output: [call, rejected] })),
  ]) {
    const actions = [],
      errors = [];
    const bot = new Foundry(
      null,
      {
        foundry: { endpoint },
        tokens: fakeTokens(),
        model: "gpt-6.2-sol",
        arm() {},
        cancel() {},
        status() {},
        frame: async () => "synthetic",
        act: (steps) => {
          actions.push(steps);
          throw Error("Unexpected action");
        },
        done: assert.fail,
        error: (message) => errors.push(message),
      },
      async () => reply(),
    );
    await bot.ask("Read this page");
    assert.deepEqual(actions, []);
    assert.equal(errors.length, 1);
    assert.doesNotMatch(errors[0], /private diagnostic|API key/);
  }
});

test("a refused sign-in is shown in words, never as a key problem", async () => {
  const log = { errors: [] };
  const bot = new Foundry(
    null,
    {
      foundry: { endpoint, tenantId: "" },
      tokens: fakeTokens(),
      model: "gpt-6.2-sol",
      preferences: "",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/jpeg;base64,frame",
      act: async () => {},
      error: (text) => log.errors.push(text),
      done() {},
    },
    async () => new Response("{}", { status: 401 }),
  );
  await bot.ask("Say hello");
  assert.equal(log.errors.length, 1);
  assert.match(log.errors[0], /az login/);
  assert.doesNotMatch(log.errors[0], /API key/);
  assert.throws(
    () => new Foundry(null, { foundry: { endpoint: "" } }),
    /Connect Microsoft Foundry/,
  );
});

test("a deployment check sends one test picture and judges the answer", async () => {
  const bodies = [];
  const check = (reply) =>
    checkDeployment({
      endpoint,
      model: "gpt-6.2-sol",
      tokens: fakeTokens(),
      request: async (url, init) => {
        bodies.push(JSON.parse(init.body));
        return reply();
      },
    });
  assert.deepEqual(await check(() => stream(completed("Red, blue"))), {
    id: "gpt-6.2-sol",
    sees: true,
  });
  assert.equal(
    (await check(() => stream(completed("I can't see images")))).sees,
    false,
  );
  assert.equal((await check(() => stream(completed("Blue, red")))).sees, false);
  assert.equal((await check(() => stream(completed("Red red")))).sees, false);
  await assert.rejects(
    check(() => new Response("{}", { status: 404 })),
    /no deployment named/,
  );
  const picture = bodies[0].input[0].content[1];
  assert.equal(picture.type, "input_image");
  assert.match(picture.image_url, /^data:image\/png;base64,/);
  await assert.rejects(
    checkDeployment({ endpoint, model: "a b", tokens: fakeTokens() }),
    /can’t be used/,
  );
});

function store(initial = {}) {
  let config = initial;
  const writes = [];
  return {
    writes,
    config: () => config,
    write: (next) => {
      writes.push(next);
      config = next;
    },
  };
}

test("a successful or refused probe never replaces the active connection", async () => {
  const disk = store({ provider: "chatgpt" });
  const seen = [];
  const result = await connect(
    { endpoint: endpoint + "/openai/v1" },
    {
      ...disk,
      env: {},
      tokens: fakeTokens(),
      check: async ({ model, tenantId }) => {
        seen.push([model, tenantId]);
        if (model === foundryService.models[1].id)
          throw Error("Microsoft Foundry has no deployment named “x”.");
        return { id: model, sees: model === foundryService.models[0].id };
      },
    },
  );
  assert.equal(result.endpoint, endpoint);
  assert.equal(result.account, "sam@example.com");
  assert.deepEqual(
    result.models.map((m) => [m.sees, !!m.problem]),
    [
      [true, false],
      [null, true],
      [false, false],
    ],
  );
  assert.deepEqual(disk.writes, []);
  assert(!JSON.stringify(result).includes("synthetic-token"));

  const failing = store({ provider: "chatgpt" });
  const refused = connect(
    { endpoint },
    {
      ...failing,
      env: {},
      tokens: fakeTokens(),
      check: async () => {
        throw new SignInError("Run “az login”.", "role");
      },
    },
  );
  await assert.rejects(refused, /az login/);
  assert.deepEqual(failing.writes, []);
});

test("a token from another tenant is tried in the other signed-in tenants", async () => {
  const disk = store({});
  const third = "00000000-0000-4000-8000-000000000003";
  const tokens = fakeTokens({ tid: tenant, upn: "sam@example.com" });
  tokens.tenants = async () => [tenant, third, other];
  const tried = [];
  const result = await connect(
    { endpoint },
    {
      ...disk,
      env: {},
      tokens,
      check: async ({ model, tenantId }) => {
        tried.push([model, tenantId]);
        if (tenantId !== other)
          throw new SignInError("Another tenant", "tenant");
        return { id: model, sees: true };
      },
    },
  );
  assert.equal(result.tenantId, other);
  assert.deepEqual(disk.writes, []);
  const [first, ...rest] = foundryService.models.map((m) => m.id);
  // One probe per tenant, then every model in the one that answered.
  assert.deepEqual(tried.slice(foundryService.models.length), [
    [first, third],
    [first, other],
    ...[first, ...rest].map((id) => [id, other]),
  ]);

  const nowhere = store({});
  tokens.tenants = async () => [tenant];
  await assert.rejects(
    connect(
      { endpoint },
      {
        ...nowhere,
        env: {},
        tokens,
        check: async () => {
          throw new SignInError("Another tenant", "tenant");
        },
      },
    ),
    /Another tenant/,
  );
  assert.deepEqual(nowhere.writes, []);
});

test("a late answer can't replace a newer attempt", async () => {
  const disk = store({});
  const result = await connect(
    { endpoint },
    {
      ...disk,
      env: {},
      tokens: fakeTokens(),
      check: async ({ model }) => ({ id: model, sees: true }),
      current: () => false,
    },
  );
  assert.equal(result, null);
  assert.deepEqual(disk.writes, []);
});

test("Foundry joins the services, and switching to it still asks again", () => {
  const { saveConfig, defaults } = require("../../app/providers");
  const ai = require("../../app/ai");
  register();
  register();
  assert.equal(defaults.foundry, foundryService.models[0].id);
  assert.equal(
    ai.services.filter((s) => s.name === "Microsoft Foundry").length,
    1,
  );
  assert.equal(ai.serviceName("foundry"), "Microsoft Foundry");
  const next = saveConfig(
    { provider: "openai", reviewMode: "never", shareControls: true },
    {
      provider: "foundry",
      model: "gpt-6.2-sol",
      reviewMode: "never",
      shareControls: true,
      preferences: "",
    },
    {},
    {},
  );
  assert.equal(next.provider, "foundry");
  assert.equal(next.models.foundry, "gpt-6.2-sol");
  assert.equal(next.reviewMode, "matters");
  assert.equal(next.secret, undefined);
});

test("legacy keys, model overrides and saved providers cannot enable a connection or voice", () => {
  const main = require("../../app/tomputer/main");
  const inherited = {
    OPENAI_API_KEY: "synthetic",
    GEMINI_API_KEY: "synthetic",
    OPENSKY_MODEL: "other",
    OPENSKY_CUSTOM_BASE_URL: "http://localhost:5000",
    TOMPUTER_FOUNDRY_ENDPOINT: endpoint,
  };
  const env = main.environment(inherited);
  assert.equal(inherited.OPENAI_API_KEY, undefined);
  assert.equal(env.GEMINI_API_KEY, undefined);
  const saved = {
    models: { foundry: "gpt-6-luna", openai: "other" },
    secret: "synthetic",
    voice: true,
    localVoice: true,
    autoListen: true,
    routerAudio: true,
    setupStep: "key",
  };
  for (const provider of [undefined, "openai", "chatgpt", "here", "custom"]) {
    const config = main.preferences({ ...saved, provider }, env);
    assert.equal(main.configured(config, env), false);
    assert.equal(main.provider(config, env), "foundry");
    assert.equal(config.secret, undefined);
    assert.equal(config.setupStep, "ai");
    assert.equal(config.voice, false);
    assert.equal(config.localVoice, false);
    assert.equal(config.autoListen, false);
    assert.equal(config.routerAudio, undefined);
  }
  const valid = { ...saved, provider: "foundry" };
  assert.equal(main.configured(valid, {}), false);
  assert.equal(main.configured(valid, env), true);
  assert.equal(
    main.configured(
      { ...valid, foundry: { endpoint: "https://example.org" } },
      env,
    ),
    false,
  );
  assert.equal(
    main.configured({ ...valid, models: { foundry: "other" } }, env),
    false,
  );
  assert.deepEqual(main.models(main.preferences(valid, env)), {
    foundry: "gpt-6-luna",
  });
});

test("a changed Foundry resource does not inherit sharing or skipped reviews", async (t) => {
  const main = require("../../app/tomputer/main");
  const foundry = require("../../app/tomputer/foundry");
  const previous = foundry.tokens();
  const config = {
    provider: "foundry",
    models: { foundry: "gpt-6.2-sol" },
    foundry: { endpoint, tenantId: tenant },
    reviewMode: "never",
    shareControls: true,
    foundryVoice: "mai",
    voice: true,
    maiDecision: true,
  };
  const address = "https://another.openai.azure.com";
  foundry.configure({ store: fakeTokens() });
  t.after(() =>
    foundry.configure({
      store: previous,
      settings: () => ({ endpoint: "", tenantId: "" }),
    }),
  );
  t.mock.method(global, "fetch", async () => stream(completed("red blue")));
  let probe;
  main.install({
    config: () => config,
    env: {},
    handle: (_, fn) => (probe = fn),
  });
  await probe("connect", { endpoint: address });
  const next = { ...config };
  const choice = { endpoint: address, model: config.models.foundry };
  assert.throws(
    () => main.select({ ...choice, endpoint }, next, config),
    /Check/,
  );
  main.select(choice, next, config);
  assert.equal(next.foundry.tenantId, tenant);
  assert.equal(next.foundry.endpoint, address);
  assert.equal(next.reviewMode, "matters");
  assert.equal(next.shareControls, false);
  assert.equal(next.foundryVoice, "off");
  assert.equal(next.voice, false);
  assert.equal(next.maiDecision, false);
  assert.equal(config.foundry.endpoint, endpoint);
});

test("updates never offer an upstream Opensky build", async () => {
  class Updates {
    constructor() {
      this.shell = { openExternal: (url) => (this.opened = url) };
    }
    async latest() {
      return { version: "99.0.0" };
    }
  }
  guardUpdates(Updates);
  const updates = new Updates();
  assert.equal(await updates.latest(), undefined);
  updates.page({ version: "99.0.0" });
  assert.equal(
    updates.opened,
    "https://github.com/tkubica12/tomputer/releases",
  );
  await assert.rejects(updates.download(), /no update channel/);
});
