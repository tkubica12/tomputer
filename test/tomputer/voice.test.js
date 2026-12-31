const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { setImmediate: tick } = require("node:timers/promises");
const main = require("../../app/tomputer/main");
const { voiceOptions } = require("../../app/tomputer/catalog");
const {
  Foundry,
  addressFor,
  signedFetch,
} = require("../../app/tomputer/foundry");
const { wave } = require("../../app/speech");
const {
  CzechVoice,
  synthesize,
  transcribe,
} = require("../../app/tomputer/speech");
const FoundryRealtime = require("../../app/tomputer/realtime");

const endpoint = "https://synthetic.services.ai.azure.com";
const tenantId = "00000000-0000-4000-8000-000000000001";
const foundry = { endpoint, tenantId, deployments: ["gpt-6-luna"] };
const profile = {
  foundry,
  provider: "foundry",
  models: { foundry: "gpt-6-luna" },
};
const tokens = { get: async () => "synthetic", forget() {} };
const options = {
  foundry,
  tokens,
  model: "gpt-6-luna",
  ...main.options({}),
  arm() {},
  status() {},
  cancel() {},
  frame: async () => "synthetic",
  bind: () => assert.fail,
  act: assert.fail,
  play: assert.fail,
  error: assert.fail,
  done: () => true,
};

test("loading a manual-only profile does not add a wake setting or change setup progress", () => {
  const saved = {
    ...profile,
    ...main.options({}),
    foundryVoice: "mai",
    voice: true,
    autoListen: false,
    localVoice: false,
    reviewMode: "all",
    setupStep: "welcome",
    onboarded: false,
  };
  assert.deepEqual(main.preferences(structuredClone(saved)), saved);
});

test("only explicit Foundry modes enable the microphone and typing never uses them", () => {
  const config = main.preferences({
    ...profile,
    voice: true,
    localVoice: true,
    autoListen: true,
    wake: true,
    shareControls: true,
    reviewMode: "never",
  });
  assert.equal(config.voice, false);
  assert.equal(config.wake, false);
  assert.throws(() => main.client(config, true), /voice/i);
  assert.throws(() => main.check("set", ["autoListen"], true), /setting/);
  for (const name of ["autoListen", "wake"])
    for (const value of [true, 1, "true"])
      assert.throws(() => main.check("set", name, value), /Voice/);
  assert.throws(() => main.option({}, "foundryVoice", "mai"), /first/);
  for (const [name, value] of [
    ["foundryVoice", "openai"],
    ["maiVoice", "<voice>"],
    ["realtimeVoice", "https://example.org"],
  ])
    assert.throws(() => main.option(config, name, value), /voice/);
  for (const [mode, Client] of [
    ["mai", CzechVoice],
    ["realtime", FoundryRealtime],
  ]) {
    const on = main.preferences(main.option(config, "foundryVoice", mode));
    assert.equal(main.client(on, true), Client);
    assert.equal(main.client(on, false), Foundry);
    assert.equal(on.autoListen, false);
    assert.equal(on.wake, false);
    assert.equal(on.localVoice, false);
    assert.equal(on.shareControls, false);
    assert.equal(on.reviewMode, "matters");
    assert.equal(main.option(on, "foundryVoice", "off").voice, false);
    assert.equal(
      main.preferences(main.option(on, "voice", false)).voice,
      false,
    );
    assert.equal(main.preferences({ ...on, foundry: {} }, {}).voice, false);
  }
  assert(main.spokenStop("Přestaň poslouchat!"));
  assert(!main.spokenStop("Zastav za minutu."));
});

test("only the listening bar's main frame can request audio alone", () => {
  let check, ask, active;
  main.restrictMedia(
    {
      setPermissionCheckHandler: (fn) => (check = fn),
      setPermissionRequestHandler: (fn) => (ask = fn),
    },
    () => active,
  );
  const bar = {};
  const permit = (contents, details) => {
    let allowed;
    ask(contents, "media", (ok) => (allowed = ok), {
      isMainFrame: true,
      mediaTypes: ["audio"],
      ...details,
    });
    return allowed;
  };
  assert.equal(permit(bar), false);
  active = bar;
  assert(permit(bar));
  assert(!permit({}));
  assert(!permit(bar, { isMainFrame: false }));
  assert(!permit(bar, { mediaTypes: ["audio", "video"] }));
  assert(check(bar, "media", "", { mediaType: "audio", isMainFrame: true }));
  assert(!check(bar, "media", "", { mediaType: "video", isMainFrame: true }));
  active = null;
  assert(!permit(bar));
  assert(main.acceptsAudio(new ArrayBuffer(960)));
  for (const input of [
    new ArrayBuffer(959),
    { byteLength: 960 },
    "audio",
    null,
  ])
    assert(!main.acceptsAudio(input));
});

