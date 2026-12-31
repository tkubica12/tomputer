// tomputer: a smoke test for the fork's screens, in the real windows.
//
//   node scripts/start.js scripts/tomputer/smoke.js
//
// Like upstream's scripts/smoke.js: an isolated profile, English, and no page
// or settings app opens. The Foundry resource and the Entra sign-in are
// simulated, so nothing leaves the computer: a request to any other address
// is refused and reported. No microphone, screen sharing or desktop input.
const { app, BrowserWindow, desktopCapturer, shell } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tomputer-test-"));
app.setPath("userData", dir);
app.commandLine.appendSwitch("mute-audio");
app.commandLine.appendSwitch("use-fake-device-for-media-stream");
desktopCapturer.getSources = assert.fail;
const refused = new Set();
// Even a broken automatic-start guard must not open a real Realtime socket.
require("ws");
require.cache[require.resolve("ws")].exports = class {
  constructor() {
    refused.add("WebSocket");
    throw Error("No sockets in this test.");
  }
};
for (const action of ["click", "press", "type", "scroll", "focus"])
  require("../../app/native")[action] = assert.fail;
require("../../app/controls/platform").platformAccess = () => ({ close() {} });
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
    wake: true,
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
let clips = 0;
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
  if (
    url ===
    require("../../app/tomputer/foundry").addressFor(endpoint, "transcribe")
  ) {
    assert.equal(init.headers.Authorization, "Bearer " + token);
    assert.equal(init.body.get("audio").type, "audio/wav");
    clips++;
    return Response.json({ combinedPhrases: [{ text: "Zastav." }] });
  }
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
async function picture(window, name) {
  if (!process.env.SKY_TEST_IMAGES) return;
  await wait(900);
  const image = await window.webContents.capturePage();
  fs.writeFileSync(
    path.join(process.env.SKY_TEST_IMAGES, `${name}.png`),
    image.toPNG(),
  );
}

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
    assert.equal(initial.maiDecision, false);
    assert.equal(initial.autoListen, false);
    assert.equal(initial.wake, false);
    assert.equal(initial.waits, false);
    assert.equal(initial.packagedVoice, false);
    assert.equal(initial.shareControls, false);
    assert.equal(initial.reviewMode, "matters");
    assert.deepEqual(Object.keys(initial.models), ["foundry"]);
    assert.equal(process.env.OPENAI_API_KEY, undefined);
    for (const args of [
      ["set", "voice", true],
      ["set", "autoListen", true],
      ["set", "wake", true],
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
      "Type or speak to your PC",
    );
    assert.deepEqual(await setup("path()"), [
      "welcome",
      "ai",
      "shortcut",
      "practice",
      "ready",
    ]);
    await picture(find("setup"), "welcome");
    await setup('$("next").click(), 0');
    await title("Connect Microsoft Foundry");
    await setup("goBack(), 0");
    await title("Type or speak to your PC");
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
    const enter = (repeat) =>
      setup(`view.querySelector(".field").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", repeat: ${repeat}, bubbles: true, cancelable: true })
    )`);
    await enter(false);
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
    assert.equal(await enter(true), false, "a held Enter must not save");
    assert.equal(await setup('$("next").disabled'), false);
    await picture(find("setup"), "foundry");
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
    await run(`window.synthetic = { starts: 0, shares: 0 };
      Object.defineProperties(navigator.mediaDevices, {
        getUserMedia: {value: async () => {
          synthetic.starts++;
          if (!synthetic.destination) throw Error("Unexpected microphone request.");
          return synthetic.destination.stream;
        }},
        getDisplayMedia: {value: async () => {
          synthetic.shares++;
          throw Error("No displays in this test.");
        }},
      }); 0`);
    await run('sky.invoke("settings").then(applyPrefs)');
    assert.equal(await run('sky.invoke("voice")'), undefined);
    assert.equal(await run('$("go").hidden'), true);
    assert.equal(await run("aiStatus()"), "Signed in with Microsoft Entra ID");
    await run('openSettings("main")');
    assert.equal(
      await run('!!$("settings").querySelector("[data-page=voice]")'),
      true,
    );
    await run('openSettings("ask")');
    const review = await run('$("settings").innerText');
    assert.match(review, /Required checks only/);
    assert.match(review, /cookies/);
    assert.match(review, /Stop or Esc/);
    assert.doesNotMatch(review, /without checking|say or press Stop/);
    await picture(bar, "approval");
    await run('openSettings("voice")');
    assert.equal(
      await run('!!$("settings").querySelector("[data-page=language]")'),
      true,
    );
    assert.equal(await run("prefs.foundryVoice"), "off");
    await assert.rejects(
      setup('sky.invoke("set", "foundryVoice", "mai")'),
      /setting/,
    );
    await assert.rejects(
      run('sky.invoke("set", "foundryVoice", "whisper")'),
      /voice/,
    );
    await run('$("settings").querySelectorAll(".mds button")[1].click()');
    await until(() => run('prefs.foundryVoice === "mai"'), "MAI mode");
    assert.equal(await run("prefs.autoListen || voice"), false);
    assert.doesNotMatch(
      await run('$("settings").innerText'),
      /Hey Opensky|Start listening when/,
    );
    for (const setting of ["autoListen", "wake"])
      await assert.rejects(
        run(`sky.invoke("set", "${setting}", true)`),
        /Voice/,
      );
    assert.equal(
      await run('$("settings").innerText.includes("Microsoft Foundry")'),
      true,
    );
    assert.equal(
      await run('$("settings").innerText.includes("GPT-6.2 Sol")'),
      true,
    );
    await run('$("settings").querySelectorAll(".seg button")[1].click()');
    await until(
      () => run('prefs.maiVoice.startsWith("cs-CZ-Grant:")'),
      "Grant",
    );
    await run('$("settings").querySelectorAll(".seg button")[3].click()');
    await until(() => run('prefs.maiVoice.endsWith("2.1")'), "MAI-Voice 2.1");
    await picture(bar, "voice-mai");
    await run('$("settings").querySelectorAll(".mds button")[2].click()');
    await until(() => run('prefs.foundryVoice === "realtime"'), "Realtime");
    await run('$("settings").querySelectorAll(".seg button")[1].click()');
    await until(() => run('prefs.realtimeVoice === "cedar"'), "Cedar");
    for (const args of [[], [true], ["again"], [false, 123]])
      assert.equal(
        await run(`sky.invoke("voice", ...${JSON.stringify(args)})`),
        undefined,
      );
    bar.webContents.send("ui", "say", { text: "Off" });
    assert.equal(await run("prefs.foundryVoice"), "realtime");
    await picture(bar, "voice-realtime");
    assert(!(await setup("path()")).includes("mic"));
    await setup('go("voice"), 0');
    await title("Connect Microsoft Foundry");
    await run('set("foundryVoice", "mai")');
    await run("closeSettings()");
    await run(`applyPrefs({...prefs, waits: true});
      navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
      sky.invoke("settings").then(applyPrefs)`);
    bar.webContents.send("ui", "opened");
    bar.webContents.send("ui", "again");
    await run(
      `notice({title: "Paused", text: "Try again.", right: {label: "OK", act: "dismiss"}})`,
    );
    bar.webContents.send("ui", "press", 0);
    bar.webContents.send("ui", "pages", "voice");
    assert(
      await run('$("settings").hidden && $("sheet").dataset.kind === "notice"'),
    );
    assert(
      await run("!ear && !voice && !prefs.waits && synthetic.starts === 0"),
    );
    await run("closeSheet()");
    const answer =
      "The document is **saved**.\n1. Open https://example.org/guide_(Windows).\n2. Select **Recent**.";
    bar.webContents.send("ui", "answering", "The document is **saved**.");
    await until(
      () => run('!!$("sheet").querySelector(".reply")'),
      "a partial reply",
    );
    await run('synthetic.reply = $("sheet").querySelector(".reply"); 0');
    bar.webContents.send("ui", "end", { kind: "reply", text: answer });
    await until(
      () => run('synthetic.reply.querySelectorAll("li").length === 2'),
      "the updated reply",
    );
    assert(await run('synthetic.reply === $("sheet").querySelector(".reply")'));
    assert.equal(
      await run('synthetic.reply.querySelector("a").textContent'),
      "https://example.org/guide_(Windows)",
    );
    await picture(bar, "reply");
    await run("closeSheet()");
    // A silent Web Audio track, not a device. Forbid all display requests.
    await run(`(async () => {
      const audio = new AudioContext({sampleRate:24000});
      const destination = audio.createMediaStreamDestination();
      const quiet = audio.createConstantSource();
      quiet.offset.value = 0;
      quiet.connect(destination);
      quiet.start();
      await audio.resume();
      Object.assign(synthetic, {audio, destination});
      await beginVoice();
    })()`);
    await until(() => run("voice && audioReady"), "synthetic microphone");
    assert.equal(await run('!!display || $("stop").hidden'), false);
    bar.webContents.send("ui", "speech", Buffer.alloc(48000));
    await until(() => run("playback.muted"), "half-duplex reply");
    bar.webContents.send("ui", "review", true);
    assert(await run('mode === "waiting" && playback.muted'));
    bar.webContents.send("ui", "review", false);
    await until(() => run("!playback.muted"), "end of review");
    await run(`for (let i = 0; i < 20; i++) sky.send("audio", new Int16Array(480).fill(3000).buffer);
      for (let i = 0; i < 60; i++) sky.send("audio", new ArrayBuffer(960));`);
    await until(
      () => run("!voice && !context && !stream"),
      "spoken Czech Stop",
    );
    assert.equal(clips, 1);
    assert.equal(asked.length, 3, "spoken Stop must not start a chat request");
    assert.equal(
      await run("synthetic.destination.stream.getAudioTracks()[0].readyState"),
      "ended",
    );
    await run("synthetic.audio.close()");
    assert.deepEqual(await run("[synthetic.starts, synthetic.shares]"), [1, 0]);
    await run('set("foundryVoice", "off")');
    assert.equal(await run('sky.invoke("voice")'), undefined);
    await run('openSettings("ai")');
    await assert.rejects(
      setup('sky.invoke("set", "maiDecision", true)'),
      /setting/,
    );
    await assert.rejects(
      run('sky.invoke("set", "maiDecision", "true")'),
      /Decision/,
    );
    const decisionSwitch = '$("settings").querySelector("button[role=switch]")';
    assert.equal(
      await run(`${decisionSwitch}.getAttribute("aria-checked")`),
      "false",
    );
    await run(`${decisionSwitch}.click()`);
    await until(() => run("prefs.maiDecision === true"), "Decision on");
    assert.equal(JSON.parse(preferences()).maiDecision, true);
    assert.equal(await run("prefs.reviewMode"), "matters");
    await picture(bar, "decision");
    await run(`${decisionSwitch}.click()`);
    await until(() => run("prefs.maiDecision === false"), "Decision off");
    assert.equal(JSON.parse(preferences()).maiDecision, false);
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
