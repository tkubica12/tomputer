const test = require("node:test");
const assert = require("node:assert/strict");
const main = require("../../app/tomputer/main");
const { Foundry, signedFetch } = require("../../app/tomputer/foundry");
const { CzechVoice } = require("../../app/tomputer/speech");
const { wave } = require("../../app/speech");

const endpoint = "https://sample.services.ai.azure.com";
const target =
  "https://sample.cognitiveservices.azure.com/providers/microsoft/v1/systemone";
const model = "gpt-6.2-sol";
const profile = {
  foundry: { endpoint, deployments: [model] },
  provider: "foundry",
  models: { foundry: model },
};
const question = "Je na obrazovce chybové hlášení?";
const frame = "data:image/jpeg;base64,AQID";
const decision = (noul) =>
  Response.json({
    model: "microsoft-decision-1.1",
    answers: { error_visible: { type: "noul", noul } },
  });
const completion = (item) =>
  new Response(
    `data: ${JSON.stringify({
      type: "response.completed",
      response: { status: "completed", output: [item] },
    })}\n\n`,
  );

function session(respond, prefs = {}, Client = Foundry) {
  const calls = [],
    replies = [],
    errors = [],
    actions = [];
  const client = new Client(
    null,
    {
      ...main.options({ maiDecision: true }),
      foundry: profile.foundry,
      tokens: { get: async () => "synthetic" },
      model,
      preferences: "Private test preference",
      arm() {},
      status() {},
      cancel() {},
      frame: async () => frame,
      observe: async () => "Private control names",
      bind: () => (steps) => {
        actions.push(steps);
        throw Error("Review declined");
      },
      act: assert.fail,
      done: (text) => replies.push(text),
      error: (message) => errors.push(message),
      ...prefs,
    },
    async (url, init) => {
      calls.push({ url, ...init });
      return respond(url, init);
    },
  );
  return { client, calls, replies, errors, actions };
}

test("Decision is off until explicitly enabled for a connected profile", () => {
  for (const value of [undefined, 1, "true", false]) {
    const saved = main.preferences({ ...profile, maiDecision: value });
    assert.equal(main.options(saved).maiDecision, false);
  }
  assert.throws(() => main.option({}, "maiDecision", true), /Connect/);
  assert.throws(() => main.option(profile, "maiDecision", "true"), /Decision/);
  const on = main.option(
    { ...profile, reviewMode: "all" },
    "maiDecision",
    true,
  );
  assert.equal(main.preferences(on).maiDecision, true);
  assert.equal(on.reviewMode, "all");
  assert.equal(main.option(on, "maiDecision", false).maiDecision, false);
  assert.equal(main.preferences({ ...on, foundry: {} }, {}).maiDecision, false);
});

test("a Decision request signs only its exact path on the selected resource", async () => {
  const send = signedFetch({
    endpoint,
    capability: "decision",
    tokens: { get: assert.fail },
    request: assert.fail,
  });
  for (const url of [
    target.replace("sample", "other"),
    target + "?x=1",
    endpoint + "/openai/v1/responses",
  ])
    await assert.rejects(send(url), /address/);
});

test("only a standalone error check replaces chat, with one image and no tools or private text", async () => {
  for (const [prompt, probability, expected] of [
    [question, 0.8, /^Ano/],
    ["Je na obrazovce vidět chybová zpráva.", 0.2, /^Ne,/],
    [question, 0.79, /nedokážu určit/],
    ["Is there an error message on screen?", 0.99, /^Yes/],
    ["Is there an error message on the screen?", 0.5, /can’t tell/],
  ]) {
    const { client, calls, replies, errors, actions } = session(() =>
      decision(probability),
    );
    client.remember("Private question", "Private reply");
    await client.ask(prompt);
    assert.deepEqual(errors, []);
    assert.equal(calls.length, 1);
    const [request] = calls;
    assert.equal(request.url, target);
    assert.equal(request.redirect, "error");
    assert.equal(request.headers.Authorization, "Bearer synthetic");
    const body = JSON.parse(request.body);
    assert.equal(body.model, "Decision-1.1");
    assert.equal(body.questions.error_visible.type, "noul");
    assert.match(body.state, /image:screen\.jpeg/);
    assert.deepEqual(body.assets, {
      "screen.jpeg": { type: "image", format: "jpeg", data_base64: "AQID" },
    });
    assert.doesNotMatch(request.body, /Private|tools|synthetic/);
    assert.deepEqual(actions, []);
    assert.equal(replies.length, 1);
    assert.match(replies[0], expected);
    assert.equal(client.history.at(-1).content, replies[0]);
    client.close();
  }
});