test("the speech signer rejects other resources, capabilities and queries before signing", async () => {
  const never = { get: assert.fail };
  const access = { endpoint, tokens: never };
  const url = addressFor(endpoint, "speech");
  const send = signedFetch({
    ...access,
    capability: "speech",
    request: assert.fail,
  });
  for (const target of [
    url + "?key=x",
    url.replace("synthetic", "other"),
    addressFor(endpoint, "transcribe"),
    endpoint + "/openai/v1/responses",
  ])
    await assert.rejects(send(target), /address/);
  for (const capability of ["live", "realtime", "other"])
    assert.throws(() => signedFetch({ ...access, capability }), /capability/);
  await assert.rejects(
    synthesize(access, "bad", "Hello", new AbortController().signal),
    /Czech/,
  );
});

test("a cut-off request never leaves the PC and an error page cannot be played as PCM", async () => {
  const signal = new AbortController().signal;
  await assert.rejects(
    transcribe(
      { endpoint, tokens: { get: assert.fail } },
      wave(Buffer.alloc(30 * 24000 * 2)),
      signal,
      assert.fail,
    ),
    /under 30 seconds/,
  );
  await assert.rejects(
    synthesize(
      { endpoint, tokens },
      options.maiVoice,
      "Test",
      signal,
      async () => new Response("Not audio."),
    ),
    /Foundry speech failed/,
  );
});

const data = (text) => Response.json({ combinedPhrases: [{ text }] });
const response = (answer) =>
  new Response(
    `data: ${JSON.stringify({
      type: "response.completed",
      response: {
        status: "completed",
        output: [
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: answer }],
          },
        ],
      },
    })}\n\n`,
  );
function blocks(client, count, loud = false) {
  for (let i = 0; i < count; i++)
    client.audio(Buffer.alloc(960, loud ? 20 : 0));
}

test("only a finished utterance reaches MAI, then the checked chat model and escaped Czech SSML", async () => {
  const sent = [],
    plays = [],
    heard = [],
    errors = [];
  const client = new CzechVoice(
    null,
    {
      ...options,
      partial: (text) => heard.push(text),
      play: (pcm) => plays.push(pcm),
      error: (message) => errors.push(message),
    },
    async (url, init) => {
      sent.push([url, init]);
      if (sent.length === 1) return data("Kolik je hodin?");
      if (sent.length === 2)
        return response("Pět & <audio src='https://example.org'/>.");
      return new Response(Buffer.from([1, 2, 3, 4]), {
        headers: { "Content-Type": "audio/basic" },
      });
    },
  );
  assert.throws(() => blocks(client, 1), /Voice/);
  await client.voiceReady();
  blocks(client, 25, true);
  blocks(client, 25);
  await tick();
  assert.deepEqual(sent, []);
  blocks(client, 35);
  await tick();
  assert.deepEqual(errors, []);
  assert.deepEqual(heard, ["Kolik je hodin?"]);
  assert.deepEqual(
    sent.map(([url]) => url),
    [
      addressFor(endpoint, "transcribe"),
      endpoint + "/openai/v1/responses",
      addressFor(endpoint, "speech"),
    ],
  );
  for (const [, init] of sent) {
    assert.equal(init.headers.Authorization, "Bearer synthetic");
    assert.equal(init.redirect, "error");
  }
  const form = sent[0][1].body;
  assert.equal(form.get("audio").size, 44 + 85 * 960);
  assert.deepEqual(JSON.parse(form.get("definition")), {
    locales: ["cs"],
    enhancedMode: { enabled: true, model: "MAI-Transcribe-2.5" },
  });
  const chat = sent[1][1].body;
  assert.equal(JSON.parse(chat).model, "gpt-6-luna");
  assert.match(chat, /Kolik je hodin/);
  assert.doesNotMatch(chat, /input_audio/);
  assert.match(
    sent[2][1].body,
    /cs-CZ-Harper:MAI-Voice-2\.1-Flash.*&amp; &lt;audio/,
  );
  assert.deepEqual(plays, [Buffer.from([1, 2, 3, 4])]);
  client.close();
});

