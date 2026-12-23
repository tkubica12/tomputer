// tomputer: a smoke test for the fork's screens, in the real windows.
//
//   node scripts/start.js scripts/tomputer/smoke.js
//
// Like upstream's scripts/smoke.js: an isolated profile, English, and no page
// or settings app opens. The Foundry resource and the Entra sign-in are
// simulated, so nothing leaves the computer: a request to any other address
// is refused and reported. No microphone, screen sharing or desktop input.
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
// Simulate an upgrade with stale upstream settings and environment keys.
for (const name of Object.keys(process.env))
  if (
    /^(?:OPENAI|AI_GATEWAY|DEEPSEEK|OPENROUTER|TRUSTEDROUTER|GEMINI|OPENSKY_CUSTOM|TOMPUTER_FOUNDRY)_/.test(
      name,
    )
  )
    delete process.env[name];
const endpoint = "https://synthetic.openai.azure.com";
process.env.TOMPUTER_FOUNDRY_ENDPOINT = endpoint;
process.env.GEMINI_API_KEY = "synthetic-google";
process.env.OPENAI_API_KEY = "synthetic-openai";
fs.writeFileSync(
  path.join(dir, "preferences.json"),
  JSON.stringify({
    provider: "here",
    models: { here: "qwen3-vl-2b" },
    voice: true,
    autoListen: true,
    localVoice: true,
    reviewMode: "never",
    shareControls: true,
  }),
);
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

function fail(error) {
  console.error(error);
  finish(1);
}
process.on("uncaughtException", fail);
process.on("unhandledRejection", fail);
app.on("web-contents-created", (_, contents) => {
  contents.on("did-fail-load", (_, code, message) => {
    fail(Error(`Window load failed (${code}): ${message}`));
  });
  contents.on("render-process-gone", (_, details) => {
    fail(Error(`Renderer stopped: ${details.reason}`));
  });
});
setTimeout(() => {
  console.error("Tomputer smoke timed out.");
  finish(1);
}, 180000).unref();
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
  const windows = BrowserWindow.getAllWindows().map((win) => ({
    file: path.basename(win.webContents.getURL()),
    loading: win.webContents.isLoading(),
    visible: win.isVisible(),
  }));
  throw Error("Timeout waiting for " + what + ": " + JSON.stringify(windows));
};
const preferences = () =>
  fs.readFileSync(path.join(dir, "preferences.json"), "utf8");