test("Decision cannot upload a missing, malformed or unbound view", async () => {
  for (const options of [
    { frame: async () => "" },
    { frame: async () => "data:image/jpeg;base64,not a picture" },
    { bind: () => null },
  ]) {
    const { client, calls, errors, replies } = session(assert.fail, options);
    await client.ask(question);
    assert.equal(calls.length, 0);
    assert.equal(errors.length, 1);
    assert.deepEqual(replies, []);
  }
});

test("disabled checks use normal chat and compound requests still face the bound action guard", async () => {
  const chat = session(
    () =>
      completion({
        type: "message",
        content: [{ type: "output_text", text: "Chat reply" }],
      }),
    { maiDecision: false },
  );
  await chat.client.ask(question);
  assert.deepEqual(chat.replies, ["Chat reply"]);
  assert.equal(chat.calls[0].url, endpoint + "/openai/v1/responses");
  assert.equal(JSON.parse(chat.calls[0].body).model, model);
  chat.client.close();

  const steps = [{ action: "scroll", effect: "none", dy: 40 }];
  const guarded = session(() =>
    completion({
      type: "function_call",
      name: "desktop",
      call_id: "test",
      arguments: JSON.stringify({ steps }),
    }),
  );
  await guarded.client.ask(question + " Posuň stránku dolů.");
  assert.equal(guarded.calls.length, 1);
  assert.equal(guarded.calls[0].url, endpoint + "/openai/v1/responses");
  assert.equal(guarded.actions.length, 1);
  assert.deepEqual(guarded.errors, ["Review declined"]);
  assert.deepEqual(guarded.replies, []);
});

test("speech uses the same check after final transcription and speaks only the accepted answer", async () => {
  let played = false;
  const { client, calls, replies, errors, actions } = session(
    (url) => {
      if (url.includes("transcriptions:transcribe"))
        return Response.json({ combinedPhrases: [{ text: question }] });
      if (url === target) return decision(0.97);
      return new Response(Buffer.alloc(4), {
        headers: { "Content-Type": "audio/basic" },
      });
    },
    { play: () => (played = true) },
    CzechVoice,
  );
  await client.voiceReady();
  await client.ask(null, wave(Buffer.alloc(9600)));
  assert.deepEqual(errors, []);
  assert.equal(calls.length, 3);
  assert.equal(calls[1].url, target);
  assert.match(calls[2].body, /Ano,/);
  assert.match(replies[0], /^Ano,/);
  assert(played);
  assert.deepEqual(actions, []);
  client.close();
});

test("invalid, missing or uncertain deployments never cause an action or silent fallback", async () => {
  for (const reply of [
    () => decision("1"),
    () => decision(1.1),
    () =>
      Response.json({
        model: "microsoft-decision-1.1",
        answers: { error_visible: { type: "choice", noul: 1 } },
      }),
    () =>
      Response.json({
        model: "unexpected",
        answers: { error_visible: { type: "noul", noul: 1 } },
      }),
    () => new Response("Private diagnostic"),
    () => new Response("Private diagnostic", { status: 404 }),
  ]) {
    const { client, calls, replies, errors, actions } = session(reply);
    await client.ask(question);
    assert.equal(errors.length, 1);
    assert.doesNotMatch(errors[0], /Private/);
    assert.deepEqual(
      calls.map((c) => c.url),
      [target],
    );
    assert.deepEqual(replies, []);
    assert.deepEqual(actions, []);
  }
});

test("no late answer survives Stop, takeover or a display change", async () => {
  for (const event of ["close", "interrupt", "display"]) {
    let display = 1;
    const sent = Promise.withResolvers();
    const pending = Promise.withResolvers();
    const { client, calls, replies, actions, errors } = session(
      () => {
        sent.resolve();
        return pending.promise;
      },
      { displayVersion: () => display },
    );
    const asking = client.ask(question);
    await sent.promise;
    if (event === "display") display++;
    else client[event]();
    pending.resolve(decision(0.99));
    await asking;
    assert.equal(calls.length, 1);
    assert.deepEqual(actions, []);
    assert.deepEqual(replies, []);
    if (event === "display") assert.match(errors[0], /target changed/);
    else assert.deepEqual(errors, []);
    client.close();
  }
});
