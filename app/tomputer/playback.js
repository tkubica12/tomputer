// Loaded after bar.js. One completed response, no URLs or media decoders.
{
  let source,
    quietUntil = 0;
  playback = {
    get muted() {
      return mode === "waiting" || !!source || performance.now() < quietUntil;
    },
    stop() {
      source?.stop();
      source = null;
      quietUntil = 0;
    },
  };
  sky.on("ui", (name, data) => {
    if (name === "cancel" || (name === "review" && data)) playback.stop();
    if (name !== "speech" || !voice || !context || mode === "waiting") return;
    try {
      if (
        !(data instanceof Uint8Array) ||
        !data.length ||
        data.length % 2 ||
        data.length > 24000 * 2 * 120
      )
        throw Error("Invalid speech audio.");
      playback.stop();
      const pcm = new Int16Array(data.buffer, data.byteOffset, data.length / 2);
      const buffer = context.createBuffer(1, pcm.length, 24000);
      const channel = buffer.getChannelData(0);
      for (let i = 0; i < pcm.length; i++) channel[i] = pcm[i] / 32768;
      const current = context.createBufferSource();
      current.buffer = buffer;
      current.connect(context.destination);
      current.onended = () => {
        current.disconnect();
        if (current !== source) return;
        source = null;
        // Don't transcribe sound still in the room or the worklet queue.
        quietUntil = performance.now() + 200;
      };
      current.start();
      source = current;
    } catch {
      sky.send("stop", "speaker");
      reset();
    }
  });
}
