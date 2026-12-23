// tomputer: a live check against Microsoft Foundry with real Entra sign-in.
//
//   node scripts/tomputer/check-foundry.js [https://name.openai.azure.com] [deployment...]
//
// Uses the address from the argument or TOMPUTER_FOUNDRY_ENDPOINT, and the
// Azure CLI sign-in (`az login`). Sends only a tiny synthetic test picture and
// synthetic text, never the screen, the microphone or desktop input. Prints
// what each deployment did, never a token, account name or raw response.
const { Tokens } = require("../../app/tomputer/entra");
const { connect } = require("../../app/tomputer/connect");
const {
  normalizeEndpoint,
  signedFetch,
  capabilities,
  offered,
  checkPicture,
} = require("../../app/tomputer/foundry");
const { foundryService } = require("../../app/tomputer/catalog");
const { input, readResponse } = require("../../app/openai");

const args = process.argv.slice(2);
const address = args.find((a) => a.startsWith("https://"));
const endpoint = normalizeEndpoint(
  address || process.env.TOMPUTER_FOUNDRY_ENDPOINT,
);
const tenantId = process.env.TOMPUTER_FOUNDRY_TENANT_ID || "";
const named = args.filter((a) => a !== address);
const models = named.length ? named : foundryService.models.map((m) => m.id);
if (!models.every(offered)) throw Error("Unknown Foundry deployment.");
const tokens = new Tokens();

// The same shape Opensky sends: Responses API, storage off, one function
// tool, low reasoning effort. Then the reasoning and the call are replayed
// with the tool's result, as the real client does after an action.
const tool = {
  type: "function",
  name: "desktop",
  description: "Run steps on the desktop.",
  parameters: {
    type: "object",
    properties: {
      steps: {
        type: "array",
        items: {
          type: "object",
          properties: { action: { type: "string" } },
          required: ["action"],
        },
      },
    },
    required: ["steps"],
  },
  strict: false,
};
async function respond(send, model, messages) {
  const started = Date.now();
  const response = await send(endpoint + capabilities.chat.path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(90000),
    body: JSON.stringify({
      model,
      stream: true,
      store: false,
      reasoning: { effort: "low" },
      parallel_tool_calls: false,
      instructions:
        "You control a desktop through the desktop tool. To scroll, call it with one step whose action is scroll. After it runs, answer in at most five words.",
      input: input(messages),
      tools: [tool],
    }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error(`HTTP ${response.status}`);
  }
  const message = await readResponse(response);
  return { message, ms: Date.now() - started };
}
async function toolRound(send, model) {
  const messages = [
    {
      role: "user",
      content: [
        { type: "text", text: "Scroll down once." },
        { type: "image_url", image_url: { url: checkPicture } },
      ],
    },
  ];
  const first = await respond(send, model, messages);
  const call = first.message.tool_calls?.[0];
  if (
    call?.function?.name !== "desktop" ||
    first.message.tool_calls.length !== 1
  )
    throw Error("Expected one desktop tool call.");
  const args = JSON.parse(call.function.arguments);
  if (args?.steps?.length !== 1 || args.steps[0]?.action !== "scroll")
    throw Error("Expected a single simulated scroll.");
  messages.push(first.message, {
    role: "tool",
    tool_call_id: call.id,
    content: "Executed",
  });
  const second = await respond(send, model, messages);
  return {
    replayed:
      !!second.message.content?.trim() && !second.message.tool_calls?.length,
    ms: first.ms + second.ms,
  };
}

(async () => {
  // Setup's own path: sign in, find the resource's tenant, test each picture.
  const started = Date.now();
  const found = await connect(
    { endpoint, ...(tenantId ? { tenantId } : {}) },
    { config: () => ({}), tokens, env: {} },
  );
  console.log(`Endpoint: ${found.endpoint}`);
  console.log(
    `Entra sign-in and deployment checks: ${Date.now() - started} ms`,
  );
  let failed = false;
  for (const { id, sees, problem } of found.models) {
    console.log(
      `${id}: picture test ${problem || (sees ? "passed" : "FAILED")}`,
    );
    if (models.includes(id)) failed ||= !sees;
  }
  const send = signedFetch({ endpoint, tenantId: found.tenantId, tokens });
  for (const model of models) {
    try {
      const round = await toolRound(send, model);
      console.log(
        `${model}: simulated scroll, replay ${round.replayed ? "ok" : "FAILED"} in ${round.ms} ms`,
      );
      failed ||= !round.replayed;
    } catch (error) {
      failed = true;
      console.log(
        `${model}: ${error instanceof SyntaxError ? "Invalid tool arguments." : error.message}`,
      );
    }
  }
  process.exitCode = failed ? 1 : 0;
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
