// Czech MAI speech, in the main process. Nothing here opens an audio device.
const { Speech } = require("../speech");
const { voiceOptions } = require("./catalog");
const { Foundry, capabilities, connection, post } = require("./foundry");

const rate = 24000;
const maxAudio = rate * 2 * 120;
const deadline = (signal) =>
  AbortSignal.any([signal, AbortSignal.timeout(30000)]);

async function transcribe(access, audio, signal, request) {
  const prefix = "data:audio/wav;base64,";
  if (
    typeof audio !== "string" ||
    !audio.startsWith(prefix) ||
    audio.length > 2000000
  )
    throw Error("Invalid microphone recording.");
  const wav = Buffer.from(audio.slice(prefix.length), "base64");
  // Speech also ends a clip at its hard cap. Don't act on a cut-off request.
  if (wav.length >= 44 + rate * 2 * 30)
    throw Error("Keep each voice request under 30 seconds.");
  const body = new FormData();
  body.set("audio", new Blob([wav], { type: "audio/wav" }), "turn.wav");
  body.set(
    "definition",
    JSON.stringify({
      locales: ["cs"],
      enhancedMode: { enabled: true, model: "MAI-Transcribe-2.5" },
    }),
  );
  const result = await post(
    access,
    "transcribe",
    { body, signal: deadline(signal) },
    256 * 1024,
    request,
  );
  let phrases;
  try {
    phrases = JSON.parse(result.toString("utf8"))?.combinedPhrases;
  } catch {
    throw Error("Invalid MAI-Transcribe response.");
  }
  if (
    !Array.isArray(phrases) ||
    phrases.some((p) => typeof p?.text !== "string")
  )
    throw Error("Invalid MAI-Transcribe response.");
  return phrases
    .map((phrase) => phrase.text)
    .join(" ")
    .trim();
}

async function synthesize(access, voice, text, signal, request) {
  if (!voiceOptions.maiVoice.includes(voice))
    throw Error("Choose a Czech MAI voice in Settings.");
  // Model text is never SSML. Long answers remain in full in the bar.
  const words = (
    text.length > 700
      ? text.slice(0, 660).replace(/\s+\S*$/, "") +
        ". Zbytek odpovědi najdete v textu."
      : text
  )
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  const pcm = await post(
    access,
    "speech",
    {
      signal: deadline(signal),
      headers: {
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": "raw-24khz-16bit-mono-pcm",
      },
      body: `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="cs-CZ"><voice name="${voice}">${words}</voice></speak>`,
    },
    maxAudio,
    request,
  );
  if (!pcm.length || pcm.length % 2) throw Error("Invalid MAI-Voice audio.");
  return pcm;
}

class CzechVoice extends Foundry {
  static rate = rate;

  constructor(key, options, request = fetch) {
    super(key, options, request);
    if (!voiceOptions.maiVoice.includes(options.maiVoice))
      throw Error("Choose a Czech MAI voice in Settings.");
    this.access = connection(options);
    this.transport = request;
    // Reuse the direct-audio end-of-speech detector, not WhisperGateway's
    // speculative partial transcripts. Keep Stop visible until a view is needed.
    this.speech = new Speech(
      this.speech.start,
      this.speech.submit,
      undefined,
      rate,
    );
  }
  async voiceReady() {
    const { signal } = (this.turn = new AbortController());
    await this.access.tokens.get(capabilities.transcribe.scope, {
      tenantId: this.access.tenantId,
      signal,
    });
    signal.throwIfAborted();
    this.finalTranscript = (audio, turn) =>
      transcribe(this.access, audio, turn, this.transport);
  }
  async readAloud(answer, signal) {
    const pcm = await synthesize(
      this.access,
      this.maiVoice,
      answer,
      signal,
      this.transport,
    );
    if (!signal.aborted && !this.closed) this.play(pcm);
  }
}

module.exports = { CzechVoice, synthesize, transcribe, rate, maxAudio };
