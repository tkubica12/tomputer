// Live, synthetic Czech conversation. No Electron, microphone, speakers,
// desktop capture or input driver. Only the test image and generated speech.
const { setTimeout: wait } = require("node:timers/promises");
const { languageInstructions } = require("../../app/languages");
const { wave } = require("../../app/speech");
const { voiceOptions, realtimeModel } = require("../../app/tomputer/catalog");
const {
  checkPicture,
  connection,
  foundrySettings,
  offered,
} = require("../../app/tomputer/foundry");
const {
  CzechVoice,
  rate,
  synthesize,
  transcribe,
} = require("../../app/tomputer/speech");
const FoundryRealtime = require("../../app/tomputer/realtime");

const model = process.argv[3] || "gpt-6.2-sol";
const access = connection({
  foundry: foundrySettings({ foundry: { endpoint: process.argv[2] } }),
});
const question = "Řekni celou českou větou kolik je pět plus dva.";
const seven = (text) => /(?:sedm|sedum|\b7\b)/iu.test(text);
const deadline = () => AbortSignal.timeout(30000);

async function conversation(Client, pcm) {
  const realtime = Client === FoundryRealtime;
  const done = Promise.withResolvers();
  const started = performance.now();
  let input,
    reply,
    frames = 0;
  const client = new Client(null, {
    foundry: access,
    tokens: access.tokens,
    model,
    maiVoice: voiceOptions.maiVoice[1],
    realtimeVoice: voiceOptions.realtimeVoice[0],
    language: "cs",
    preferences: languageInstructions("cs"),
    arm() {},
    cancel() {},
    status() {},
    partial: (text) => (input = text),
    frame: async () => {
      frames++;
      return checkPicture;
    },
    bind: () => () => {
      throw Error("Unexpected action.");
    },
    act: () => {
      throw Error("Unexpected action.");
    },
    missed: () => done.resolve(null),
    error: () => done.resolve(null),
    done: (text) => {
      reply = text;
      return true;
    },
    play: (bytes) => done.resolve(bytes),
  });
  const timer = setTimeout(() => done.resolve(null), 90000);
  try {
    await client.voiceReady();
    const block = rate / 25;
    const clip = Buffer.concat([
      Buffer.alloc(block * 20),
      pcm,
      Buffer.alloc(block * 100),
    ]);
    for (let i = 0; i + block <= clip.length && !client.closed; i += block) {
      client.audio(clip.subarray(i, i + block));
      if (realtime) await wait(20);
    }
    const audio = await done.promise;
    if (!audio) throw Error("No reply.");
    const elapsed = Math.round(performance.now() - started);
    const spoken = await transcribe(access, wave(audio, rate), deadline());
    const understood = realtime || /kolik/i.test(input);
    const ok = frames > 0 && understood && seven(reply) && seven(spoken);
    console.log(
      `${realtime ? realtimeModel : model}: ${ok ? "passed" : "FAILED"}, text=${seven(reply)}, speech=${seven(spoken)}, ${frames} synthetic frames sampled, ${audio.length} PCM bytes, ${elapsed} ms including input`,
    );
    if (!ok) process.exitCode = 1;
  } finally {
    clearTimeout(timer);
    client.close();
  }
}

async function main() {
  if (!offered(model)) throw Error("Unknown model.");
  const sample = await synthesize(
    access,
    voiceOptions.maiVoice[0],
    question,
    deadline(),
  );
  const words = await transcribe(access, wave(sample, rate), deadline());
  if (!/kolik/i.test(words) || !/plus|\+/.test(words))
    throw Error("Unrecognized synthetic speech.");
  console.log(
    `Czech MAI-Voice → MAI-Transcribe passed (${sample.length} PCM bytes).`,
  );
  await conversation(CzechVoice, sample);
  await conversation(FoundryRealtime, sample);
}

main().catch(() => {
  console.error(
    "Voice check failed. Check Entra sign-in, Speech access and Realtime deployment.",
  );
  process.exitCode = 1;
});