test("Stop before transcription, an empty clip or a rejected reply cannot start another step", async () => {
  for (const mode of ["stop", "missed", "veto", "late", "interrupt"]) {
    const pending = Promise.withResolvers();
    let frames = 0,
      requests = 0,
      missed = 0;
    const client = new CzechVoice(
      null,
      {
        ...options,
        frame: async () => {
          frames++;
          return "synthetic";
        },
        missed: () => missed++,
        done: () =>
          mode === "late" ? Promise.resolve(false) : mode !== "veto",
      },
      async () => {
        requests++;
        if (requests === 1)
          return mode === "stop"
            ? pending.promise
            : data(mode === "missed" ? "" : "Test");
        if (requests === 2) return response("Odpověď");
        return pending.promise;
      },
    );
    await client.voiceReady();
    blocks(client, 20, true);
    blocks(client, 60);
    await tick();
    if (mode === "stop") {
      client.close();
      pending.resolve(data("Něco udělej"));
    } else if (mode === "interrupt") {
      blocks(client, 6, true);
      pending.resolve(
        new Response(Buffer.alloc(8), {
          headers: { "Content-Type": "audio/basic" },
        }),
      );
    }
    await tick();
    assert.equal(frames, ["stop", "missed"].includes(mode) ? 0 : 1);
    assert.equal(missed, mode === "missed" ? 1 : 0);
    assert.equal(
      requests,
      { stop: 1, missed: 1, veto: 2, late: 2, interrupt: 3 }[mode],
    );
    client.close();
  }
});

class Socket extends EventEmitter {
  sent = [];
  readyState = 1;
  constructor(url, init) {
    super();
    this.url = url;
    this.init = init;
    queueMicrotask(() => this.emit("open"));
  }
  send(message) {
    const item = JSON.parse(message);
    this.sent.push(item);
    if (item.type === "session.update")
      this.emit(
        "message",
        JSON.stringify({ ...item, type: "session.updated" }),
      );
  }
  close() {
    this.readyState = 3;
  }
}

async function start(client) {
  client.audio(Buffer.alloc(960));
  await client.receive({ type: "input_audio_buffer.speech_started" });
  await client.receive({ type: "input_audio_buffer.committed" });
  const response = {
    id: `r${client.generation}`,
    metadata: { turn: String(client.generation) },
    status: "completed",
  };
  await client.receive({ type: "response.created", response });
  return response;
}

test("Stop while signing in opens no socket; transport and service errors are not reflected", async () => {
  const pending = Promise.withResolvers();
  const client = new FoundryRealtime(
    null,
    { ...options, tokens: { get: () => pending.promise } },
    Socket,
  );
  const connecting = client.voiceReady();
  client.close();
  pending.resolve("synthetic");
  await assert.rejects(connecting, /abort/i);
  assert.equal(client.ws, undefined);
  const errors = [];
  const connected = new FoundryRealtime(
    null,
    { ...options, error: (message) => errors.push(message) },
    Socket,
  );
  await connected.voiceReady();
  await connected.receive({
    type: "error",
    error: { message: "Bearer synthetic" },
  });
  assert.equal(connected.ws.readyState, 3);
  assert.equal(errors.length, 1);
  assert.doesNotMatch(errors[0], /synthetic/);
});

test("Realtime handles a Foundry 403 without interpreting an OpenAI key error", () => {
  const errors = [];
  const client = new FoundryRealtime(
    null,
    { ...options, error: (message) => errors.push(message) },
    Socket,
  );
  client.ws = new Socket();
  client.listen();
  let drained = false;
  client.ws.emit(
    "unexpected-response",
    {},
    {
      statusCode: 403,
      resume() {
        drained = true;
      },
    },
  );
  assert.ok(drained);
  assert.equal(client.ws.readyState, 3);
  assert.deepEqual(errors, [
    "Foundry Realtime refused the connection. Check deployment and access.",
  ]);
});

test("Realtime posts audio only to this resource, and plays only a completed current response", async () => {
  const played = [],
    replies = [];
  const client = new FoundryRealtime(
    null,
    {
      ...options,
      play: (bytes) => played.push(bytes),
      done: (reply) => replies.push(reply),
    },
    Socket,
  );
  await client.voiceReady();
  assert.equal(
    client.ws.url,
    "wss://synthetic.openai.azure.com/openai/v1/realtime?model=gpt-realtime-2.1",
  );
  assert.equal(client.ws.init.headers.Authorization, "Bearer synthetic");
  assert.equal(client.ws.init.followRedirects, false);
  for (const interrupted of [true, false]) {
    const response = await start(client);
    await client.receive({ type: "response.failed", response_id: "earlier" });
    await client.receive({
      type: "response.output_audio.delta",
      response_id: response.id,
      delta: "AQI=",
    });
    await client.receive({
      type: "response.output_audio_transcript.delta",
      response_id: response.id,
      delta: "Sedm.",
    });
    assert.deepEqual(played, []);
    if (interrupted) client.interrupt();
    await client.receive({
      type: "response.done",
      response: { ...response, output: [] },
    });
  }
  assert.deepEqual(replies, ["Sedm."]);
  assert.deepEqual(played, [Buffer.from([1, 2])]);
  assert(!JSON.stringify(client.ws.sent).includes("synthetic-token"));
  client.close();
});

