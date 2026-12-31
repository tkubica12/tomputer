// tomputer keeps its code in app/tomputer and reaches into upstream files
// through a few marked hooks. These checks fail loudly when an upstream
// merge moves something a hook relies on. UPSTREAM.md lists every hook.
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const read = (file) => readFileSync(join(__dirname, "../../app", file), "utf8");
const scripts = (html) =>
  [...read(html).matchAll(/<script src="([^"]+)"><\/script>/g)].map(
    ([, src]) => src,
  );
const after = (list, first, second) => {
  assert(list.includes(first), first + " is missing");
  assert(list.includes(second), second + " is missing");
  assert(
    list.indexOf(first) < list.indexOf(second),
    second + " must load after " + first,
  );
};

test("windows load the fork's scripts right after the upstream ones", () => {
  const setup = scripts("setup.html");
  after(setup, "ai.js", "tomputer/catalog.js");
  after(setup, "tomputer/catalog.js", "ui.js");
  after(setup, "setup.js", "tomputer/setup.js");
  const bar = scripts("bar.html");
  after(bar, "ai.js", "tomputer/catalog.js");
  after(bar, "bar.js", "tomputer/playback.js");
  after(bar, "settings.js", "tomputer/settings.js");
});

test("upstream names the renderer overlays rely on still exist", () => {
  const ai = read("ai.js");
  assert.match(ai, /^const services = \[/m);
  assert.match(ai, /^const known = \[/m);
  const ui = read("ui.js");
  for (const name of [
    "h",
    "choices",
    "safe",
    "reason",
    "opens",
    "tip",
    "segments",
    "row",
    "toggles",
  ])
    assert.match(ui, new RegExp(`^(?:const|function) ${name}\\b`, "m"), name);
  const setup = read("setup.js");
  assert.match(setup, /^const screens = \{\n {2}welcome\(\) \{/m);
  assert.match(setup, /^ {2}ai\(\) \{/m);
  for (const name of [
    "copy",
    "link",
    "primary",
    "foot",
    "show",
    "after",
    "freshEnter",
  ])
    assert.match(
      setup,
      new RegExp(`^(?:const|function) ${name}\\b`, "m"),
      name,
    );
  assert.match(setup, /^let prefs,\n {2}step = "welcome"/m);
  assert.match(setup, /^ {2}token = 0,$/m);
  const settings = read("settings.js");
  assert.match(settings, /^const askNames = \{/m);
  assert.match(settings, /tr\(askNames\.neverDetail\)/);
  assert.match(settings, /: askNames\.stopTip/);
  assert.match(settings, /^const set = async/m);
  assert.match(settings, /^const attempt = /m);
  assert.match(settings, /^ {2}ai\(\) \{/m);
  assert.match(settings, /^ {2}voice\(\) \{/m);
  assert.match(settings, /^function aiStatus\(\) \{/m);
  assert.match(settings, /^const pages = \{/m);
  assert.match(settings, /^const titles = \{/m);
  assert.match(settings, /^const section = /m);
  assert.match(settings, /^const languageName = /m);
  assert.match(settings, /prefs\.deployments\.includes\(m\.id\)/);
  assert.match(setup, /prefs\.hears === "off"/);
  assert.match(settings, /^ {2}switch\(\) \{/m);
  assert.match(settings, /^const quietly = /m);
});

test("the main process and preload keep their marked hooks", () => {
  const main = read("main.js");
  assert.match(main, /^const tomputer = require\("\.\/tomputer\/main"\);$/m);
  assert.match(main, /foundry: tomputer\.client\(config, listening\)/);
  assert.match(
    main,
    /^tomputer\.install\(\{ handle, config: \(\) => config \}\);$/m,
  );
  assert.match(main, /tomputer\.check\(name, \.\.\.args\)/);
  assert.match(main, /tomputer\.select\(choice, next, config\)/);
  assert.match(main, /tomputer\.restrictMedia\(session\.defaultSession, /);
  assert.match(main, /tomputer\.option\(config, name, value\)/);
  assert.match(main, /tomputer\.options\(config\)/);
  assert.match(main, /tomputer\.acceptsAudio\(bytes\)/);
  assert.match(main, /tomputer\.spokenStop\(text\)/);
  assert.match(
    main,
    /if \(provider\(\) === "foundry"\)\s+return false; \/\/ tomputer: never use cloud speech for approvals/,
  );
  assert.match(main, /tomputer\.deployments\(config\)/);
  assert.match(main, /tomputer\.models\(config\)\[provider\(\)\]/);
  assert.doesNotMatch(main, /\bmodelSettings\(/);
  assert.match(
    main,
    /function waits\(\) \{\s+return \(\s+provider\(\) !== "foundry"/,
  );
  assert.doesNotMatch(read("preload.js"), /"(?:wake|naming)"/);
  assert.match(main, /askLess\(saved\)/);
  assert.match(main, /config = tomputer\.preferences\(config\)/);
  assert.match(main, /if \(tomputer\.localModels\) packagedWhisper\(\)/);
  assert.doesNotMatch(main, /\bavailableKey\(/);
  assert.match(main, /^function handle\(name, fn\) \{/m);
  assert.match(main, /^function write\(next\) \{/m);
  assert.match(read("setup-preload.js"), /"foundry", \/\/ tomputer/);
  // Setup opens on the step the Foundry screen replaces.
  assert.match(read("setup-window.js"), /^ {2}"ai",$/m);
});

test("local review and still capture keep their safety hooks", () => {
  const guard = read("controls/guard.js");
  assert.match(guard, /hand: consent \|\| needsHand\(step, kind, item\)/);
  assert.match(guard, /strict: needsNumber\(step, kind\)/);
  assert.match(read("controls/review.js"), /if \(words\.spoken\)/);
  assert.equal(
    typeof require("../../app/windows-capture").capturesOff,
    "function",
  );
  const main = read("main.js");
  assert.match(main, /windowOnly\.active \|\| capturesOff\(\)/);
  assert.match(main, /token !== epoch \|\| version !== releases/);
});

test("live comparisons can still read upstream usage, language and timing", () => {
  assert.equal(typeof require("../../app/chat-stream").events, "function");
  assert.equal(
    typeof require("../../app/languages").languageInstructions,
    "function",
  );
  assert.equal(typeof require("../../scripts/results").median, "function");
});

test("voice and Decision keep final transcription, desktop binding and playback hooks", () => {
  const bar = read("bar.js");
  assert.match(bar, /if \(!playback\?\.muted\) sky\.send\("audio", data\)/);
  assert.match(bar, /playback\?\.stop\(\)/);
  assert.match(bar, /^function reset\(\) \{/m);
  assert.match(bar, /prefs\?\.provider === "foundry"\) return closeEar\(\)/);
  assert.match(bar, /new AudioContext\(\{ sampleRate: rate \}\)/);
  const chat = read("chat-completions.js");
  assert.match(chat, /this\.finalTranscript\(audio, turn\.signal\)/);
  assert.match(chat, /this\.readAloud\?\.\(answer, turn\.signal\)/);
  assert.match(chat, /await this\.done\(answer\)/);
  assert.match(read("openai.js"), /!completed\(event\)/);
  assert.match(chat, /this\.workflow\?\.\(text\)/);
  assert.match(chat, /!i && this\.screenCheck\?\.\(text, url, turn\.signal\)/);
  assert.match(read("main.js"), /displayVersion: \(\) => displayVersion/);
  const live = read("realtime.js");
  assert.match(live, /if \(this\.constructor\.deferred\) return/);
  assert.match(live, /^ {2}listen\(model\) \{/m);
  assert.match(live, /this\.refused\?\.\(res\.statusCode\)/);
  assert.match(live, /this\.bind \? this\.invoke\(steps\)/);
  assert.match(live, /this\.generation\+\+/);
  assert.match(live, /return this\.done\(/);
});