app
  .whenReady()
  .then(async () => {
    const started = performance.now();
    await until(
      async () => find("setup")?.isVisible(),
      "the setup window",
      120,
    );
    const setup = (code) =>
      find("setup").webContents.executeJavaScript(code, true);
    await until(() => setup("typeof screens.ai === 'function'"), "setup");
    assert(
      await setup(
        "typeof require === 'undefined' && typeof process === 'undefined'",
      ),
      "Setup must not expose Node",
    );

    const initial = await setup('sky.invoke("settings")');
    assert.equal(initial.configured, false);
    assert.equal(initial.provider, "foundry");
    assert.equal(initial.voice, false);
    assert.equal(initial.autoListen, false);
    assert.equal(initial.packagedVoice, false);
    assert.equal(initial.shareControls, false);
    assert.equal(initial.reviewMode, "matters");
    assert.deepEqual(Object.keys(initial.models), ["foundry"]);
    assert.equal(process.env.OPENAI_API_KEY, undefined);
    for (const args of [
      ["set", "voice", true],
      ["set", "autoListen", true],
      ["set", "localVoice", true],
      ["setup", "listen"],
      ["setup", "checkWhisper"],
      ["permissions", "mic"],
      ["account", true],
      ["connector"],
      ["getKey", "openai"],
      ["onDevice", "download"],
      ["inspectServer", "https://synthetic.invalid"],
      ["connect", { connection: "here", model: "qwen3-vl-2b" }],
      ["connect", { connection: "openai", model: "gpt-6.2-sol" }],
      ["connect", { connection: "foundry", model: "unknown" }],
      ["connect", { connection: "foundry", model: "gpt-6.2-sol", key: "x" }],
      ["connect", { connection: "foundry", model: "gpt-6.2-sol" }],
    ])
      await assert.rejects(
        setup(`sky.invoke(...${JSON.stringify(args)})`),
        /Foundry|Voice/,
      );
    assert.equal(asked.length, 0);
    const title = (text) =>
      until(
        () =>
          setup(
            `view.querySelector("h1")?.textContent === ${JSON.stringify(text)}`,
          ),
        text,
      );
    await until(
      () => setup('!!view.querySelector("h1")'),
      "the initial heading",
    );
    assert.equal(
      await setup('view.querySelector("h1").textContent'),
      "Control your PC by typing",
    );
    assert.deepEqual(await setup("path()"), [
      "welcome",
      "ai",
      "shortcut",
      "practice",
      "ready",
    ]);
    await setup('$("next").click(), 0');
    await title("Connect Microsoft Foundry");
    await setup("goBack(), 0");
    await title("Control your PC by typing");
    await setup('go("key"), 0');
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
    if (process.env.SKY_TEST_IMAGES) {
      await wait(900);
      const image = await find("setup").webContents.capturePage();
      fs.writeFileSync(
        path.join(process.env.SKY_TEST_IMAGES, "foundry.png"),
        image.toPNG(),
      );
    }
    assert.equal(JSON.parse(preferences()).foundry, undefined);
    await assert.rejects(
      setup(
        `sky.invoke("connect", {connection:"foundry", model:"gpt-6-luna", endpoint:${JSON.stringify(endpoint)}})`,
      ),
      /Foundry/,
    );
    await setup('$("next").click(), 0');
    await until(
      async () => JSON.parse(preferences()).provider === "foundry",
      "the saved choice",
    );
    const saved = JSON.parse(preferences());
    assert.equal(saved.models?.foundry, "gpt-6.2-sol");
    assert.deepEqual(saved.foundry, {
      endpoint,
      tenantId: "00000000-0000-4000-8000-000000000001",
      deployments: ["gpt-6.2-sol", "gpt-6.3-astra"],
    });
    assert(!preferences().includes(token), "The token must not be saved");

    // Settings offers Microsoft Foundry only, and opens the same screen.
    const bar = find("bar");
    const run = (code) => bar.webContents.executeJavaScript(code, true);
    await until(() => run("typeof openSettings === 'function'"), "the bar");
    await run('sky.invoke("settings").then(applyPrefs)');
    assert.equal(await run('sky.invoke("voice")'), undefined);
    assert.equal(await run('$("go").hidden'), true);
    assert.equal(await run("aiStatus()"), "Signed in with Microsoft Entra ID");
    await run('openSettings("main")');
    assert.equal(
      await run('!!$("settings").querySelector("[data-page=voice]")'),
      false,
    );
    assert.equal(
      await run('!!$("settings").querySelector("[data-page=language]")'),
      true,
    );
    await run('openSettings("ai")');
    await assert.rejects(
      run('sky.invoke("connect", {connection:"foundry",model:"gpt-6-luna"})'),
      /Foundry/,
    );
    assert.equal(
      await run('$("settings").innerText.includes("GPT-6 Luna")'),
      false,
    );
    await run('$("settings").querySelectorAll(".mds .md")[1].click()');
    await until(
      async () => JSON.parse(preferences()).models.foundry === "gpt-6.3-astra",
      "switch to Astra",
    );
    assert.equal(JSON.parse(preferences()).models.foundry, "gpt-6.3-astra");
    await assert.rejects(
      run('sky.invoke("connect", {connection:"gemini",model:"gemini-4-live"})'),
      /Foundry/,
    );
    assert.equal(JSON.parse(preferences()).provider, "foundry");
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
    assert.deepEqual([...refused], []);

    console.log(
      `tomputer smoke passed in ${Math.round(performance.now() - started)} ms.`,
    );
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