test("Realtime discards audio and actions from failed, incomplete or refused replies", async () => {
  const call = {
    type: "function_call",
    name: "desktop",
    call_id: "id",
    status: "completed",
    arguments: JSON.stringify({
      steps: [{ action: "scroll", effect: "none", dy: 200 }],
    }),
  };
  const error = { code: 401, message: "private diagnostic" };
  for (const [type, failure] of [
    ["response.failed", { error, metadata: undefined }],
    ["response.incomplete", {}],
    ["response.canceled", {}],
    ["response.cancelled", {}],
    ["response.failed", { id: undefined }],
    ["response.done", { status: "failed", status_details: { error } }],
    ["response.done", { status: "incomplete" }],
    ["response.done", { status: "cancelled" }],
    ["response.done", { status_details: { error } }],
    [
      "response.done",
      { status_details: { type: "cancelled", reason: "turn_detected" } },
    ],
    [
      "response.done",
      { output: [call, { type: "message", status: "failed" }] },
    ],
    [
      "response.done",
      {
        output: [
          call,
          { type: "message", content: [{ type: "refusal", refusal: "No" }] },
        ],
      },
    ],
  ]) {
    const actions = [],
      played = [],
      errors = [];
    const client = new FoundryRealtime(
      null,
      {
        ...options,
        bind: () => (steps) => actions.push(steps),
        play: (audio) => played.push(audio),
        error: (message) => errors.push(message),
      },
      Socket,
    );
    await client.voiceReady();
    const response = await start(client);
    const send = (event) => client.ws.emit("message", JSON.stringify(event));
    send({
      type: "response.output_audio.delta",
      response_id: response.id,
      delta: "AQI=",
    });
    send({
      type: "response.output_item.done",
      response_id: response.id,
      item: call,
    });
    send({ type, response: { ...response, output: [call], ...failure } });
    send({ type: "response.done", response: { ...response, output: [call] } });
    await tick();
    assert.deepEqual(actions, []);
    assert.deepEqual(played, []);
    assert.equal(errors.length, 1);
    assert.doesNotMatch(errors[0], /private diagnostic|API key/);
    assert.equal(client.ws.readyState, 3);
  }
});

test("Realtime waits for a late screen check and drops interrupted or vetoed speech", async () => {
  for (const mode of ["allow", "veto", "interrupt", "stop"]) {
    const check = Promise.withResolvers();
    const plays = [];
    const client = new FoundryRealtime(
      null,
      {
        ...options,
        done: () => check.promise,
        play: (audio) => plays.push(audio),
      },
      Socket,
    );
    await client.voiceReady();
    const response = await start(client);
    await client.receive({
      type: "response.output_audio.delta",
      response_id: response.id,
      delta: "AQI=",
    });
    const finishing = client.receive({
      type: "response.done",
      response: { ...response, output: [] },
    });
    assert.deepEqual(plays, []);
    if (mode === "interrupt") client.interrupt();
    if (mode === "stop") client.close();
    check.resolve(mode !== "veto");
    await finishing;
    assert.deepEqual(plays, mode === "allow" ? [Buffer.from([1, 2])] : []);
    client.close();
  }
});

test("Realtime cannot play a tool turn or bypass a refused screen-bound action", async () => {
  const attempts = [];
  const client = new FoundryRealtime(
    null,
    {
      ...options,
      bind: () => (steps) => {
        attempts.push(steps);
        throw Error("Action cancelled");
      },
    },
    Socket,
  );
  await client.voiceReady();
  const response = await start(client);
  const steps = [{ action: "scroll", effect: "none", dy: 200 }];
  const call = {
    type: "function_call",
    name: "desktop",
    arguments: JSON.stringify({ steps }),
    call_id: "a",
    status: "completed",
  };
  await client.receive({
    type: "response.output_audio.delta",
    response_id: response.id,
    delta: "AQI=",
  });
  await client.receive({
    type: "response.output_item.done",
    response_id: response.id,
    item: call,
  });
  assert.deepEqual(attempts, []);
  await assert.rejects(
    client.receive({
      type: "response.done",
      response: { ...response, output: [call] },
    }),
    /Action cancelled/,
  );
  assert.deepEqual(attempts, [steps]);
  assert(
    !client.ws.sent.some((item) => item.item?.type === "function_call_output"),
  );
  client.close();
});
