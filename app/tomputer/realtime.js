const WebSocket = require("ws");
const Live = require("../realtime");
const { realtimeModel, voiceOptions } = require("./catalog");
const { connection, addressFor, capabilities } = require("./foundry");
const { rate, maxAudio } = require("./speech");
const { completed } = require("./reply");

// Use upstream's GA turn generations, screen binding and tool validation.
// Unlike the upstream connection, the socket does not exist until sign-in.
class FoundryRealtime extends Live {
  static deferred = true;

  constructor(_key, options, Socket = WebSocket) {
    super(null, { ...options, model: realtimeModel });
    if (!voiceOptions.realtimeVoice.includes(options.realtimeVoice))
      throw Error("Choose a Realtime voice in Settings.");
    if (typeof this.bind !== "function")
      throw Error("Realtime needs a screen binding.");
    this.rate = rate;
    this.access = connection(options);
    this.Socket = Socket;
    this.starting = new AbortController();
    this.done = async (text) => {
      const generation = this.generation;
      const output = this.output;
      this.output = null;
      if (
        (await options.done(text)) &&
        !this.closed &&
        generation === this.generation &&
        output?.size
      )
        this.play(Buffer.concat(output.parts));
    };
  }
  async voiceReady() {
    const { endpoint, tenantId, tokens } = this.access;
    const address =
      addressFor(endpoint, "realtime") + "?model=" + realtimeModel;
    const { signal } = this.starting;
    const token = await tokens.get(capabilities.realtime.scope, {
      tenantId,
      signal,
    });
    signal.throwIfAborted();
    try {
      this.ws = new this.Socket(address, {
        headers: { Authorization: "Bearer " + token },
        followRedirects: false,
        perMessageDeflate: false,
        handshakeTimeout: 10000,
        maxPayload: 2 * 1024 * 1024,
      });
    } catch {
      throw Error("Couldn’t connect to Foundry Realtime.");
    }
    const ready = Promise.withResolvers();
    this.accept = ready.resolve;
    const timer = setTimeout(
      () => ready.reject(Error("Foundry Realtime timed out.")),
      15000,
    );
    const cancel = () => ready.reject(Error("Cancelled"));
    signal.addEventListener("abort", cancel, { once: true });
    try {
      this.listen(realtimeModel);
      await ready.promise;
      signal.throwIfAborted();
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }
  }
  refused(status) {
    if (status === 401) {
      this.access.tokens.forget();
      return "Sign in again with “az login --use-device-code”.";
    }
    return "Foundry Realtime refused the connection. Check deployment and access.";
  }
  send(type, data) {
    if (type === "session.update") {
      const { session } = data;
      session.output_modalities = ["audio"];
      session.audio.input.turn_detection.silence_duration_ms = 900;
      session.audio.output = {
        format: { type: "audio/pcm", rate },
        voice: this.realtimeVoice,
      };
      session.instructions +=
        "\nSpeak briefly in Czech. Do not speak over a desktop action or ask for verbal approval.";
    }
    super.send(type, data);
  }
  audio(bytes) {
    if (!this.connected || this.closed || bytes.byteLength !== rate / 25)
      return;
    this.sentAudio = true;
    super.audio(bytes);
  }
  interrupt() {
    this.output = null;
    super.interrupt();
  }
  close() {
    this.starting.abort();
    this.output = null;
    super.close();
  }
  async receive(event) {
    if (this.closed) return;
    if (event.type === "error") {
      if (event.error?.code !== "response_cancel_not_active")
        this.fail("Foundry Realtime couldn’t process this request. Try again.");
      return;
    }
    if (event.type === "session.updated") {
      const { audio, output_modalities } = event.session ?? {};
      if (
        output_modalities?.[0] !== "audio" ||
        audio?.output?.voice !== this.realtimeVoice ||
        audio?.output?.format?.type !== "audio/pcm" ||
        audio?.output?.format?.rate !== rate ||
        audio?.input?.turn_detection?.create_response !== false
      )
        return this.fail("Foundry Realtime didn’t accept the audio settings.");
      this.connected = true;
      this.accept();
      return;
    }
    if (!this.connected || !this.sentAudio) return;
    if (event.type === "response.created") {
      if (
        !this.pending ||
        this.id ||
        event.response?.metadata?.turn !== String(this.generation)
      )
        return;
      this.output = { parts: [], size: 0 };
    }
    // Audio, like an action, belongs only to the current, completed reply.
    // Discard intermediate speech when the model asks for a tool instead.
    if (
      event.type === "response.output_audio.delta" ||
      event.type === "response.output_audio_transcript.delta"
    ) {
      if (
        !this.pending ||
        !this.id ||
        this.id !== event.response_id ||
        !this.output
      )
        return;
      if (typeof event.delta !== "string")
        throw Error("Invalid Foundry Realtime audio.");
      if (event.type === "response.output_audio_transcript.delta")
        return super.receive({ ...event, type: "response.output_text.delta" });
      const chunk = Buffer.from(event.delta, "base64");
      this.output.size += chunk.length;
      if (!chunk.length || chunk.length % 2 || this.output.size > maxAudio)
        throw Error("Invalid Foundry Realtime audio.");
      this.output.parts.push(chunk);
      return;
    }
    if (
      [
        "response.done",
        "response.failed",
        "response.incomplete",
        "response.cancelled",
        "response.canceled",
      ].includes(event.type)
    ) {
      const id = event.response?.id ?? event.response_id;
      const turn = event.response?.metadata?.turn;
      // Ignore known older responses. A failure can omit the ID or the turn.
      if (
        !this.pending ||
        (id && this.id && id !== this.id) ||
        (!this.id && turn != null && turn !== String(this.generation))
      )
        return;
      // Invalidate the turn synchronously, before another message can act.
      if (
        event.type !== "response.done" ||
        !this.id ||
        event.response?.id !== this.id ||
        turn !== String(this.generation) ||
        !completed(event)
      )
        return this.fail("Foundry Realtime stopped before it finished.");
    }
    return super.receive(event);
  }
}

module.exports = FoundryRealtime;
