// tomputer: a smoke test for the fork's screens, in the real windows.
//
//   node scripts/start.js scripts/tomputer/smoke.js
//
// Like upstream's scripts/smoke.js: an isolated profile, English, and no page
// or settings app opens. The Foundry resource and the Entra sign-in are
// simulated, so nothing leaves the computer: a request to any other address
// that isn't on this computer is refused and reported. No microphone, no
// screen sharing and no desktop input.
const { app, BrowserWindow, shell } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tomputer-test-"));
app.setPath("userData", dir);
process.env.XDG_CONFIG_HOME = path.join(dir, "xdg");
app.getPreferredSystemLanguages = () => ["en-US"];
// Start like a first launch, with only a Foundry address in the environment.
for (const name of Object.keys(process.env))
  if (
    /^(?:OPENAI|AI_GATEWAY|DEEPSEEK|OPENROUTER|TRUSTEDROUTER|GEMINI|OPENSKY_CUSTOM|TOMPUTER_FOUNDRY)_/.test(
      name,
    )
  )
    delete process.env[name];
const endpoint = "https://synthetic.openai.azure.com";
process.env.TOMPUTER_FOUNDRY_ENDPOINT = endpoint;
shell.opened = [];
shell.openExternal = async (url) => {
  shell.opened.push(url);
};

// A synthetic sign-in. The token must never reach a window or a file.
const token = "synthetic-entra-token";
require("../../app/tomputer/foundry").configure({
  store: {
    get: async () => token,
    account: async () => ({
      tenantId: "00000000-0000-4000-8000-000000000001",
      name: "sam@example.com",
    }),
    tenants: async () => [],
    forget() {},
  },
});

// A synthetic Foundry resource. Luna answers as if it couldn't see.
const asked = [];
const refused = new Set();
const local = new Set(["127.0.0.1", "localhost", "[::1]"]);
const realFetch = global.fetch;
const reply = (text) =>
  new Response(
    [
      { type: "response.output_text.delta", delta: text },
      {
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
      },
    ]
      .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
      .join(""),
    { headers: { "Content-Type": "text/event-stream" } },
  );
global.fetch = async (url, init = {}) => {
  const address = URL.parse(String(url));
  if (local.has(address?.hostname)) return realFetch(url, init);
  if (String(url) !== endpoint + "/openai/v1/responses") {
    refused.add(address?.origin || "an invalid address");
    throw Error("The smoke test keeps everything on this computer.");
  }
  const body = JSON.parse(init.body);
  asked.push({ model: body.model, auth: init.headers?.Authorization });
  return reply(
    body.model === "gpt-6-luna" ? "I can’t see pictures." : "Red, blue",
  );
};

require("../../app/main");

const find = (name) =>
  BrowserWindow.getAllWindows().find(
    (w) => !w.isDestroyed() && w.webContents.getURL().endsWith(`/${name}.html`),
  );
// Windows can take many seconds to start on a busy computer.
const until = async (test, what, seconds = 60) => {
  for (let i = 0; i < seconds * 20; i++) {
    if (await test().catch(() => false)) return;
    await wait(50);
  }
  throw Error("Timeout waiting for " + what);
};
const preferences = () =>
  fs.readFileSync(path.join(dir, "preferences.json"), "utf8");

app
  .whenReady()
  .then(async () => {
    const started = performance.now();
    await until(async () => find("setup")?.isVisible(), "the setup window");
    const setup = (code) =>
      find("setup").webContents.executeJavaScript(code, true);
    await until(() => setup("typeof screens.ai === 'function'"), "setup");
    assert(
      await setup(
        "typeof require === 'undefined' && typeof process === 'undefined'",
      ),
      "Setup must not expose Node",
    );

    // Setup's AI step is the Foundry screen, filled from the environment.
    await setup('go("ai"), 0');
    const title = (text) =>
      until(
        () =>
          setup(
            `view.querySelector("h1")?.textContent === ${JSON.stringify(text)}`,
          ),
        text,
      );
    await title("Connect Microsoft Foundry");
    await until(
      () =>
        setup(
          `view.querySelector(".field").value === ${JSON.stringify(endpoint)}`,
        ),
      "the address from the environment",
    );
    assert.equal(await setup('$("next").textContent'), "Connect");
    await setup('$("next").click(), 0');
    await until(
      () => setup('view.innerText.includes("Signed in as sam@example.com")'),
      "the sign-in",
    );
    const models = await setup(
      `[...view.querySelectorAll(".mds button.md")].map((b) => [b.querySelector("span").firstChild.textContent, b.disabled, !!b.querySelector("em")])`,
    );
    assert.deepEqual(models, [
      ["GPT-6.2 Sol", false, true],
      ["GPT-6.3 Astra", false, false],
      ["GPT-6 Luna", true, false],
    ]);
    assert.deepEqual(asked.map((a) => a.model).sort(), [
      "gpt-6-luna",
      "gpt-6.2-sol",
      "gpt-6.3-astra",
    ]);
    assert(asked.every((a) => a.auth === "Bearer " + token));
    assert(
      !(await setup("document.documentElement.outerHTML")).includes(token),
      "The token must not reach the window",
    );
    assert.equal(await setup('$("next").textContent'), "Continue");
    await setup('$("next").click(), 0');
    await until(
      async () => JSON.parse(preferences()).provider === "foundry",
      "the saved choice",
    );
    const saved = JSON.parse(preferences());
    assert.equal(saved.models?.foundry, "gpt-6.2-sol");
    assert.deepEqual(saved.foundry, { endpoint, tenantId: "" });
    assert(!preferences().includes(token), "The token must not be saved");

    // Settings offers Microsoft Foundry only, and opens the same screen.
    const bar = find("bar");
    const run = (code) => bar.webContents.executeJavaScript(code, true);
    await until(() => run("typeof openSettings === 'function'"), "the bar");
    await run('sky.invoke("settings").then(applyPrefs)');
    assert.equal(await run("aiStatus()"), "Signed in with Microsoft Entra ID");
    await run('openSettings("switch")');
    await until(() => run('page === "switch"'), "the switch page");
    const rows = await run(
      '[...$("settings").querySelectorAll("button, .ln")].map((b) => b.textContent)',
    );
    assert(rows.some((text) => text.startsWith("Microsoft Foundry")));
    for (const hidden of ["ChatGPT", "Your own server", "On this computer"])
      assert(
        !rows.some((text) => text.startsWith(hidden)),
        hidden + " must be hidden",
      );
    // Setup is still open from the first launch, so it goes back to the step.
    await setup('go("welcome"), 0');
    await run(
      '[...$("settings").querySelectorAll("button, .ln")].find((b) => b.textContent.startsWith("Microsoft Foundry")).click()',
    );
    await until(() => setup('step === "ai"'), "setup for another resource");
    await title("Connect Microsoft Foundry");
    assert.deepEqual(shell.opened, []);

    console.log(
      `tomputer smoke passed in ${Math.round(performance.now() - started)} ms.`,
    );
    if (refused.size)
      console.log("Refused requests to:", [...refused].join(", "));
    finish(0);
  })
  .catch((error) => {
    console.error(error);
    finish(1);
  });
function finish(code) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A window may still hold a file. The folder is in the temp folder.
  }
  app.exit(code);
}
